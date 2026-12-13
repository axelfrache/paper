package http

import (
	stdhttp "net/http"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type InvitationHandler struct {
	invitations port.InvitationService
}

func (h *InvitationHandler) Create(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var input domain.InvitationInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, err)
		return
	}
	link, err := h.invitations.Create(r.Context(), input)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, link)
}

func (h *InvitationHandler) List(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	pending, err := h.invitations.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, pending)
}

func (h *InvitationHandler) Revoke(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if err := h.invitations.Revoke(r.Context(), r.PathValue("id")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(stdhttp.StatusNoContent)
}

// Lookup is public: the person opening the link is not signed in yet.
func (h *InvitationHandler) Lookup(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	info, err := h.invitations.Lookup(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, info)
}

// AcceptInvitation creates the account the invitation is for and signs the person in.
func (h *AuthHandler) AcceptInvitation(invitations port.InvitationService) stdhttp.HandlerFunc {
	return func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		var dto struct {
			Email    string `json:"email"`
			Name     string `json:"name"`
			Password string `json:"password"`
		}
		if err := decodeJSON(w, r, &dto); err != nil {
			writeError(w, err)
			return
		}
		user, err := invitations.Accept(r.Context(), r.PathValue("token"), dto.Email, dto.Name, dto.Password)
		if err != nil {
			writeError(w, err)
			return
		}
		result, err := h.service.StartSession(r.Context(), user, "/")
		if err != nil {
			writeError(w, err)
			return
		}
		h.setSessionCookie(w, result.SessionToken)
		writeJSON(w, stdhttp.StatusOK, map[string]string{"redirectTo": result.ReturnTo})
	}
}
