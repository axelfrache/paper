package domain

import (
	"regexp"
	"strings"
	"time"
)

type Note struct {
	FolderID *string
	ID       string
	OwnerID  string
	Title    string
	Content  string
	Tags     []string
	Favorite bool
	// Role is the requesting user's access to the note.
	Role NoteRole
	// Shared is true when anyone besides the owner can open the note.
	Participants []NoteShare
	Shared       bool
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

type NoteRole string

const (
	NoteRoleOwner        NoteRole = "owner"
	NoteRoleCollaborator NoteRole = "collaborator"
	NoteRoleEditor       NoteRole = "editor"
	NoteRoleViewer       NoteRole = "viewer"
)

func (r NoteRole) CanEdit() bool {
	return r == NoteRoleOwner || r == NoteRoleCollaborator || r == NoteRoleEditor
}

// CanShare reports whether the role may invite or remove other people.
func (r NoteRole) CanShare() bool {
	return r == NoteRoleOwner || r == NoteRoleCollaborator
}

// Grantable reports whether the role can be given to an invited user.
func (r NoteRole) Grantable() bool {
	return r == NoteRoleCollaborator || r == NoteRoleEditor || r == NoteRoleViewer
}

type NoteShare struct {
	HasAvatar bool
	UserID    string
	Email     string
	Name      string
	Role      NoteRole
	// Pending is true until the invited user accepts the share.
	Pending bool
}

// ShareInvite is a share waiting for the invited user's answer.
type ShareInvite struct {
	NoteID     string
	NoteTitle  string
	OwnerEmail string
	OwnerName  string
	Role       NoteRole
	CreatedAt  time.Time
}

type NoteDraft struct {
	// ID is an optional client-generated id used only on creation, so a retried
	// creation after a lost response returns the same note instead of a duplicate.
	ID string
	// ExpectedUpdatedAt is used only on update: when set, the write is refused
	// with a conflict unless the note still has this UpdatedAt.
	ExpectedUpdatedAt *time.Time
	// FolderID is used only on creation; moving uses a separate atomic operation.
	FolderID *string
	Title    string
	Content  string
	Tags     []string
	Favorite bool
}

type SearchQuery struct {
	Query string
	Tags  []string
}

type AIAction string

const (
	AIActionSummarize      AIAction = "summarize"
	AIActionExtractTasks   AIAction = "extract_tasks"
	AIActionSuggestTitle   AIAction = "suggest_title"
	AIActionSuggestTags    AIAction = "suggest_tags"
	AIActionCleanUp        AIAction = "clean_up"
	AIActionImproveClarity AIAction = "improve_clarity"
)

type AISuggestion struct {
	Action AIAction
	Text   string
}

type AskRequest struct {
	Question string
}

type AskAnswer struct {
	Answer    string
	SourceIDs []string
}

type AICompletionRequest struct {
	Prompt string
}

type AICompletion struct {
	Text string
}

type NoteImage struct {
	ID          string
	Name        string
	ContentType string
	Size        int64
	URL         string
}

type NoteImageRecord struct {
	ID          string
	NoteID      string
	OwnerID     string
	StorageKey  string
	Name        string
	ContentType string
	Size        int64
}

type ImageUpload struct {
	Name        string
	ContentType string
	Data        []byte
}

func (n Note) Matches(q SearchQuery) bool {
	query := strings.ToLower(strings.TrimSpace(q.Query))
	if query != "" {
		haystack := strings.ToLower(n.Title + "\n" + n.Content + "\n" + strings.Join(n.Tags, " "))
		if len(n.Tags) > 0 {
			haystack += " #" + strings.ToLower(strings.Join(n.Tags, " #"))
		}
		if !strings.Contains(haystack, query) {
			return false
		}
	}

	for _, tag := range NormalizeTags(q.Tags) {
		if !hasTag(n.Tags, tag) {
			return false
		}
	}

	return true
}

func (d NoteDraft) Normalize() NoteDraft {
	d.Title = strings.TrimSpace(d.Title)
	d.Content = strings.TrimSpace(d.Content)
	d.Tags = NormalizeTags(d.Tags)
	return d
}

var clientNoteID = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

func (d NoteDraft) Validate() error {
	if d.ID != "" && !clientNoteID.MatchString(d.ID) {
		return NewInvalidError("The note id is invalid.")
	}
	return nil
}

func NormalizeTags(tags []string) []string {
	seen := make(map[string]bool, len(tags))
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		tag = strings.Trim(strings.ToLower(strings.TrimSpace(tag)), "#")
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
	}
	return out
}

func hasTag(tags []string, target string) bool {
	for _, tag := range NormalizeTags(tags) {
		if tag == target {
			return true
		}
	}
	return false
}
