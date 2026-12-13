package memory

import (
	"context"
	"sort"
	"sync"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

// UserRepository keeps local accounts in memory: for tests and throwaway runs.
type UserRepository struct {
	mu    sync.Mutex
	users map[string]domain.UserRecord
}

func NewUserRepository() *UserRepository {
	return &UserRepository{users: make(map[string]domain.UserRecord)}
}

func (r *UserRepository) Create(_ context.Context, record domain.UserRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, existing := range r.users {
		if existing.Email == record.Email {
			return domain.NewInvalidError("An account with this email already exists.")
		}
	}
	r.users[record.ID] = record
	return nil
}

func (r *UserRepository) CreateFirst(ctx context.Context, record domain.UserRecord) (bool, error) {
	r.mu.Lock()
	empty := len(r.users) == 0
	r.mu.Unlock()
	if !empty {
		return false, nil
	}
	return true, r.Create(ctx, record)
}

func (r *UserRepository) GetByID(_ context.Context, id string) (domain.UserRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	record, ok := r.users[id]
	if !ok {
		return domain.UserRecord{}, domain.NewNotFoundError("User was not found.")
	}
	return record, nil
}

func (r *UserRepository) GetByEmail(_ context.Context, email string) (domain.UserRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, record := range r.users {
		if record.Email == email {
			return record, nil
		}
	}
	return domain.UserRecord{}, domain.NewNotFoundError("User was not found.")
}

func (r *UserRepository) List(_ context.Context) ([]domain.UserRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	records := make([]domain.UserRecord, 0, len(r.users))
	for _, record := range r.users {
		records = append(records, record)
	}
	sort.Slice(records, func(i, j int) bool { return records[i].Email < records[j].Email })
	return records, nil
}

func (r *UserRepository) Count(_ context.Context) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.users), nil
}

func (r *UserRepository) change(id string, apply func(*domain.UserRecord)) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	record, ok := r.users[id]
	if !ok {
		return domain.NewNotFoundError("User was not found.")
	}
	apply(&record)
	r.users[id] = record
	return nil
}

func (r *UserRepository) SetRoles(_ context.Context, id string, roles []string) error {
	return r.change(id, func(record *domain.UserRecord) { record.Roles = roles })
}

func (r *UserRepository) SetDisabled(_ context.Context, id string, disabled bool) error {
	return r.change(id, func(record *domain.UserRecord) { record.Disabled = disabled })
}

func (r *UserRepository) SetMustChangePassword(_ context.Context, id string, must bool) error {
	return r.change(id, func(record *domain.UserRecord) { record.MustChangePassword = must })
}

func (r *UserRepository) SetClaimAdmin(_ context.Context, id string, admin bool) error {
	return r.change(id, func(record *domain.UserRecord) { record.ClaimAdmin = admin })
}

func (r *UserRepository) SetPasswordHash(_ context.Context, id, hash string) error {
	return r.change(id, func(record *domain.UserRecord) { record.PasswordHash = hash })
}

// Delete removes an account; the in-memory store has no other data to clean.
func (r *UserRepository) Delete(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.users, id)
}
