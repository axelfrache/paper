package linkpreview

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync/atomic"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func TestBlockedAddresses(t *testing.T) {
	for _, raw := range []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "0.1.2.3",
		"100.64.0.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
	} {
		if !blocked(netip.MustParseAddr(raw)) {
			t.Errorf("%s should be blocked", raw)
		}
	}
	for _, raw := range []string{"93.184.216.34", "1.1.1.1", "2606:4700:4700::1111"} {
		if blocked(netip.MustParseAddr(raw)) {
			t.Errorf("%s should be allowed", raw)
		}
	}
}

func TestPreviewRefusesLoopbackAndPrivateTargets(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		_, _ = w.Write([]byte(`<title>secret</title>`))
	}))
	defer server.Close()

	fetcher := New()
	for _, target := range []string{server.URL, "http://localhost" + server.URL[len("http://127.0.0.1"):], "http://169.254.169.254/latest/meta-data/"} {
		_, err := fetcher.Preview(context.Background(), target)
		var appErr *domain.AppError
		if !errors.As(err, &appErr) || appErr.Kind != domain.KindNotFound {
			t.Fatalf("%s: expected not-found error, got %v", target, err)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("internal server was reached %d times", hits.Load())
	}
}

func TestPreviewRejectsNonHTTPSchemes(t *testing.T) {
	for _, target := range []string{"file:///etc/passwd", "gopher://example.com", "javascript:alert(1)", "http://user:pass@example.com", ""} {
		_, err := New().Preview(context.Background(), target)
		var appErr *domain.AppError
		if !errors.As(err, &appErr) || appErr.Kind != domain.KindInvalid {
			t.Fatalf("%q: expected invalid error, got %v", target, err)
		}
	}
}

func TestPreviewReadsOpenGraphAndCaches(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<html><head>
<title>Fallback</title>
<meta property="og:title" content="Paper &amp; notes">
<meta content='A   calm place' name="description">
<META PROPERTY="og:image" CONTENT="/cover.png">
<meta property="og:site_name" content="Paper">
</head></html>`))
	}))
	defer server.Close()

	fetcher := newFetcher(func(netip.Addr) bool { return false })
	for range 2 {
		preview, err := fetcher.Preview(context.Background(), server.URL+"/page#section")
		if err != nil {
			t.Fatal(err)
		}
		want := domain.LinkPreview{URL: server.URL + "/page", Title: "Paper & notes", Description: "A calm place", Image: server.URL + "/cover.png", SiteName: "Paper"}
		if preview != want {
			t.Fatalf("got %+v, want %+v", preview, want)
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("expected one fetch thanks to the cache, got %d", hits.Load())
	}
}

func TestPreviewFallsBackToTitleTag(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(`<title> Plain
 page </title>`))
	}))
	defer server.Close()

	preview, err := newFetcher(func(netip.Addr) bool { return false }).Preview(context.Background(), server.URL)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Title != "Plain page" || preview.Image != "" {
		t.Fatalf("unexpected preview %+v", preview)
	}
}
