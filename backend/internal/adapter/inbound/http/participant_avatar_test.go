package http

import (
	"context"
	"io"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/axelfrache/paper/backend/internal/core/service"
)

type participantProfiles struct {
	port.ProfileService
	opened string
}

func (p *participantProfiles) OpenAvatarForUser(_ context.Context, id string) (port.StoredImage, error) {
	p.opened = id
	return port.StoredImage{Body: io.NopCloser(strings.NewReader("avatar")), ContentType: "image/png"}, nil
}

func TestParticipantAvatarRequiresSharedAccess(t *testing.T) {
	repo := memory.NewNoteRepository()
	repo.AddUser("owner", "owner@example.com", "Owner")
	repo.AddUser("viewer", "viewer@example.com", "Viewer")
	notes := service.NewNote(repo, nil)
	owner := domain.ContextWithUser(context.Background(), domain.User{ID: "owner"})
	note, err := notes.CreateNote(owner, domain.NoteDraft{Title: "Shared"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := notes.ShareNote(owner, note.ID, "viewer@example.com", domain.NoteRoleViewer); err != nil {
		t.Fatal(err)
	}
	viewer := domain.ContextWithUser(context.Background(), domain.User{ID: "viewer"})
	if err := notes.AnswerShareInvite(viewer, note.ID, true); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		caller, target string
		allowed        bool
	}{
		{"owner", "viewer", true}, {"viewer", "owner", true}, {"stranger", "owner", false}, {"owner", "stranger", false},
	} {
		t.Run(tc.caller+"-"+tc.target, func(t *testing.T) {
			profiles := &participantProfiles{}
			request := httptest.NewRequest("GET", "/", nil)
			request.SetPathValue("id", note.ID)
			request.SetPathValue("userID", tc.target)
			request = request.WithContext(domain.ContextWithUser(request.Context(), domain.User{ID: tc.caller}))
			response := httptest.NewRecorder()
			NewProfileHandler(profiles).ParticipantAvatar(notes).ServeHTTP(response, request)
			if tc.allowed {
				if response.Code != 200 || profiles.opened != tc.target || response.Header().Get("Cache-Control") != "private, no-store" {
					t.Fatalf("unexpected avatar response: %d %s", response.Code, profiles.opened)
				}
			} else if response.Code == 200 || profiles.opened != "" {
				t.Fatal("unauthorized avatar access")
			}
		})
	}
}
