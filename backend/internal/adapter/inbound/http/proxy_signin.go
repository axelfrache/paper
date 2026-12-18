package http

import (
	"log"
	stdhttp "net/http"
	"strings"
)

// signInWithProxy turns the assertion a trusted proxy adds to each request into a Paper
// session before the request reaches its route, so every route sees whom the proxy signed in.
func (h *AuthHandler) signInWithProxy(next stdhttp.Handler) stdhttp.Handler {
	if h.config.ProxyHeader == "" {
		return next
	}
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		assertion := r.Header.Get(h.config.ProxyHeader)
		if assertion == "" || !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}
		current := ""
		if cookie, err := r.Cookie(sessionCookieName); err == nil {
			current = cookie.Value
		}
		token, err := h.service.SignInWithProxy(r.Context(), assertion, current)
		if err != nil {
			// The proxy names someone Paper refuses: the session it holds may be someone else's.
			log.Printf("auth: proxy sign-in refused: %v", err)
			token = ""
		}
		if token != current {
			if token == "" {
				stdhttp.SetCookie(w, &stdhttp.Cookie{
					Name: sessionCookieName, Value: "", Path: "/", HttpOnly: true,
					Secure: h.config.CookieSecure, SameSite: stdhttp.SameSiteLaxMode, MaxAge: -1,
				})
			} else {
				h.setSessionCookie(w, token)
			}
			r = withSessionCookie(r, token)
		}
		next.ServeHTTP(w, r)
	})
}

func withSessionCookie(r *stdhttp.Request, token string) *stdhttp.Request {
	r = r.Clone(r.Context())
	cookies := r.Cookies()
	r.Header.Del("Cookie")
	for _, cookie := range cookies {
		if cookie.Name != sessionCookieName {
			r.AddCookie(cookie)
		}
	}
	if token != "" {
		r.AddCookie(&stdhttp.Cookie{Name: sessionCookieName, Value: token})
	}
	return r
}
