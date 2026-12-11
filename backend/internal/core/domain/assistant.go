package domain

import "encoding/json"

type AssistantToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
	// ThoughtSignature must be replayed as received for Gemini tool calls.
	ThoughtSignature string `json:"thought_signature,omitempty"`
}

type AssistantMessage struct {
	Role       string              `json:"role"`
	Content    string              `json:"content"`
	ToolCalls  []AssistantToolCall `json:"tool_calls,omitempty"`
	ToolCallID string              `json:"tool_call_id,omitempty"`
}

type AssistantRequest struct {
	Messages []AssistantMessage
	Tools    json.RawMessage
	Schema   json.RawMessage
}

type AssistantResponse struct {
	Message      AssistantMessage
	Model        string
	FinishReason string
	FallbackUsed bool
}

type ChatCitation struct {
	NoteID string `json:"noteId"`
	Quote  string `json:"quote"`
}
