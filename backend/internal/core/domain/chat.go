package domain

type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type ChatContext struct {
	NoteID  string   `json:"noteId,omitempty"`
	Title   string   `json:"title"`
	Content string   `json:"content"`
	Tags    []string `json:"tags"`
}

type ChatRequest struct {
	Scope     string        `json:"scope"`
	NoteID    string        `json:"noteId"`
	NoteIDs   []string      `json:"noteIds,omitempty"`
	Draft     *ChatContext  `json:"draft,omitempty"`
	Selection string        `json:"selection,omitempty"`
	Action    AIAction      `json:"action,omitempty"`
	Messages  []ChatMessage `json:"messages"`
}

type ChatAnswer struct {
	Citations          []ChatCitation `json:"citations,omitempty"`
	ConsultedSourceIDs []string       `json:"consultedSourceIds,omitempty"`
	Operation          string         `json:"operation,omitempty"`
	Text               string         `json:"text"`
	SourceIDs          []string       `json:"sourceIds"`
}

type ChatTitleRequest struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
}

type ChatTitle struct {
	Title string `json:"title"`
}
