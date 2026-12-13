package http

import (
	stdhttp "net/http"
	"strconv"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

// LocalAdmin groups the services that only exist on an instance with local accounts.
type LocalAdmin struct {
	Admin       port.AdminService
	Setup       port.SetupService
	Providers   port.ProviderAdminService
	Invitations port.InvitationService
}

type AdminHandler struct {
	admin port.AdminService
}

func (h *AdminHandler) ListUsers(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	users, err := h.admin.ListUsers(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, users)
}

func (h *AdminHandler) Audit(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	events, err := h.admin.AuditLog(r.Context(), limit)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, events)
}

func (h *AdminHandler) CreateUser(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var input domain.NewUserInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, err)
		return
	}
	user, err := h.admin.CreateUser(r.Context(), input)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, user)
}

type updateUserDTO struct {
	Admin    *bool `json:"admin"`
	Disabled *bool `json:"disabled"`
}

func (h *AdminHandler) UpdateUser(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto updateUserDTO
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	if dto.Admin == nil && dto.Disabled == nil {
		writeError(w, domain.NewInvalidError("Nothing to change."))
		return
	}
	id := r.PathValue("id")
	if dto.Admin != nil {
		if err := h.admin.SetAdmin(r.Context(), id, *dto.Admin); err != nil {
			writeError(w, err)
			return
		}
	}
	if dto.Disabled != nil {
		if err := h.admin.SetDisabled(r.Context(), id, *dto.Disabled); err != nil {
			writeError(w, err)
			return
		}
	}
	w.WriteHeader(stdhttp.StatusNoContent)
}

func (h *AdminHandler) ResetPassword(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto struct {
		Password   string `json:"password"`
		MustChange bool   `json:"mustChange"`
	}
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	if err := h.admin.ResetPassword(r.Context(), r.PathValue("id"), dto.Password, dto.MustChange); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(stdhttp.StatusNoContent)
}

func (h *AdminHandler) DeleteUser(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if err := h.admin.DeleteUser(r.Context(), r.PathValue("id")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(stdhttp.StatusNoContent)
}

func (h *AdminHandler) Settings(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	settings, err := h.admin.Settings(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, settings)
}

func (h *AdminHandler) UpdateSettings(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto struct {
		RegistrationEnabled *bool `json:"registrationEnabled"`
	}
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	if dto.RegistrationEnabled == nil {
		writeError(w, domain.NewInvalidError("Nothing to change."))
		return
	}
	settings, err := h.admin.SetRegistration(r.Context(), *dto.RegistrationEnabled)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, settings)
}

type setupDTO struct {
	Token    string `json:"token"`
	Email    string `json:"email"`
	Name     string `json:"name"`
	Password string `json:"password"`
}

// Setup creates the first administrator and signs them in.
func (h *AuthHandler) Setup(setup port.SetupService) stdhttp.HandlerFunc {
	return func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		var dto setupDTO
		if err := decodeJSON(w, r, &dto); err != nil {
			writeError(w, err)
			return
		}
		user, err := setup.Complete(r.Context(), dto.Token, dto.Email, dto.Name, dto.Password)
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

type ProviderHandler struct {
	providers port.ProviderAdminService
}

func (h *ProviderHandler) List(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	providers, err := h.providers.List(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, map[string]any{"providers": providers, "redirectUrl": h.providers.RedirectURL()})
}

func (h *ProviderHandler) Create(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var input domain.AuthProviderInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, err)
		return
	}
	view, err := h.providers.Create(r.Context(), input)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusCreated, view)
}

func (h *ProviderHandler) Update(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var input domain.AuthProviderInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, err)
		return
	}
	view, err := h.providers.Update(r.Context(), r.PathValue("id"), input)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, view)
}

func (h *ProviderHandler) Delete(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if err := h.providers.Delete(r.Context(), r.PathValue("id")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(stdhttp.StatusNoContent)
}

func (h *ProviderHandler) Check(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto struct {
		IssuerURL string `json:"issuerUrl"`
	}
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	check, err := h.providers.Check(r.Context(), dto.IssuerURL)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, check)
}
