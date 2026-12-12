package memory

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type NoteRepository struct {
	mu        sync.RWMutex
	nextID    int
	notes     map[string]domain.Note
	deletedAt map[string]time.Time
	images    map[string]domain.NoteImageRecord
	folders   map[string]domain.Folder
	shares    map[string]map[string]domain.NoteShare
	users     map[string]domain.NoteShare
}

const restoreWindow = 30 * 24 * time.Hour

func NewNoteRepository() *NoteRepository {
	return &NoteRepository{
		nextID:    1,
		folders:   make(map[string]domain.Folder),
		notes:     make(map[string]domain.Note),
		deletedAt: make(map[string]time.Time),
		images:    make(map[string]domain.NoteImageRecord),
		shares:    make(map[string]map[string]domain.NoteShare),
		users:     make(map[string]domain.NoteShare),
	}
}

func (r *NoteRepository) Create(_ context.Context, ownerID string, draft domain.NoteDraft) (domain.Note, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if err := r.checkFolder(ownerID, draft.FolderID); err != nil {
		return domain.Note{}, err
	}
	now := time.Now().UTC()
	id := draft.ID
	if id != "" {
		if existing, ok := r.notes[id]; ok {
			if existing.OwnerID == ownerID && !r.isDeleted(id) {
				return r.view(existing, ownerID), nil
			}
			return domain.Note{}, domain.NewConflictError("A note with this id already exists.")
		}
	} else {
		id = fmt.Sprintf("note_%d", r.nextID)
		r.nextID++
	}

	note := domain.Note{
		ID:        id,
		FolderID:  draft.FolderID,
		OwnerID:   ownerID,
		Title:     draft.Title,
		Content:   draft.Content,
		Tags:      cloneTags(draft.Tags),
		Favorite:  draft.Favorite,
		CreatedAt: now,
		UpdatedAt: now,
	}
	r.notes[id] = note
	return r.view(note, ownerID), nil
}

func (r *NoteRepository) Update(_ context.Context, ownerID, id string, draft domain.NoteDraft) (domain.Note, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	note, ok := r.notes[id]
	if !ok || r.isDeleted(id) || !r.view(note, ownerID).Role.CanEdit() {
		return domain.Note{}, domain.NewNotFoundError("Note %q was not found.", id)
	}

	if draft.ExpectedUpdatedAt != nil && !note.UpdatedAt.Equal(*draft.ExpectedUpdatedAt) {
		return domain.Note{}, domain.NewConflictError("This note was changed elsewhere.")
	}
	note.Title = draft.Title
	note.Content = draft.Content
	note.Tags = cloneTags(draft.Tags)
	if note.OwnerID == ownerID {
		note.Favorite = draft.Favorite
	}
	note.UpdatedAt = time.Now().UTC()
	r.notes[id] = note
	return r.view(note, ownerID), nil
}

func (r *NoteRepository) GetByID(_ context.Context, ownerID, id string) (domain.Note, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	note, ok := r.notes[id]
	if !ok || r.isDeleted(id) || r.view(note, ownerID).Role == "" {
		return domain.Note{}, domain.NewNotFoundError("Note %q was not found.", id)
	}
	return r.view(note, ownerID), nil
}

// view returns the note as userID sees it; Role is empty without access.
func (r *NoteRepository) view(note domain.Note, userID string) domain.Note {
	note = cloneNote(note)
	note.Shared = len(r.shares[note.ID]) > 0
	if note.Shared {
		owner := domain.NoteShare{UserID: note.OwnerID, Role: domain.NoteRoleOwner}
		for _, user := range r.users {
			if user.UserID == note.OwnerID {
				owner.Name, owner.Email = user.Name, user.Email
			}
		}
		note.Participants = []domain.NoteShare{owner}
		for _, share := range r.shares[note.ID] {
			note.Participants = append(note.Participants, share)
		}
		sort.Slice(note.Participants[1:], func(i, j int) bool { return note.Participants[i+1].UserID < note.Participants[j+1].UserID })
	} else {
		note.Participants = nil
	}
	if note.OwnerID == userID {
		note.Role = domain.NoteRoleOwner
		return note
	}
	if share := r.shares[note.ID][userID]; !share.Pending {
		note.Role = share.Role
	}
	note.FolderID = nil
	note.Favorite = false
	return note
}

func (r *NoteRepository) List(_ context.Context, ownerID string) ([]domain.Note, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	notes := make([]domain.Note, 0, len(r.notes))
	for _, note := range r.notes {
		if view := r.view(note, ownerID); view.Role != "" && !r.isDeleted(note.ID) {
			notes = append(notes, view)
		}
	}
	sort.Slice(notes, func(i, j int) bool {
		return notes[i].UpdatedAt.After(notes[j].UpdatedAt)
	})
	return notes, nil
}

func (r *NoteRepository) Delete(_ context.Context, ownerID, id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	note, ok := r.notes[id]
	if !ok || note.OwnerID != ownerID || r.isDeleted(id) {
		return domain.NewNotFoundError("Note %q was not found.", id)
	}
	r.deletedAt[id] = time.Now().UTC()
	return nil
}

func (r *NoteRepository) Restore(_ context.Context, ownerID, id string) (domain.Note, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	note, ok := r.notes[id]
	deletedAt, wasDeleted := r.deletedAt[id]
	if !ok || note.OwnerID != ownerID || !wasDeleted || time.Since(deletedAt) > restoreWindow {
		return domain.Note{}, domain.NewNotFoundError("Note %q was not found.", id)
	}
	delete(r.deletedAt, id)
	return r.view(note, ownerID), nil
}

