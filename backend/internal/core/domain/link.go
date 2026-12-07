package domain

// LinkPreview is what an external page says about itself (OpenGraph or plain HTML meta).
type LinkPreview struct {
	URL         string
	Title       string
	Description string
	Image       string
	SiteName    string
}
