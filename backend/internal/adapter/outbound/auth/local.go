package auth

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"golang.org/x/crypto/bcrypt"
)

const minPasswordLength = 8

type Local struct {
	users port.UserRepository
	now   func() time.Time
}

func NewLocal(users port.UserRepository) *Local {
	return &Local{users: users, now: time.Now}
}

func (l *Local) Register(ctx context.Context, email, name, password string) (domain.User, error) {
	normalizedEmail, err := normalizeEmail(email)
	if err != nil {
		return domain.User{}, err
	}
	if len(password) < minPasswordLength {
		return domain.User{}, domain.NewInvalidError("The password must be at least %d characters.", minPasswordLength)
	}
	if _, err := l.users.GetByEmail(ctx, normalizedEmail); err == nil {
		return domain.User{}, domain.NewInvalidError("An account with this email already exists.")
	} else if !isNotFound(err) {
		return domain.User{}, err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return domain.User{}, err
	}
	now := l.now().UTC()
	record := domain.UserRecord{
		ID:           newUserID(),
		Email:        normalizedEmail,
		Name:         resolveName(name, normalizedEmail),
		Roles:        []string{},
		PasswordHash: string(hash),
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if err := l.users.Create(ctx, record); err != nil {
		return domain.User{}, err
	}
	return userFromRecord(record), nil
}

func (l *Local) Authenticate(ctx context.Context, email, password string) (domain.User, error) {
	normalizedEmail, err := normalizeEmail(email)
	if err != nil {
		return domain.User{}, domain.NewUnauthorizedError("The email or password is incorrect.")
	}
	record, err := l.users.GetByEmail(ctx, normalizedEmail)
	if err != nil {
		if isNotFound(err) {
			return domain.User{}, domain.NewUnauthorizedError("The email or password is incorrect.")
		}
		return domain.User{}, err
	}
	if bcrypt.CompareHashAndPassword([]byte(record.PasswordHash), []byte(password)) != nil {
		return domain.User{}, domain.NewUnauthorizedError("The email or password is incorrect.")
	}
	if record.Disabled {
		return domain.User{}, domain.NewForbiddenError("This account is disabled. Ask an administrator to enable it.")
	}
	return userFromRecord(record), nil
}

// Lookup reads the account again so role changes and bans reach sessions that are already open.
func (l *Local) Lookup(ctx context.Context, id string) (domain.User, error) {
	record, err := l.users.GetByID(ctx, id)
	if err != nil {
		if isNotFound(err) {
			return domain.User{}, domain.NewUnauthorizedError("This account no longer exists.")
		}
		return domain.User{}, err
	}
	if record.Disabled {
		return domain.User{}, domain.NewUnauthorizedError("This account is disabled.")
	}
	return userFromRecord(record), nil
}

func (l *Local) SetPassword(ctx context.Context, id, password string) error {
	if len(password) < minPasswordLength {
		return domain.NewInvalidError("The password must be at least %d characters.", minPasswordLength)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	return l.users.SetPasswordHash(ctx, id, string(hash))
}

func (l *Local) ChangePassword(ctx context.Context, id, current, next string) error {
	record, err := l.users.GetByID(ctx, id)
	if err != nil {
		return err
	}
	if record.PasswordHash == "" {
		return domain.NewInvalidError("This account signs in through a provider and has no password to change.")
	}
	if bcrypt.CompareHashAndPassword([]byte(record.PasswordHash), []byte(current)) != nil {
		return domain.NewInvalidError("The current password is incorrect.")
	}
	if current == next {
		return domain.NewInvalidError("The new password must be different from the current one.")
	}
	if err := l.SetPassword(ctx, id, next); err != nil {
		return err
	}
	// The person chose this password themselves: nothing left to require.
	return l.users.SetMustChangePassword(ctx, id, false)
}

func (l *Local) CreateFirstAdmin(ctx context.Context, email, name, password string) (domain.User, error) {
	normalizedEmail, err := normalizeEmail(email)
	if err != nil {
		return domain.User{}, err
	}
	if len(password) < minPasswordLength {
		return domain.User{}, domain.NewInvalidError("The password must be at least %d characters.", minPasswordLength)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return domain.User{}, err
	}
	now := l.now().UTC()
	record := domain.UserRecord{
		ID:           newUserID(),
		Email:        normalizedEmail,
		Name:         resolveName(name, normalizedEmail),
		Roles:        []string{adminRole},
		PasswordHash: string(hash),
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	created, err := l.users.CreateFirst(ctx, record)
	if err != nil {
		return domain.User{}, err
	}
	if !created {
		return domain.User{}, domain.NewForbiddenError("Setup is already complete.")
	}
	return userFromRecord(record), nil
}

// Recover makes an account an enabled administrator again with a new password
// and returns its id. It is the way back in when every administrator is locked
// out; the caller ends the account's open sessions.
func (l *Local) Recover(ctx context.Context, email, password string) (string, error) {
	normalizedEmail, err := normalizeEmail(email)
	if err != nil {
		return "", err
	}
	record, err := l.users.GetByEmail(ctx, normalizedEmail)
	if err != nil {
		return "", err
	}
	if err := l.SetPassword(ctx, record.ID, password); err != nil {
		return "", err
	}
	if err := l.users.SetDisabled(ctx, record.ID, false); err != nil {
		return "", err
	}
	if hasRole(record.Roles, adminRole) {
		return record.ID, nil
	}
	return record.ID, l.users.SetRoles(ctx, record.ID, append(append([]string{}, record.Roles...), adminRole))
}

func (l *Local) EnsureAdmin(ctx context.Context, email, name, password string) (domain.User, error) {
	normalizedEmail, err := normalizeEmail(email)
	if err != nil {
		return domain.User{}, err
	}
	record, err := l.users.GetByEmail(ctx, normalizedEmail)
	if err != nil {
		if !isNotFound(err) {
			return domain.User{}, err
		}
		user, err := l.Register(ctx, normalizedEmail, name, password)
		if err != nil {
			return domain.User{}, err
		}
		if err := l.users.SetRoles(ctx, user.ID, []string{adminRole}); err != nil {
			return domain.User{}, err
		}
		user.Roles = []string{adminRole}
		return user, nil
	}
	if !hasRole(record.Roles, adminRole) {
		roles := append(append([]string{}, record.Roles...), adminRole)
		if err := l.users.SetRoles(ctx, record.ID, roles); err != nil {
			return domain.User{}, err
		}
		record.Roles = roles
	}
	return userFromRecord(record), nil
}

const adminRole = domain.AdminRole

func userFromRecord(record domain.UserRecord) domain.User {
	return domain.User{ID: record.ID, Email: record.Email, Name: record.Name, Roles: record.EffectiveRoles(), HasPassword: record.PasswordHash != "", MustChangePassword: record.MustChangePassword}
}

func normalizeEmail(email string) (string, error) {
	normalized := strings.ToLower(strings.TrimSpace(email))
	if normalized == "" || !strings.Contains(normalized, "@") {
		return "", domain.NewInvalidError("A valid email is required.")
	}
	return normalized, nil
}

func resolveName(name, email string) string {
	if trimmed := strings.TrimSpace(name); trimmed != "" {
		return trimmed
	}
	if at := strings.IndexByte(email, '@'); at > 0 {
		return email[:at]
	}
	return email
}

func hasRole(roles []string, role string) bool {
	for _, current := range roles {
		if current == role {
			return true
		}
	}
	return false
}

func isNotFound(err error) bool {
	var appErr *domain.AppError
	return errors.As(err, &appErr) && appErr.Kind == domain.KindNotFound
}

func newUserID() string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		return hex.EncodeToString([]byte(time.Now().UTC().Format(time.RFC3339Nano)))
	}
	return hex.EncodeToString(value)
}
