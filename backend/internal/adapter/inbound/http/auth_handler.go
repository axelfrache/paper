package http

import (
	"errors"
	"log"
	stdhttp "net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

const sessionCookieName = "paper_session"
const loginStateCookieName = "paper_login"
const loginRetryCookieName = "paper_login_retry"
const callbackPath = "/api/auth/callback"

type AuthHTTPConfig struct {
	CookieSecure bool
	AIEnabled    bool
	// ProxyHeader carries the signed assertion of a trusted proxy; empty disables proxy sign-in.
	ProxyHeader string
}

type AuthHandler struct {
	service  port.AuthService
	profiles port.ProfileService
	config   AuthHTTPConfig
}

func NewAuthHandler(service port.AuthService, profiles port.ProfileService, config AuthHTTPConfig) *AuthHandler {
	return &AuthHandler{service: service, profiles: profiles, config: config}
}

func userResponse(user domain.User, profile domain.UserProfile) map[string]any {
	name := user.Name
	if strings.TrimSpace(profile.DisplayName) != "" {
		name = profile.DisplayName
	}
	var avatarURL any
	if profile.AvatarKey != "" {
		avatarURL = "/api/profile/avatar?v=" + strconv.FormatInt(profile.UpdatedAt.UnixNano(), 10)
	}
	return map[string]any{
		"id": user.ID, "email": user.Email, "name": name,
		"roles": user.Roles, "isAdmin": user.IsAdmin(), "avatarUrl": avatarURL,
		"hasPassword": user.HasPassword, "mustChangePassword": user.MustChangePassword,
	}
}

func (h *AuthHandler) Config(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	config := h.service.Config(r.Context())
	writeJSON(w, stdhttp.StatusOK, map[string]any{
		"provider":            config.Provider,
		"registrationEnabled": config.RegistrationEnabled,
		"setupRequired":       config.SetupRequired,
		"providers":           providersOrEmpty(config.Providers),
		"aiEnabled":           h.config.AIEnabled,
		// Signing out would only last until the next request: the proxy signs the person in again.
		"proxySignIn": h.config.ProxyHeader != "" && r.Header.Get(h.config.ProxyHeader) != "",
	})
}

func providersOrEmpty(providers []domain.LoginProvider) []domain.LoginProvider {
	if providers == nil {
		return []domain.LoginProvider{}
	}
	return providers
}

// loginFailure sends the browser back to the sign-in screen, with the reason when it is safe to show.
func loginFailure(w stdhttp.ResponseWriter, r *stdhttp.Request, err error) {
	target := "/?authError=login"
	var appErr *domain.AppError
	if errors.As(err, &appErr) && (appErr.Kind == domain.KindForbidden || appErr.Kind == domain.KindInvalid) {
		target += "&authMessage=" + url.QueryEscape(appErr.Message)
	}
	stdhttp.Redirect(w, r, target, stdhttp.StatusFound)
}

func (h *AuthHandler) Login(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var start domain.LoginStart
	var err error
	if providerID := r.URL.Query().Get("provider"); providerID != "" {
		start, err = h.service.BeginFederatedLogin(r.Context(), providerID, r.URL.Query().Get("returnTo"))
		if err != nil {
			log.Printf("auth: could not start sign-in with provider %q: %v", providerID, err)
			loginFailure(w, r, err)
			return
		}
	} else {
		start, err = h.service.BeginLogin(r.URL.Query().Get("mode") == "register", r.URL.Query().Get("returnTo"))
	}
	if err != nil {
		writeError(w, err)
		return
	}
	stdhttp.SetCookie(w, &stdhttp.Cookie{
		Name: loginStateCookieName, Value: start.StateToken, Path: callbackPath,
		HttpOnly: true, Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode,
		MaxAge: max(int(time.Until(start.ExpiresAt).Seconds()), 1),
	})
	stdhttp.Redirect(w, r, start.URL, stdhttp.StatusFound)
}

func (h *AuthHandler) Callback(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	query := r.URL.Query()
	providerError := query.Get("error")
	var result domain.LoginResult
	var loginErr error
	reason := ""
	stateCookie, cookieErr := r.Cookie(loginStateCookieName)
	switch {
	case providerError != "":
		reason = "identity provider returned " + strconv.Quote(truncate(providerError, 64)) +
			": " + strconv.Quote(truncate(query.Get("error_description"), 200))
	case cookieErr != nil:
		reason = "login state cookie is missing or expired"
	default:
		var err error
		result, err = h.service.CompleteLogin(r.Context(), stateCookie.Value, query.Get("state"), query.Get("code"))
		if err != nil {
			reason = err.Error()
			loginErr = err
		}
	}
	h.clearLoginCookie(w)
	if reason == "" {
		h.clearRetryCookie(w)
		h.setSessionCookie(w, result.SessionToken)
		stdhttp.Redirect(w, r, result.ReturnTo, stdhttp.StatusFound)
		return
	}
	_, alreadyRetried := r.Cookie(loginRetryCookieName)
	var refused *domain.AppError
	// A refusal (no access, disabled account) will not change on a second attempt.
	denied := errors.As(loginErr, &refused) && refused.Kind == domain.KindForbidden
	retry := alreadyRetried != nil && providerError != "access_denied" && !denied
	log.Printf("auth: login callback failed (retrying: %t): %s", retry, reason)
	if retry {
		stdhttp.SetCookie(w, &stdhttp.Cookie{
			Name: loginRetryCookieName, Value: "1", Path: callbackPath,
			HttpOnly: true, Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode,
			MaxAge: 120,
		})
		stdhttp.Redirect(w, r, "/api/auth/login", stdhttp.StatusFound)
		return
	}
	h.clearRetryCookie(w)
	loginFailure(w, r, loginErr)
}

type passwordCredentialsDTO struct {
	Email    string `json:"email"`
	Name     string `json:"name"`
	Password string `json:"password"`
	ReturnTo string `json:"returnTo"`
}

func (h *AuthHandler) LoginPassword(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto passwordCredentialsDTO
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	result, err := h.service.LoginWithPassword(r.Context(), dto.Email, dto.Password, dto.ReturnTo)
	if err != nil {
		writeError(w, err)
		return
	}
	h.setSessionCookie(w, result.SessionToken)
	writeJSON(w, stdhttp.StatusOK, map[string]string{"redirectTo": result.ReturnTo})
}

func (h *AuthHandler) RegisterPassword(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto passwordCredentialsDTO
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	result, err := h.service.RegisterWithPassword(r.Context(), dto.Email, dto.Name, dto.Password, dto.ReturnTo)
	if err != nil {
		writeError(w, err)
		return
	}
	h.setSessionCookie(w, result.SessionToken)
	writeJSON(w, stdhttp.StatusOK, map[string]string{"redirectTo": result.ReturnTo})
}

func (h *AuthHandler) setSessionCookie(w stdhttp.ResponseWriter, token string) {
	stdhttp.SetCookie(w, &stdhttp.Cookie{
		Name: sessionCookieName, Value: token, Path: "/",
		HttpOnly: true, Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode,
		MaxAge: int((30 * 24 * time.Hour).Seconds()),
	})
}

func (h *AuthHandler) Me(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	user, err := domain.RequireUser(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	profile, err := h.profiles.Get(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, userResponse(user, profile))
}

func (h *AuthHandler) ChangePassword(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	var dto struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := decodeJSON(w, r, &dto); err != nil {
		writeError(w, err)
		return
	}
	if err := h.service.ChangePassword(r.Context(), dto.CurrentPassword, dto.NewPassword); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(stdhttp.StatusNoContent)
}

func (h *AuthHandler) Logout(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	sessionToken := ""
	if cookie, err := r.Cookie(sessionCookieName); err == nil {
		sessionToken = cookie.Value
	}
	redirect, err := h.service.Logout(r.Context(), sessionToken)
	if err != nil {
		writeError(w, err)
		return
	}
	stdhttp.SetCookie(w, &stdhttp.Cookie{
		Name: sessionCookieName, Value: "", Path: "/", HttpOnly: true,
		Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode, MaxAge: -1,
	})
	writeJSON(w, stdhttp.StatusOK, map[string]string{"redirectTo": redirect})
}

func (h *AuthHandler) DeleteAccount(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if err := h.profiles.DeleteAccount(r.Context()); err != nil {
		writeError(w, err)
		return
	}
	stdhttp.SetCookie(w, &stdhttp.Cookie{
		Name: sessionCookieName, Value: "", Path: "/", HttpOnly: true,
		Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode, MaxAge: -1,
	})
	w.WriteHeader(stdhttp.StatusNoContent)
}

func (h *AuthHandler) clearLoginCookie(w stdhttp.ResponseWriter) {
	h.clearCookie(w, loginStateCookieName)
}

func (h *AuthHandler) clearRetryCookie(w stdhttp.ResponseWriter) {
	h.clearCookie(w, loginRetryCookieName)
}

func (h *AuthHandler) clearCookie(w stdhttp.ResponseWriter, name string) {
	stdhttp.SetCookie(w, &stdhttp.Cookie{
		Name: name, Value: "", Path: callbackPath,
		HttpOnly: true, Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode, MaxAge: -1,
	})
}

func truncate(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return text[:limit]
}

// allowedBeforePasswordChange is what an account that must choose a new password can still reach:
// find out who it is, change the password, and sign out.
var allowedBeforePasswordChange = map[string]bool{
	"/api/auth/me":          true,
	"/api/account/password": true,
}

func requireAuth(service port.AuthService, next stdhttp.Handler, protectWrites ...bool) stdhttp.Handler {
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		cookie, err := r.Cookie(sessionCookieName)
		if err != nil {
			writeError(w, domain.NewUnauthorizedError("Authentication is required."))
			return
		}
		user, err := service.Authenticate(r.Context(), cookie.Value)
		if err != nil {
			writeError(w, err)
			return
		}
		if user.MustChangePassword && !allowedBeforePasswordChange[r.URL.Path] {
			writeError(w, domain.NewForbiddenError("Choose a new password before continuing."))
			return
		}
		if len(protectWrites) > 0 && protectWrites[0] {
			release, err := service.HoldSession(r.Context(), cookie.Value, true)
			if err != nil {
				writeError(w, err)
				return
			}
			defer release()
		}
		next.ServeHTTP(w, r.WithContext(domain.ContextWithUser(r.Context(), user)))
	})
}
