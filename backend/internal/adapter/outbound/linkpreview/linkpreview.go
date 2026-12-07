// Package linkpreview fetches OpenGraph metadata of external pages for link hover previews.
package linkpreview

import (
	"context"
	"errors"
	"html"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

const (
	fetchTimeout = 5 * time.Second
	maxBodyBytes = 512 << 10
	maxRedirects = 3
	cacheTTL     = time.Hour
	cacheMax     = 1000
)

var errBlockedAddress = errors.New("link preview: address not allowed")

// Ranges that are not covered by netip's IsPrivate/IsLoopback/IsLinkLocal helpers but still reach non-public hosts.
var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
}

// blocked reports whether addr must never be dialed: anything that is not a public unicast address.
func blocked(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsPrivate() {
		return true
	}
	for _, prefix := range blockedPrefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

type cached struct {
	preview domain.LinkPreview
	expires time.Time
}

type Fetcher struct {
	client *http.Client
	mu     sync.Mutex
	cache  map[string]cached
}

func New() *Fetcher {
	return newFetcher(blocked)
}

func newFetcher(isBlocked func(netip.Addr) bool) *Fetcher {
	// Control runs on the resolved IP of every dial, redirects included, so DNS rebinding cannot slip through.
	dialer := &net.Dialer{Timeout: fetchTimeout, Control: func(_, address string, _ syscall.RawConn) error {
		addrPort, err := netip.ParseAddrPort(address)
		if err != nil || isBlocked(addrPort.Addr()) {
			return errBlockedAddress
		}
		return nil
	}}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   fetchTimeout,
		ResponseHeaderTimeout: fetchTimeout,
		MaxIdleConns:          16,
		IdleConnTimeout:       30 * time.Second,
	}
	return &Fetcher{
		cache: map[string]cached{},
		client: &http.Client{
			Timeout:   fetchTimeout,
			Transport: transport,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= maxRedirects {
					return errors.New("link preview: too many redirects")
				}
				return checkURL(req.URL)
			},
		},
	}
}

func checkURL(u *url.URL) error {
	if (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return domain.NewInvalidError("Only http and https links can be previewed.")
	}
	return nil
}

func (f *Fetcher) Preview(ctx context.Context, rawURL string) (domain.LinkPreview, error) {
	target, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return domain.LinkPreview{}, domain.NewInvalidError("Only http and https links can be previewed.")
	}
	if err := checkURL(target); err != nil {
		return domain.LinkPreview{}, err
	}
	target.Fragment = ""
	key := target.String()

	f.mu.Lock()
	hit, ok := f.cache[key]
	f.mu.Unlock()
	if ok && time.Now().Before(hit.expires) {
		return hit.preview, nil
	}

	preview, err := f.fetch(ctx, key)
	if err != nil {
		return domain.LinkPreview{}, domain.NewNotFoundError("No preview is available for this link.")
	}

	f.mu.Lock()
	if len(f.cache) >= cacheMax {
		// shortcut: drops the whole cache when full instead of evicting LRU, upgrade if previews become hot.
		f.cache = map[string]cached{}
	}
	f.cache[key] = cached{preview: preview, expires: time.Now().Add(cacheTTL)}
	f.mu.Unlock()
	return preview, nil
}

func (f *Fetcher) fetch(ctx context.Context, target string) (domain.LinkPreview, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return domain.LinkPreview{}, err
	}
	req.Header.Set("User-Agent", "PaperLinkPreview/1.0")
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	resp, err := f.client.Do(req)
	if err != nil {
		return domain.LinkPreview{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return domain.LinkPreview{}, errors.New("link preview: unexpected status " + resp.Status)
	}

	preview := domain.LinkPreview{URL: resp.Request.URL.String()}
	if mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type")); mediaType != "text/html" && mediaType != "application/xhtml+xml" {
		return preview, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if err != nil {
		return domain.LinkPreview{}, err
	}
	fillPreview(&preview, string(body), resp.Request.URL)
	return preview, nil
}

var (
	metaTagPattern   = regexp.MustCompile(`(?is)<meta\s[^>]*>`)
	attributePattern = regexp.MustCompile(`(?is)([a-z][a-z:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`)
	titlePattern     = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
)

// fillPreview reads meta tags with patterns, not a full HTML parser, which is enough for <head> metadata.
// shortcut: assumes UTF-8 pages; decode the declared charset if non-UTF-8 sites show garbled previews.
func fillPreview(preview *domain.LinkPreview, page string, base *url.URL) {
	meta := map[string]string{}
	for _, tag := range metaTagPattern.FindAllString(page, -1) {
		attrs := map[string]string{}
		for _, match := range attributePattern.FindAllStringSubmatch(tag, -1) {
			attrs[strings.ToLower(match[1])] = match[2] + match[3] + match[4]
		}
		key := strings.ToLower(attrs["property"])
		if key == "" {
			key = strings.ToLower(attrs["name"])
		}
		if _, seen := meta[key]; key != "" && !seen {
			meta[key] = clean(attrs["content"])
		}
	}
	first := func(keys ...string) string {
		for _, key := range keys {
			if meta[key] != "" {
				return meta[key]
			}
		}
		return ""
	}

	preview.Title = first("og:title", "twitter:title")
	if preview.Title == "" {
		if match := titlePattern.FindStringSubmatch(page); match != nil {
			preview.Title = clean(match[1])
		}
	}
	preview.Description = first("og:description", "twitter:description", "description")
	preview.SiteName = first("og:site_name")
	if raw := first("og:image", "og:image:url", "twitter:image"); raw != "" {
		if image, err := base.Parse(raw); err == nil && checkURL(image) == nil {
			preview.Image = image.String()
		}
	}
}

func clean(value string) string {
	return strings.Join(strings.Fields(html.UnescapeString(value)), " ")
}
