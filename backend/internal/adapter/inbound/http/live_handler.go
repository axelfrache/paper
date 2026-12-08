package http

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log"
	stdhttp "net/http"
	"net/url"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/axelfrache/paper/backend/internal/core/service"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

const (
	liveMessageLimit = 4 << 20
	liveRecheck      = 15 * time.Second
	liveWriteTimeout = 10 * time.Second
	// liveBurst caps messages per second from one client; clients batch keystrokes.
	liveBurst = 60
)

type LiveHandler struct {
	live    *service.Live
	auth    port.AuthService
	origins []string
}

func NewLiveHandler(live *service.Live, auth port.AuthService, allowedOrigins []string) *LiveHandler {
	origins := make([]string, 0, len(allowedOrigins))
	for _, origin := range allowedOrigins {
		if origin == "*" {
			origins = append(origins, "*")
		} else if parsed, err := url.Parse(origin); err == nil && parsed.Host != "" {
			origins = append(origins, parsed.Host)
		}
	}
	return &LiveHandler{live: live, auth: auth, origins: origins}
}

// liveMessage is the JSON frame exchanged with the browser. Yjs payloads are base64 ([]byte).
type liveMessage struct {
	Type    string          `json:"t"`
	Epoch   string          `json:"e,omitempty"`
	Seq     int64           `json:"s,omitempty"`
	Update  []byte          `json:"u,omitempty"`
	Updates [][]byte        `json:"us,omitempty"`
	Title   string          `json:"title,omitempty"`
	Content string          `json:"content,omitempty"`
	Role    string          `json:"role,omitempty"`
	Message string          `json:"m,omitempty"`
	Chat    *noteMessageDTO `json:"chat,omitempty"`
}

func (h *LiveHandler) Serve(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	noteID := r.PathValue("id")
	if _, err := h.live.Open(r.Context(), noteID); err != nil {
		writeError(w, err)
		return
	}
	// The server's request timeouts would otherwise cut the long-lived socket.
	controller := stdhttp.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Time{})
	_ = controller.SetWriteDeadline(time.Time{})
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.origins})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(liveMessageLimit)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	origin := newConnectionID()
	events, unsubscribe := h.live.Subscribe(noteID)
	defer unsubscribe()

	send := func(msg liveMessage) error {
		writeCtx, done := context.WithTimeout(ctx, liveWriteTimeout)
		defer done()
		return wsjson.Write(writeCtx, conn, msg)
	}
	// Subscribe before loading so no change between the two is lost; Yjs ignores duplicates.
	if err := h.sendSync(ctx, noteID, send); err != nil {
		conn.Close(websocket.StatusInternalError, "sync failed")
		return
	}

	go func() {
		defer cancel()
		h.readLoop(ctx, conn, noteID, origin, send)
	}()

	recheck := time.NewTicker(liveRecheck)
	defer recheck.Stop()
	for {
		select {
		case <-ctx.Done():
			conn.Close(websocket.StatusNormalClosure, "")
			return
		case event, ok := <-events:
			if !ok {
				conn.Close(websocket.StatusTryAgainLater, "too slow")
				return
			}
			if event.Origin == origin {
				continue
			}
			if err := send(eventMessage(event)); err != nil {
				return
			}
		case <-recheck.C:
			if !h.stillAllowed(ctx, r, noteID) {
				conn.Close(websocket.StatusPolicyViolation, "access revoked")
				return
			}
			if err := conn.Ping(ctx); err != nil {
				return
			}
		}
	}
}

func eventMessage(event port.LiveEvent) liveMessage {
	switch event.Kind {
	case "awareness":
		return liveMessage{Type: "aw", Update: event.Data}
	case "message":
		dto := newNoteMessageDTO(*event.Message)
		return liveMessage{Type: "msg", Chat: &dto}
	case "update", "init":
		return liveMessage{Type: "update", Epoch: event.Epoch, Seq: event.Seq, Update: event.Data}
	default:
		return liveMessage{Type: "resync"}
	}
}

func (h *LiveHandler) sendSync(ctx context.Context, noteID string, send func(liveMessage) error) error {
	note, err := h.live.Open(ctx, noteID)
	if err != nil {
		return err
	}
	state, err := h.live.Load(ctx, noteID)
	if err != nil {
		return err
	}
	msg := liveMessage{Type: "sync", Epoch: state.Epoch, Seq: state.Seq, Role: string(note.Role)}
	if state.Epoch == "" {
		// No document yet: the client seeds one from the saved note.
		msg.Title, msg.Content = note.Title, note.Content
	} else {
		msg.Updates = append([][]byte{state.Snapshot}, state.Updates...)
	}
	return send(msg)
}

// stillAllowed re-validates the session and the share, since the socket outlives both.
func (h *LiveHandler) stillAllowed(ctx context.Context, r *stdhttp.Request, noteID string) bool {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil {
		return false
	}
	if _, err := h.auth.Authenticate(ctx, cookie.Value); err != nil {
		return false
	}
	_, err = h.live.Open(ctx, noteID)
	return err == nil
}

func (h *LiveHandler) readLoop(ctx context.Context, conn *websocket.Conn, noteID, origin string, send func(liveMessage) error) {
	window, count := time.Now(), 0
	for {
		var msg liveMessage
		if err := wsjson.Read(ctx, conn, &msg); err != nil {
			return
		}
		if now := time.Now(); now.Sub(window) > time.Second {
			window, count = now, 0
		}
		if count++; count > liveBurst {
			conn.Close(websocket.StatusPolicyViolation, "too many messages")
			return
		}
		var err error
		switch msg.Type {
		case "update":
			var seq int64
			if seq, err = h.live.Append(ctx, noteID, msg.Epoch, msg.Update, origin); err == nil {
				// The ack tells the client which stored updates its own edits became, for compaction.
				err = send(liveMessage{Type: "ack", Epoch: msg.Epoch, Seq: seq})
			}
		case "init":
			// Winner and losers alike reload the stored document, so nobody applies a rejected seed.
			if _, err = h.live.Init(ctx, noteID, msg.Epoch, msg.Update, origin); err == nil {
				err = h.sendSync(ctx, noteID, send)
			}
		case "compact":
			err = h.live.Compact(ctx, noteID, msg.Epoch, msg.Seq, msg.Update)
		case "aw":
			err = h.live.Awareness(ctx, noteID, msg.Update, origin)
		case "sync":
			err = h.sendSync(ctx, noteID, send)
		}
		if errors.Is(err, port.ErrLiveStale) {
			err = h.sendSync(ctx, noteID, send)
		}
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("live %s: %v", msg.Type, err)
				_ = send(liveMessage{Type: "error", Message: publicMessage(err)})
			}
			// A denied write means the role changed: the client must reload as read-only.
			if !errors.Is(err, port.ErrLiveStale) {
				_ = h.sendSync(ctx, noteID, send)
			}
		}
	}
}

func (h *LiveHandler) ListMessages(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	messages, err := h.live.Messages(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	out := make([]noteMessageDTO, 0, len(messages))
	for _, message := range messages {
		out = append(out, newNoteMessageDTO(message))
	}
	writeJSON(w, stdhttp.StatusOK, out)
}

func (h *LiveHandler) PostMessage(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto struct {
		Body string `json:"body"`
	}
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	message, err := h.live.PostMessage(r.Context(), r.PathValue("id"), dto.Body)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, newNoteMessageDTO(message))
}

func publicMessage(err error) string {
	var app *domain.AppError
	if errors.As(err, &app) {
		return app.Message
	}
	return "Live editing failed."
}

func newConnectionID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
