package http

import (
	"encoding/json"
	"errors"
	stdhttp "net/http"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type errorResponse struct {
	Error string `json:"error"`
}

func writeJSON(w stdhttp.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w stdhttp.ResponseWriter, err error) {
	status := stdhttp.StatusInternalServerError
	message := "Something went wrong."

	var appErr *domain.AppError
	if errors.As(err, &appErr) {
		message = appErr.Message
		switch appErr.Kind {
		case domain.KindInvalid:
			status = stdhttp.StatusBadRequest
		case domain.KindNotFound:
			status = stdhttp.StatusNotFound
		case domain.KindTooLarge:
			status = stdhttp.StatusRequestEntityTooLarge
		case domain.KindUnsupportedMedia:
			status = stdhttp.StatusUnsupportedMediaType
		case domain.KindAIUnavailable:
			// Not 502 or 504: CDNs such as Cloudflare replace those bodies with
			// their own error page, which hides the message from the user.
			status = stdhttp.StatusServiceUnavailable
			if appErr.Status >= 400 && appErr.Status < 500 {
				status = stdhttp.StatusBadRequest
			}
		case domain.KindUnauthorized:
			status = stdhttp.StatusUnauthorized
		case domain.KindForbidden:
			status = stdhttp.StatusForbidden
		case domain.KindConflict:
			status = stdhttp.StatusConflict
		case domain.KindRateLimited:
			status = stdhttp.StatusTooManyRequests
		}
	}

	writeJSON(w, status, errorResponse{Error: message})
}
