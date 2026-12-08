package domain

import "time"

// NoteMessage is a post in the discussion thread of a shared note.
type NoteMessage struct {
	ID         int64
	NoteID     string
	AuthorID   string
	AuthorName string
	Body       string
	CreatedAt  time.Time
}
