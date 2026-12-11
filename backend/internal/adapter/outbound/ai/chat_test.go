package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func TestGatewayChatUsesCapabilitiesRolesAndIsolatedTools(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer key" {
			t.Error("missing gateway auth")
		}
		if r.URL.Path == "/v1/capabilities" {
			w.Write([]byte(`{"client_managed_tools":true}`))
			return
		}
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		var request struct {
			Model          string                    `json:"model"`
			MCPEnabled     *bool                     `json:"mcp_enabled"`
			Messages       []domain.AssistantMessage `json:"messages"`
			ResponseFormat json.RawMessage           `json:"response_format"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Fatal(err)
		}
		if request.MCPEnabled == nil || *request.MCPEnabled {
			t.Error("global tools not disabled")
		}
		if request.Messages[0].Role != "system" || request.Messages[1].Role != "user" {
			t.Error("roles lost")
		}
		if calls == 0 && request.Model != "ai-gateway:tools" {
			t.Error("wrong tool routing")
		}
		if calls == 1 && (request.Model != "ai-gateway:json" || len(request.ResponseFormat) == 0) {
			t.Error("missing structured response")
		}
		calls++
		w.Write([]byte(`{"model":"provider:actual","fallback_used":true,"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}`))
	}))
	defer server.Close()
	client := New(Config{Provider: "ai-gateway", BaseURL: server.URL, APIKey: "key", Model: "ai-gateway:json"})
	request := domain.AssistantRequest{Messages: []domain.AssistantMessage{{Role: "system", Content: "Rules"}, {Role: "user", Content: "Question"}}, Tools: json.RawMessage(`[{"type":"function"}]`)}
	response, err := client.Chat(context.Background(), request)
	if err != nil || response.Model != "provider:actual" || !response.FallbackUsed {
		t.Fatalf("response: %#v %v", response, err)
	}
	request.Tools = nil
	request.Schema = json.RawMessage(`{"type":"object"}`)
	if _, err := client.Chat(context.Background(), request); err != nil {
		t.Fatal(err)
	}
}

func TestGatewayChatRejectsOldGatewayBeforeSendingNotes(t *testing.T) {
	posted := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			posted = true
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	client := New(Config{Provider: "ai-gateway", BaseURL: server.URL, APIKey: "key"})
	_, err := client.Chat(context.Background(), domain.AssistantRequest{Messages: []domain.AssistantMessage{{Role: "user", Content: "private"}}})
	if err == nil || posted {
		t.Fatal("sent content without capability check")
	}
}

func TestCompatibleChatPreservesPinnedModelAndToolCalls(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request map[string]any
		json.NewDecoder(r.Body).Decode(&request)
		if request["model"] != "local-model" || request["mcp_enabled"] != nil {
			t.Error("gateway-specific routing leaked")
		}
		w.Write([]byte(`{"model":"local-model","choices":[{"message":{"role":"assistant","content":null,"tool_calls":[{"id":"one","type":"function","function":{"name":"search_notes","arguments":"{\"query\":\"offline\"}"}}]},"finish_reason":"tool_calls"}]}`))
	}))
	defer server.Close()
	client := New(Config{Provider: "openai-compatible", BaseURL: server.URL, Model: "local-model"})
	response, err := client.Chat(context.Background(), domain.AssistantRequest{})
	if err != nil || len(response.Message.ToolCalls) != 1 {
		t.Fatalf("lost tool calls: %#v %v", response, err)
	}
}