func (r *NoteRepository) isDeleted(id string) bool {
	_, ok := r.deletedAt[id]
	return ok
}

func (r *NoteRepository) PurgeExpired(_ context.Context, olderThan time.Duration) ([]domain.NoteImageRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	expired := make(map[string]bool)
	for id, deletedAt := range r.deletedAt {
		if time.Since(deletedAt) >= olderThan {
			expired[id] = true
		}
	}

	purgedImages := make([]domain.NoteImageRecord, 0)
	for imageID, image := range r.images {
		if expired[image.NoteID] {
			purgedImages = append(purgedImages, image)
			delete(r.images, imageID)
		}
	}
	for id := range expired {
		delete(r.shares, id)
		delete(r.notes, id)
		delete(r.deletedAt, id)
	}
	return purgedImages, nil
}

func (r *NoteRepository) SaveImage(_ context.Context, image domain.NoteImageRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.images[image.ID] = image
	return nil
}

func (r *NoteRepository) GetImage(_ context.Context, ownerID, imageID string) (domain.NoteImageRecord, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	image, ok := r.images[imageID]
	share, shared := r.shares[image.NoteID][ownerID]
	shared = shared && !share.Pending
	if !ok || (image.OwnerID != ownerID && (!shared || r.isDeleted(image.NoteID))) {
		return domain.NoteImageRecord{}, domain.NewNotFoundError("Image was not found.")
	}
	return image, nil
}

// AddUser registers a signed-in user so notes can be shared with them.
func (r *NoteRepository) AddUser(id, email, name string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.users[strings.ToLower(email)] = domain.NoteShare{UserID: id, Email: email, Name: name}
}

func (r *NoteRepository) FindUserByEmail(_ context.Context, email string) (domain.NoteShare, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	user, ok := r.users[strings.ToLower(email)]
	if !ok {
		return domain.NoteShare{}, domain.NewNotFoundError("No Paper user has signed in with this email yet.")
	}
	return user, nil
}

func (r *NoteRepository) FindUserByID(_ context.Context, userID string) (domain.NoteShare, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, user := range r.users {
		if user.UserID == userID {
			return user, nil
		}
	}
	return domain.NoteShare{}, domain.NewNotFoundError("This Paper user was not found.")
}

func (r *NoteRepository) SearchUsers(_ context.Context, userID, query string, limit int) ([]domain.NoteShare, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	query = strings.ToLower(query)
	out := []domain.NoteShare{}
	for _, user := range r.users {
		name := strings.ToLower(user.Name)
		if user.UserID != userID && (strings.HasPrefix(name, query) || strings.Contains(name, " "+query)) {
			out = append(out, domain.NoteShare{UserID: user.UserID, Name: user.Name})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out[:min(limit, len(out))], nil
}

func (r *NoteRepository) ListShares(_ context.Context, noteID string) ([]domain.NoteShare, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]domain.NoteShare, 0, len(r.shares[noteID]))
	for _, share := range r.shares[noteID] {
		out = append(out, share)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Email < out[j].Email })
	if note, ok := r.notes[noteID]; ok {
		owner := domain.NoteShare{UserID: note.OwnerID, Role: domain.NoteRoleOwner}
		for _, user := range r.users {
			if user.UserID == note.OwnerID {
				owner.Email, owner.Name = user.Email, user.Name
				break
			}
		}
		out = append([]domain.NoteShare{owner}, out...)
	}
	return out, nil
}

func (r *NoteRepository) SaveShare(_ context.Context, noteID string, share domain.NoteShare) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.shares[noteID] == nil {
		r.shares[noteID] = make(map[string]domain.NoteShare)
	}
	if old, ok := r.shares[noteID][share.UserID]; ok {
		share.Pending = old.Pending
	}
	r.shares[noteID][share.UserID] = share
	return nil
}

func (r *NoteRepository) ListInvites(_ context.Context, userID string) ([]domain.ShareInvite, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]domain.ShareInvite, 0)
	for noteID, shares := range r.shares {
		share, ok := shares[userID]
		if !ok || !share.Pending || r.isDeleted(noteID) {
			continue
		}
		note := r.notes[noteID]
		invite := domain.ShareInvite{NoteID: noteID, NoteTitle: note.Title, Role: share.Role}
		for _, user := range r.users {
			if user.UserID == note.OwnerID {
				invite.OwnerEmail, invite.OwnerName = user.Email, user.Name
			}
		}
		out = append(out, invite)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].NoteID < out[j].NoteID })
	return out, nil
}

func (r *NoteRepository) AcceptShare(_ context.Context, noteID, userID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	share, ok := r.shares[noteID][userID]
	if !ok {
		return domain.NewNotFoundError("This invitation no longer exists.")
	}
	share.Pending = false
	r.shares[noteID][userID] = share
	return nil
}

func (r *NoteRepository) DeleteShare(_ context.Context, noteID, userID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.shares[noteID][userID]; !ok {
		return domain.NewNotFoundError("This person does not have access to the note.")
	}
	delete(r.shares[noteID], userID)
	return nil
}

func (r *NoteRepository) DeleteImage(_ context.Context, ownerID, imageID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	image, ok := r.images[imageID]
	if !ok || image.OwnerID != ownerID {
		return domain.NewNotFoundError("Image was not found.")
	}
	delete(r.images, imageID)
	return nil
}

func cloneNote(note domain.Note) domain.Note {
	note.Tags = cloneTags(note.Tags)
	return note
}

func cloneTags(tags []string) []string {
	out := make([]string, len(tags))
	copy(out, tags)
	return out
}
