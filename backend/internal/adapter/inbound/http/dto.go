package http

import (
	"net/url"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type noteDraftDTO struct {
	ID                string     `json:"id"`
	ExpectedUpdatedAt *time.Time `json:"expectedUpdatedAt"`
	FolderID          *string    `json:"folderId"`
	Title             string     `json:"title"`
	Content           string     `json:"content"`
	Tags              []string   `json:"tags"`
	Favorite          bool       `json:"favorite"`
}

func (d noteDraftDTO) toDomain() domain.NoteDraft {
	return domain.NoteDraft{
		ID:                d.ID,
		ExpectedUpdatedAt: d.ExpectedUpdatedAt,
		FolderID:          d.FolderID,
		Title:             d.Title,
		Content:           d.Content,
		Tags:              d.Tags,
		Favorite:          d.Favorite,
	}
}

type noteDTO struct {
	Participants []noteShareDTO `json:"participants"`
	FolderID     *string        `json:"folderId"`
	ID           string         `json:"id"`
	Title        string         `json:"title"`
	Content      string         `json:"content"`
	Tags         []string       `json:"tags"`
	Favorite     bool           `json:"favorite"`
	Role         string         `json:"role"`
	Shared       bool           `json:"shared"`
	CreatedAt    time.Time      `json:"createdAt"`
	UpdatedAt    time.Time      `json:"updatedAt"`
}

func newNoteDTO(note domain.Note) noteDTO {
	participants := make([]noteShareDTO, 0, len(note.Participants))
	for _, participant := range note.Participants {
		participants = append(participants, newNoteParticipantDTO(note.ID, participant))
	}
	return noteDTO{
		Participants: participants,
		FolderID:     note.FolderID,
		ID:           note.ID,
		Title:        note.Title,
		Content:      note.Content,
		Tags:         note.Tags,
		Favorite:     note.Favorite,
		Role:         string(note.Role),
		Shared:       note.Shared,
		CreatedAt:    note.CreatedAt,
		UpdatedAt:    note.UpdatedAt,
	}
}

func newNoteListDTO(notes []domain.Note) []noteDTO {
	out := make([]noteDTO, 0, len(notes))
	for _, note := range notes {
		out = append(out, newNoteDTO(note))
	}
	return out
}

type searchRequestDTO struct {
	Query string   `json:"query"`
	Tags  []string `json:"tags"`
}

func (d searchRequestDTO) toDomain() domain.SearchQuery {
	return domain.SearchQuery{Query: d.Query, Tags: d.Tags}
}

type assistRequestDTO struct {
	Action domain.AIAction `json:"action"`
}

func (d assistRequestDTO) toDomain() domain.AIAction {
	return d.Action
}

type aiSuggestionDTO struct {
	Action domain.AIAction `json:"action"`
	Text   string          `json:"text"`
}

func newAISuggestionDTO(suggestion domain.AISuggestion) aiSuggestionDTO {
	return aiSuggestionDTO{
		Action: suggestion.Action,
		Text:   suggestion.Text,
	}
}

type askRequestDTO struct {
	Question string `json:"question"`
}

func (d askRequestDTO) toDomain() domain.AskRequest {
	return domain.AskRequest{Question: d.Question}
}

type askAnswerDTO struct {
	Answer    string   `json:"answer"`
	SourceIDs []string `json:"sourceIds"`
}

func newAskAnswerDTO(answer domain.AskAnswer) askAnswerDTO {
	return askAnswerDTO{
		Answer:    answer.Answer,
		SourceIDs: answer.SourceIDs,
	}
}

type aiGenerateRequestDTO struct {
	Prompt string `json:"prompt"`
}

func (d aiGenerateRequestDTO) toDomain() domain.AICompletionRequest {
	return domain.AICompletionRequest{Prompt: d.Prompt}
}

type aiGenerateResponseDTO struct {
	Text string `json:"text"`
}

func newAIGenerateResponseDTO(completion domain.AICompletion) aiGenerateResponseDTO {
	return aiGenerateResponseDTO{Text: completion.Text}
}

type noteImageDTO struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
	URL         string `json:"url"`
}

func newNoteImageDTO(image domain.NoteImage) noteImageDTO {
	return noteImageDTO{
		ID:          image.ID,
		Name:        image.Name,
		ContentType: image.ContentType,
		Size:        image.Size,
		URL:         image.URL,
	}
}

type shareRequestDTO struct {
	Email string `json:"email"`
	// UserID, from a user search suggestion, replaces Email when set.
	UserID string `json:"userId"`
	Role   string `json:"role"`
}

type userSuggestionDTO struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

type noteShareDTO struct {
	AvatarURL string `json:"avatarUrl,omitempty"`
	UserID    string `json:"userId"`
	Email     string `json:"email"`
	Name      string `json:"name"`
	Role      string `json:"role"`
	Pending   bool   `json:"pending"`
}

func newNoteShareDTO(share domain.NoteShare) noteShareDTO {
	return noteShareDTO{UserID: share.UserID, Email: share.Email, Name: share.Name, Role: string(share.Role), Pending: share.Pending}
}

type shareInviteDTO struct {
	NoteID     string    `json:"noteId"`
	NoteTitle  string    `json:"noteTitle"`
	OwnerEmail string    `json:"ownerEmail"`
	OwnerName  string    `json:"ownerName"`
	Role       string    `json:"role"`
	CreatedAt  time.Time `json:"createdAt"`
}

func newShareInviteDTO(invite domain.ShareInvite) shareInviteDTO {
	return shareInviteDTO{NoteID: invite.NoteID, NoteTitle: invite.NoteTitle, OwnerEmail: invite.OwnerEmail,
		OwnerName: invite.OwnerName, Role: string(invite.Role), CreatedAt: invite.CreatedAt}
}

func newNoteParticipantDTO(noteID string, share domain.NoteShare) noteShareDTO {
	dto := newNoteShareDTO(share)
	if share.HasAvatar {
		dto.AvatarURL = "/api/notes/" + url.PathEscape(noteID) + "/participants/" + url.PathEscape(share.UserID) + "/avatar"
	}
	return dto
}

type noteMessageDTO struct {
	ID         int64     `json:"id"`
	AuthorID   string    `json:"authorId"`
	AuthorName string    `json:"authorName"`
	Body       string    `json:"body"`
	CreatedAt  time.Time `json:"createdAt"`
}

func newNoteMessageDTO(m domain.NoteMessage) noteMessageDTO {
	return noteMessageDTO{ID: m.ID, AuthorID: m.AuthorID, AuthorName: m.AuthorName, Body: m.Body, CreatedAt: m.CreatedAt}
}
