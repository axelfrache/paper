package http

import (
	stdhttp "net/http"

	"github.com/axelfrache/paper/backend/internal/core/port"
)

type linkPreviewDTO struct {
	URL         string `json:"url"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Image       string `json:"image,omitempty"`
	SiteName    string `json:"siteName,omitempty"`
}

func linkPreview(links port.LinkPreviewer) stdhttp.HandlerFunc {
	return func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		preview, err := links.Preview(r.Context(), r.URL.Query().Get("url"))
		if err != nil {
			writeError(w, err)
			return
		}
		w.Header().Set("Cache-Control", "private, max-age=3600")
		writeJSON(w, stdhttp.StatusOK, linkPreviewDTO(preview))
	}
}
