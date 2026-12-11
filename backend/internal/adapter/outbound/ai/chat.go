package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

func (c *Client) ChatEnabled() bool         { return c.provider != "ollama" }
func (c *Client) ChatBudget() time.Duration { return c.http.Timeout }

func (c *Client) Chat(ctx context.Context, req domain.AssistantRequest) (domain.AssistantResponse, error) {
	gateway := c.provider == "ai-gateway"
	if gateway {
		if c.apiKey == "" {
			return domain.AssistantResponse{}, domain.NewAIError(500, "AI Gateway API key is not configured on the server.")
		}
		if err := c.checkChatCapabilities(ctx); err != nil {
			return domain.AssistantResponse{}, err
		}
	}
	model := c.model
	if gateway && (model == "" || strings.HasPrefix(model, "ai-gateway:")) {
		model = "ai-gateway:auto"
		if len(req.Tools) > 0 {
			model = "ai-gateway:tools"
		} else if len(req.Schema) > 0 {
			model = "ai-gateway:json"
		}
	}
	payload := map[string]any{"model": fallback(model, "llama3.1"), "messages": req.Messages, "max_tokens": 4096, "temperature": 0.2}
	if gateway {
		payload["mcp_enabled"] = false
		// Reasoning models spend this budget on thinking before the answer, so
		// a small one truncates even a short rewrite.
		payload["max_tokens"] = 16384
	}
	if len(req.Tools) > 0 {
		payload["tools"] = req.Tools
		payload["tool_choice"] = "auto"
	}
	if len(req.Schema) > 0 {
		payload["response_format"] = map[string]any{"type": "json_schema", "json_schema": map[string]any{"name": "paper_proposal", "strict": true, "schema": req.Schema}}
	}
	base := c.baseURL
	if gateway && !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	raw, err := c.postJSON(ctx, base+"/chat/completions", payload, c.apiKey != "")
	if err != nil {
		return domain.AssistantResponse{}, err
	}
	var result struct {
		Model        string `json:"model"`
		FallbackUsed bool   `json:"fallback_used"`
		Choices      []struct {
			Message      domain.AssistantMessage `json:"message"`
			FinishReason string                  `json:"finish_reason"`
		} `json:"choices"`
	}
	if json.Unmarshal(raw, &result) != nil || len(result.Choices) == 0 {
		return domain.AssistantResponse{}, domain.NewAIError(502, "The AI provider returned an invalid chat response.")
	}
	choice := result.Choices[0]
	if choice.FinishReason == "length" {
		return domain.AssistantResponse{}, domain.NewAIError(502, "The AI response was cut short. Try a smaller passage.")
	}
	if len(choice.Message.Content) > 200000 || len(choice.Message.ToolCalls) > 8 {
		return domain.AssistantResponse{}, domain.NewAIError(502, "The AI response exceeded the allowed size.")
	}
	return domain.AssistantResponse{Message: choice.Message, Model: result.Model, FinishReason: choice.FinishReason, FallbackUsed: result.FallbackUsed}, nil
}

func (c *Client) checkChatCapabilities(ctx context.Context) error {
	base := strings.TrimSuffix(c.baseURL, "/v1")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/v1/capabilities", nil)
	if err != nil {
		return domain.NewAIError(500, "Unable to prepare the AI request.")
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	response, err := c.http.Do(req)
	if err != nil {
		return domain.NewAIError(502, "Unable to check AI Gateway chat capabilities.")
	}
	defer response.Body.Close()
	var capabilities struct {
		ClientManagedTools bool `json:"client_managed_tools"`
	}
	if response.StatusCode != 200 || json.NewDecoder(http.MaxBytesReader(nil, response.Body, 4096)).Decode(&capabilities) != nil || !capabilities.ClientManagedTools {
		return domain.NewAIError(502, "Update AI Gateway to a version supporting client-managed tools before using Paper chat.")
	}
	return nil
}
