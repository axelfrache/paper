package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

var assistantTools = json.RawMessage(`[
 {"type":"function","function":{"name":"search_notes","description":"Search notes accessible to the current user. Returns note IDs, titles and short excerpts. Use read_note before citing a result.","parameters":{"type":"object","additionalProperties":false,"required":["query"],"properties":{"query":{"type":"string"}}}}},
 {"type":"function","function":{"name":"read_note","description":"Read a bounded passage from an accessible note. startLine is 1-based. Use nextLine to continue.","parameters":{"type":"object","additionalProperties":false,"required":["noteId","startLine"],"properties":{"noteId":{"type":"string"},"startLine":{"type":"integer","minimum":1}}}}},
 {"type":"function","function":{"name":"get_linked_notes","description":"Find accessible notes referenced by wiki links in a note. Returns IDs and titles; use read_note for their content.","parameters":{"type":"object","additionalProperties":false,"required":["noteId"],"properties":{"noteId":{"type":"string"}}}}}
]`)

const answerToolName = "answer"

// libraryTools adds an answer tool to the read tools, so a model that is done
// searching delivers its proposal without a second generation.
var libraryTools = withAnswerTool(assistantTools, proposalSchema)

func withAnswerTool(tools, schema json.RawMessage) json.RawMessage {
	var list []json.RawMessage
	if err := json.Unmarshal(tools, &list); err != nil {
		panic(err)
	}
	answer, err := json.Marshal(map[string]any{"type": "function", "function": map[string]any{
		"name":        answerToolName,
		"description": "Deliver the final proposal. Use kind text with an empty diagram of mode none.",
		"parameters":  schema,
	}})
	if err != nil {
		panic(err)
	}
	merged, err := json.Marshal(append(list, answer))
	if err != nil {
		panic(err)
	}
	return merged
}

type assistantReads struct {
	repo     port.NoteRepository
	userID   string
	passages map[string][]string
	order    []string
}

func newAssistantReads(repo port.NoteRepository, userID string) *assistantReads {
	return &assistantReads{repo: repo, userID: userID, passages: map[string][]string{}}
}
func (r *assistantReads) remember(id, content string) {
	if _, ok := r.passages[id]; !ok {
		r.order = append(r.order, id)
	}
	r.passages[id] = append(r.passages[id], content)
}
func (r *assistantReads) contains(id, quote string) bool {
	for _, passage := range r.passages[id] {
		if strings.Contains(passage, quote) {
			return true
		}
	}
	return false
}
func decodeStrictJSON(raw string, target any) error {
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return errors.New("extra JSON data")
	}
	return nil
}

func (r *assistantReads) execute(ctx context.Context, name, arguments string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if len(arguments) > 4096 {
		return "", errors.New("arguments too large")
	}
	var result any
	switch name {
	case "search_notes":
		var args struct {
			Query string `json:"query"`
		}
		if err := decodeStrictJSON(arguments, &args); err != nil {
			return "", err
		}
		if strings.TrimSpace(args.Query) == "" || len(args.Query) > 500 {
			return "", errors.New("invalid query")
		}
		var notes []domain.Note
		var err error
		if search, ok := r.repo.(port.AINoteSearch); ok {
			notes, err = search.SearchAI(ctx, r.userID, args.Query, 8)
		} else {
			notes, err = r.repo.List(ctx, r.userID)
			notes = rankNotes(args.Query, notes)
		}
		if err != nil {
			return "", err
		}
		if len(notes) > 8 {
			notes = notes[:8]
		}
		matches := []map[string]any{}
		for _, note := range notes {
			text, _ := maskDiagramMarkers(note.Content)
			matches = append(matches, map[string]any{"noteId": note.ID, "title": chatExcerpt(note.Title, 500), "excerpt": chatExcerpt(text, 500)})
		}
		result = map[string]any{"matches": matches}
	case "read_note":
		var args struct {
			NoteID    string `json:"noteId"`
			StartLine int    `json:"startLine"`
		}
		if err := decodeStrictJSON(arguments, &args); err != nil {
			return "", err
		}
		if args.StartLine < 1 || len(args.NoteID) > 200 {
			return "", errors.New("invalid note or start line")
		}
		note, err := r.repo.GetByID(ctx, r.userID, args.NoteID)
		if err != nil {
			return "", err
		}
		content, _ := maskDiagramMarkers(note.Content)
		lines := strings.Split(content, "\n")
		if args.StartLine > len(lines) {
			return "", errors.New("start line outside note")
		}
		end := min(len(lines), args.StartLine-1+80)
		passage := strings.Join(lines[args.StartLine-1:end], "\n")
		for len(passage) > 8000 && end > args.StartLine {
			end--
			passage = strings.Join(lines[args.StartLine-1:end], "\n")
		}
		truncated := len(passage) > 8000
		passage = chatExcerpt(passage, 8000)
		next := 0
		if end < len(lines) {
			next = end + 1
		}
		if len(r.passages) >= 16 && len(r.passages[note.ID]) == 0 {
			return "", errors.New("note budget exceeded")
		}
		r.remember(note.ID, passage)
		result = map[string]any{"noteId": note.ID, "title": chatExcerpt(note.Title, 500), "content": passage, "startLine": args.StartLine, "nextLine": next, "lineTruncated": truncated}
	case "get_linked_notes":
		var args struct {
			NoteID string `json:"noteId"`
		}
		if err := decodeStrictJSON(arguments, &args); err != nil {
			return "", err
		}
		note, err := r.repo.GetByID(ctx, r.userID, args.NoteID)
		if err != nil {
			return "", err
		}
		links := regexp.MustCompile(`\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]`).FindAllStringSubmatch(note.Content, 100)
		titles := map[string]bool{}
		for _, match := range links {
			titles[strings.ToLower(strings.TrimSpace(match[1]))] = true
		}
		notes, err := r.repo.List(ctx, r.userID)
		if err != nil {
			return "", err
		}
		matches := []map[string]string{}
		for _, linked := range notes {
			if titles[strings.ToLower(linked.Title)] {
				matches = append(matches, map[string]string{"noteId": linked.ID, "title": chatExcerpt(linked.Title, 500)})
			}
			if len(matches) == 20 {
				break
			}
		}
		result = map[string]any{"matches": matches}
	default:
		return "", errors.New("unknown tool")
	}
	data, err := json.Marshal(result)
	return string(data), err
}
