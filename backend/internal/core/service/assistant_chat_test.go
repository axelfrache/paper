package service

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type conversationStub struct {
	chatAssistantStub
	requests []domain.AssistantRequest
	respond  func(context.Context, domain.AssistantRequest) (domain.AssistantResponse, error)
}

func (a *conversationStub) ChatEnabled() bool         { return true }
func (a *conversationStub) ChatBudget() time.Duration { return time.Second }
func (a *conversationStub) Chat(ctx context.Context, req domain.AssistantRequest) (domain.AssistantResponse, error) {
	a.requests = append(a.requests, req)
	return a.respond(ctx, req)
}
func textProposal(text string, citations []domain.ChatCitation) domain.AssistantResponse {
	raw, _ := json.Marshal(assistantProposal{Kind: "text", Text: text, Citations: citations, Diagram: assistantDiagram{Mode: "none"}})
	return domain.AssistantResponse{Message: domain.AssistantMessage{Role: "assistant", Content: string(raw)}}
}
func toolCall(name, args string) domain.AssistantResponse {
	call := domain.AssistantToolCall{ID: "one", Type: "function"}
	call.Function.Name = name
	call.Function.Arguments = args
	return domain.AssistantResponse{Message: domain.AssistantMessage{Role: "assistant", ToolCalls: []domain.AssistantToolCall{call}}}
}

func TestStructuredChatUsesDraftAndVerifiesCitations(t *testing.T) {
	repo := memory.NewNoteRepository()
	ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "one"})
	note, _ := repo.Create(ctx, "one", domain.NoteDraft{Title: "Saved", Content: "Old content"})
	ai := &conversationStub{}
	ai.respond = func(_ context.Context, req domain.AssistantRequest) (domain.AssistantResponse, error) {
		if req.Messages[0].Role != "system" || !strings.Contains(req.Messages[1].Content, "Latest draft") || strings.Contains(req.Messages[1].Content, "Old content") {
			t.Fatal("lost draft or roles")
		}
		if len(req.Tools) > 0 || len(req.Schema) == 0 {
			t.Fatal("unexpected tools or missing schema")
		}
		return textProposal("Summary", []domain.ChatCitation{{NoteID: note.ID, Quote: "Latest draft"}}), nil
	}
	service := NewNote(repo, ai)
	answer, err := service.Chat(ctx, domain.ChatRequest{Scope: "note", NoteID: note.ID, Draft: &domain.ChatContext{Content: "Latest draft"}, Messages: []domain.ChatMessage{{Role: "user", Content: "Summarize"}}})
	if err != nil || len(answer.Citations) != 1 || len(answer.SourceIDs) != 1 || len(answer.ConsultedSourceIDs) != 1 {
		t.Fatalf("answer: %#v %v", answer, err)
	}
	saved, _ := repo.GetByID(ctx, "one", note.ID)
	if saved.Content != "Old content" {
		t.Fatal("changed note")
	}
}

func TestStructuredChatDropsInventedQuotesAndRejectsRevokedSources(t *testing.T) {
	for _, revoke := range []bool{false, true} {
		t.Run(map[bool]string{false: "quote", true: "revocation"}[revoke], func(t *testing.T) {
			repo := memory.NewNoteRepository()
			ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "one"})
			note, _ := repo.Create(ctx, "one", domain.NoteDraft{Content: "Known text"})
			ai := &conversationStub{}
			ai.respond = func(context.Context, domain.AssistantRequest) (domain.AssistantResponse, error) {
				quote := "Invented text"
				if revoke {
					quote = "Known text"
					repo.Delete(ctx, "one", note.ID)
				}
				return textProposal("Answer", []domain.ChatCitation{{NoteID: note.ID, Quote: quote}}), nil
			}
			answer, err := NewNote(repo, ai).Chat(ctx, domain.ChatRequest{Scope: "note", NoteID: note.ID, Messages: []domain.ChatMessage{{Role: "user", Content: "Read"}}})
			if revoke && err == nil {
				t.Fatal("accepted a revoked source")
			}
			if !revoke && (err != nil || len(answer.Citations) != 0 || len(answer.SourceIDs) != 0) {
				t.Fatalf("invented quote was not dropped: %#v %v", answer, err)
			}
		})
	}
}

func TestToolsRejectPrivateAndPendingNotesAndUnsafeArguments(t *testing.T) {
	repo := memory.NewNoteRepository()
	ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "reader"})
	note, _ := repo.Create(ctx, "owner", domain.NoteDraft{Content: "Secret"})
	tools := newAssistantReads(repo, "reader")
	for _, name := range []string{"read_note", "get_linked_notes", "delete_note"} {
		args := `{"noteId":"` + note.ID + `"}`
		if name == "read_note" {
			args = `{"noteId":"` + note.ID + `","startLine":1}`
		}
		if _, err := tools.execute(ctx, name, args); err == nil {
			t.Fatalf("allowed %s", name)
		}
	}
	if _, err := tools.execute(ctx, "search_notes", `{"query":"x","userId":"owner"}`); err == nil {
		t.Fatal("accepted injected user")
	}
}

