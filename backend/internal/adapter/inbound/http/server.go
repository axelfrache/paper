package http

import (
	stdhttp "net/http"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/axelfrache/paper/backend/internal/core/service"
)

func NewRouter(notes port.NoteService, images port.NoteImageService, auth port.AuthService, profiles port.ProfileService, live *service.Live, links port.LinkPreviewer, authConfig AuthHTTPConfig, rateConfig RateLimitConfig, allowedOrigins []string, local *LocalAdmin) stdhttp.Handler {
	handler := NewHandler(notes, images)
	authHandler := NewAuthHandler(auth, profiles, authConfig)
	profileHandler := NewProfileHandler(profiles)

	var authLimiter, aiLimiter, apiLimiter *rateLimiter
	if rateConfig.Enabled {
		authLimiter = newRateLimiter(rateConfig.AuthPerMinute, rateConfig.AuthBurst)
		aiLimiter = newRateLimiter(rateConfig.AIPerMinute, rateConfig.AIBurst)
		apiLimiter = newRateLimiter(rateConfig.APIPerMinute, rateConfig.APIBurst)
	}
	clientIP := clientIPFunc(rateConfig.TrustProxy)
	ai := func(next stdhttp.HandlerFunc) stdhttp.Handler {
		return requireAuth(auth, rateLimit(aiLimiter, userKey, stdhttp.HandlerFunc(next)))
	}

	mux := stdhttp.NewServeMux()
	mux.HandleFunc("GET /api/health", handler.Health)
	mux.HandleFunc("GET /api/auth/config", authHandler.Config)
	mux.HandleFunc("GET /api/auth/login", authHandler.Login)
	mux.Handle("POST /api/auth/login", rateLimit(authLimiter, clientIP, stdhttp.HandlerFunc(authHandler.LoginPassword)))
	mux.Handle("POST /api/auth/register", rateLimit(authLimiter, clientIP, stdhttp.HandlerFunc(authHandler.RegisterPassword)))
	mux.HandleFunc("GET /api/auth/callback", authHandler.Callback)
	mux.HandleFunc("POST /api/auth/logout", authHandler.Logout)
	mux.Handle("GET /api/auth/me", requireAuth(auth, stdhttp.HandlerFunc(authHandler.Me)))
	// No session hold here: ending the other sessions would wait on the very lock the hold takes.
	mux.Handle("POST /api/account/password", requireAuth(auth, rateLimit(authLimiter, userKey, stdhttp.HandlerFunc(authHandler.ChangePassword))))
	mux.Handle("DELETE /api/account", requireAuth(auth, stdhttp.HandlerFunc(authHandler.DeleteAccount)))
	mux.Handle("PATCH /api/profile", requireAuth(auth, stdhttp.HandlerFunc(profileHandler.Update), true))
	mux.Handle("POST /api/profile/avatar", requireAuth(auth, stdhttp.HandlerFunc(profileHandler.UploadAvatar), true))
	mux.Handle("DELETE /api/profile/avatar", requireAuth(auth, stdhttp.HandlerFunc(profileHandler.RemoveAvatar), true))
	mux.Handle("GET /api/notes/{id}/participants/{userID}/avatar", requireAuth(auth, profileHandler.ParticipantAvatar(notes)))
	mux.Handle("GET /api/profile/avatar", requireAuth(auth, stdhttp.HandlerFunc(profileHandler.Avatar)))
	mux.Handle("GET /api/folders", requireAuth(auth, stdhttp.HandlerFunc(handler.ListFolders)))
	mux.Handle("POST /api/folders", requireAuth(auth, stdhttp.HandlerFunc(handler.SaveFolder), true))
	mux.Handle("PATCH /api/folders/{id}", requireAuth(auth, stdhttp.HandlerFunc(handler.SaveFolder), true))
	mux.Handle("DELETE /api/folders/{id}", requireAuth(auth, stdhttp.HandlerFunc(handler.DeleteFolder), true))
	mux.Handle("POST /api/notes/move", requireAuth(auth, stdhttp.HandlerFunc(handler.MoveNotes), true))
	mux.Handle("GET /api/notes", requireAuth(auth, stdhttp.HandlerFunc(handler.ListNotes)))
	mux.Handle("POST /api/notes", requireAuth(auth, stdhttp.HandlerFunc(handler.CreateNote), true))
	mux.Handle("GET /api/notes/{id}", requireAuth(auth, stdhttp.HandlerFunc(handler.GetNote)))
	mux.Handle("PATCH /api/notes/{id}", requireAuth(auth, stdhttp.HandlerFunc(handler.UpdateNote), true))
	mux.Handle("DELETE /api/notes/{id}", requireAuth(auth, stdhttp.HandlerFunc(handler.DeleteNote), true))
	mux.Handle("POST /api/notes/{id}/restore", requireAuth(auth, stdhttp.HandlerFunc(handler.RestoreNote), true))
	mux.Handle("GET /api/notes/{id}/shares", requireAuth(auth, stdhttp.HandlerFunc(handler.ListShares)))
	mux.Handle("PUT /api/notes/{id}/shares", requireAuth(auth, stdhttp.HandlerFunc(handler.ShareNote), true))
	mux.Handle("DELETE /api/notes/{id}/shares/{userID}", requireAuth(auth, stdhttp.HandlerFunc(handler.UnshareNote), true))
	mux.Handle("GET /api/share-invites", requireAuth(auth, stdhttp.HandlerFunc(handler.ListShareInvites)))
	mux.Handle("POST /api/share-invites/{id}/accept", requireAuth(auth, stdhttp.HandlerFunc(handler.AcceptShareInvite), true))
	mux.Handle("DELETE /api/share-invites/{id}", requireAuth(auth, stdhttp.HandlerFunc(handler.DeclineShareInvite), true))
	mux.Handle("POST /api/notes/{id}/assist", ai(handler.AssistNote))
	mux.Handle("POST /api/notes/{id}/images", requireAuth(auth, stdhttp.HandlerFunc(handler.UploadNoteImage), true))
	mux.Handle("GET /api/images/{imageID}", requireAuth(auth, stdhttp.HandlerFunc(handler.GetNoteImage)))
	mux.Handle("DELETE /api/images/{imageID}", requireAuth(auth, stdhttp.HandlerFunc(handler.DeleteNoteImage), true))
	mux.Handle("POST /api/notes/ask", ai(handler.AskNotes))
	mux.Handle("POST /api/ai/generate", ai(handler.GenerateAI))
	mux.Handle("POST /api/ai/chat", ai(handler.Chat))
	mux.Handle("POST /api/ai/chat/title", ai(handler.ChatTitle))
	mux.Handle("GET /api/users/search", requireAuth(auth, stdhttp.HandlerFunc(handler.SearchUsers)))
	mux.Handle("POST /api/search", requireAuth(auth, stdhttp.HandlerFunc(handler.SearchNotes)))
	if local != nil {
		adminHandler := &AdminHandler{admin: local.Admin}
		mux.Handle("POST /api/setup", rateLimit(authLimiter, clientIP, stdhttp.HandlerFunc(authHandler.Setup(local.Setup))))
		mux.Handle("GET /api/admin/users", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.ListUsers)))
		mux.Handle("POST /api/admin/users", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.CreateUser), true))
		mux.Handle("PATCH /api/admin/users/{id}", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.UpdateUser), true))
		mux.Handle("POST /api/admin/users/{id}/password", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.ResetPassword), true))
		mux.Handle("DELETE /api/admin/users/{id}", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.DeleteUser), true))
		mux.Handle("GET /api/admin/audit", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.Audit)))
		mux.Handle("GET /api/admin/settings", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.Settings)))
		mux.Handle("PUT /api/admin/settings", requireAuth(auth, stdhttp.HandlerFunc(adminHandler.UpdateSettings), true))
	}
	if local != nil && local.Invitations != nil {
		invitationHandler := &InvitationHandler{invitations: local.Invitations}
		mux.Handle("POST /api/admin/invitations", requireAuth(auth, stdhttp.HandlerFunc(invitationHandler.Create), true))
		mux.Handle("GET /api/admin/invitations", requireAuth(auth, stdhttp.HandlerFunc(invitationHandler.List)))
		mux.Handle("DELETE /api/admin/invitations/{id}", requireAuth(auth, stdhttp.HandlerFunc(invitationHandler.Revoke), true))
		mux.Handle("GET /api/invitations/{token}", rateLimit(authLimiter, clientIP, stdhttp.HandlerFunc(invitationHandler.Lookup)))
		mux.Handle("POST /api/invitations/{token}/accept", rateLimit(authLimiter, clientIP, stdhttp.HandlerFunc(authHandler.AcceptInvitation(local.Invitations))))
	}
	if local != nil && local.Providers != nil {
		providerHandler := &ProviderHandler{providers: local.Providers}
		mux.Handle("GET /api/admin/providers", requireAuth(auth, stdhttp.HandlerFunc(providerHandler.List)))
		mux.Handle("POST /api/admin/providers", requireAuth(auth, stdhttp.HandlerFunc(providerHandler.Create), true))
		mux.Handle("POST /api/admin/providers/check", requireAuth(auth, stdhttp.HandlerFunc(providerHandler.Check)))
		mux.Handle("PUT /api/admin/providers/{id}", requireAuth(auth, stdhttp.HandlerFunc(providerHandler.Update), true))
		mux.Handle("DELETE /api/admin/providers/{id}", requireAuth(auth, stdhttp.HandlerFunc(providerHandler.Delete), true))
	}
	if live != nil {
		liveHandler := NewLiveHandler(live, auth, allowedOrigins)
		mux.Handle("GET /api/notes/{id}/live", requireAuth(auth, stdhttp.HandlerFunc(liveHandler.Serve)))
		mux.Handle("GET /api/notes/{id}/messages", requireAuth(auth, stdhttp.HandlerFunc(liveHandler.ListMessages)))
		mux.Handle("POST /api/notes/{id}/messages", requireAuth(auth, stdhttp.HandlerFunc(liveHandler.PostMessage), true))
	}
	if links != nil {
		mux.Handle("GET /api/link-preview", requireAuth(auth, linkPreview(links)))
	}
	mux.Handle("/api", stdhttp.NotFoundHandler())
	mux.Handle("/api/", stdhttp.NotFoundHandler())
	mux.Handle("/", newSPAHandler(embeddedFrontend()))

	return cors(allowedOrigins)(rateLimitAPI(apiLimiter, clientIP, authHandler.signInWithProxy(mux)))
}

// NewServer builds the API server. writeTimeout must stay above the AI client's own
// timeout, otherwise the server cuts the response before the provider ever answers.
func NewServer(addr string, handler stdhttp.Handler, writeTimeout time.Duration) *stdhttp.Server {
	if writeTimeout <= 0 {
		writeTimeout = 90 * time.Second
	}
	return &stdhttp.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       60 * time.Second,
	}
}

func cors(allowed []string) func(stdhttp.Handler) stdhttp.Handler {
	allowAll := false
	set := make(map[string]bool, len(allowed))
	for _, origin := range allowed {
		origin = strings.TrimSpace(origin)
		if origin == "*" {
			allowAll = true
		}
		if origin != "" {
			set[origin] = true
		}
	}

	return func(next stdhttp.Handler) stdhttp.Handler {
		return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" && (allowAll || set[origin]) {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Add("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
				w.Header().Set("Access-Control-Max-Age", "86400")
				w.Header().Set("Access-Control-Allow-Credentials", "true")
			}

			if r.Method == stdhttp.MethodOptions {
				w.WriteHeader(stdhttp.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