func TestLibraryToolsReadBeyondInitialContext(t *testing.T) {
	repo := memory.NewNoteRepository()
	ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "one"})
	note, _ := repo.Create(ctx, "one", domain.NoteDraft{Title: "Sync", Content: "SQLite keeps changes offline."})
	ai := &conversationStub{}
	ai.respond = func(_ context.Context, req domain.AssistantRequest) (domain.AssistantResponse, error) {
		if len(ai.requests) == 1 {
			return toolCall("read_note", `{"noteId":"`+note.ID+`","startLine":1}`), nil
		}
		if len(req.Tools) > 0 {
			return domain.AssistantResponse{Message: domain.AssistantMessage{Content: "ready"}}, nil
		}
		found := false
		for _, message := range req.Messages {
			if message.Role == "tool" && strings.Contains(message.Content, "SQLite") {
				found = true
			}
		}
		if !found {
			t.Fatal("missing tool result")
		}
		return textProposal("Uses SQLite", []domain.ChatCitation{{NoteID: note.ID, Quote: "SQLite keeps changes offline."}}), nil
	}
	answer, err := NewNote(repo, ai).Chat(ctx, domain.ChatRequest{Scope: "all", Messages: []domain.ChatMessage{{Role: "user", Content: "Compare architecture"}}})
	if err != nil || len(answer.SourceIDs) != 1 {
		t.Fatalf("answer: %#v %v", answer, err)
	}
}

func TestSelectionDoesNotEnableBroaderTools(t *testing.T) {
	repo := memory.NewNoteRepository()
	ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "one"})
	note, _ := repo.Create(ctx, "one", domain.NoteDraft{Content: "Secret introduction\nChosen"})
	ai := &conversationStub{}
	ai.respond = func(_ context.Context, req domain.AssistantRequest) (domain.AssistantResponse, error) {
		for _, message := range req.Messages {
			if strings.Contains(message.Content, "Secret introduction") {
				t.Fatal("selection leaked context")
			}
		}
		if len(req.Tools) > 0 {
			t.Fatal("selection enabled tools")
		}
		return textProposal("Rewritten", nil), nil
	}
	_, err := NewNote(repo, ai).Chat(ctx, domain.ChatRequest{Scope: "selection", NoteID: note.ID, Selection: "Chosen", Action: domain.AIActionCleanUp, Messages: []domain.ChatMessage{{Role: "user", Content: "Rewrite"}}})
	if err != nil {
		t.Fatal(err)
	}
}

func TestAnswerToolAvoidsASecondGeneration(t *testing.T) {
	for _, usable := range []bool{true, false} {
		repo := memory.NewNoteRepository()
		ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "one"})
		ai := &conversationStub{}
		ai.respond = func(_ context.Context, req domain.AssistantRequest) (domain.AssistantResponse, error) {
			if len(req.Tools) == 0 {
				return textProposal("Fallback", nil), nil
			}
			if !strings.Contains(string(req.Tools), `"name":"answer"`) {
				t.Fatal("answer tool not offered")
			}
			if usable {
				return toolCall("answer", `{"kind":"text","text":"Direct","citations":[]}`), nil
			}
			return toolCall("answer", `{"text":`), nil
		}
		answer, err := NewNote(repo, ai).Chat(ctx, domain.ChatRequest{Scope: "all", Messages: []domain.ChatMessage{{Role: "user", Content: "Anything"}}})
		want, calls := "Direct", 1
		if !usable {
			want, calls = "Fallback", 2
		}
		if err != nil || answer.Text != want || len(ai.requests) != calls {
			t.Fatalf("usable=%t: %#v %v after %d calls", usable, answer, err, len(ai.requests))
		}
	}
}

func TestExtraCitationsNeverRejectAnAnswer(t *testing.T) {
	for action, want := range map[domain.AIAction]int{"": maxCitations, domain.AIActionImproveClarity: 0} {
		repo := memory.NewNoteRepository()
		ctx := domain.ContextWithUser(context.Background(), domain.User{ID: "one"})
		note, _ := repo.Create(ctx, "one", domain.NoteDraft{Content: "Known text"})
		ai := &conversationStub{}
		ai.respond = func(context.Context, domain.AssistantRequest) (domain.AssistantResponse, error) {
			citations := make([]domain.ChatCitation, maxCitations+5)
			for i := range citations {
				citations[i] = domain.ChatCitation{NoteID: note.ID, Quote: "Known text"}
			}
			return textProposal("Answer", citations), nil
		}
		answer, err := NewNote(repo, ai).Chat(ctx, domain.ChatRequest{Scope: "note", NoteID: note.ID, Action: action, Messages: []domain.ChatMessage{{Role: "user", Content: "Read"}}})
		if err != nil || len(answer.Citations) != want {
			t.Fatalf("action %q: %d citations, %v", action, len(answer.Citations), err)
		}
	}
}
