package domain

import (
	"context"
	"time"
)

type User struct {
	SessionID string
	ID        string
	Email     string
	Name      string
	Roles     []string
	// HasPassword is false for an account that only signs in through a provider.
	HasPassword bool
	// MustChangePassword: until the person chooses a new password, only that is allowed.
	MustChangePassword bool
}

// AdminRole is the role that grants access to instance administration.
const AdminRole = "paper-admin"

func (u User) IsAdmin() bool {
	for _, role := range u.Roles {
		if role == AdminRole {
			return true
		}
	}
	return false
}

type IdentityTokens struct {
	// ProviderID names the provider added from the administration console, when the session came from one.
	ProviderID   string
	AccessToken  string
	RefreshToken string
	IDToken      string
	Expiry       time.Time
}

type UserRecord struct {
	ID           string
	Email        string
	Name         string
	Roles        []string
	PasswordHash string
	Disabled     bool
	// ClaimAdmin is set at sign-in when the identity provider grants the admin role.
	ClaimAdmin bool
	// MustChangePassword makes the person choose a new password before anything else.
	MustChangePassword bool
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

// EffectiveRoles adds the admin role granted by the identity provider to the ones stored.
func (r UserRecord) EffectiveRoles() []string {
	roles := append([]string{}, r.Roles...)
	if r.ClaimAdmin && !(User{Roles: roles}).IsAdmin() {
		roles = append(roles, AdminRole)
	}
	return roles
}

// IsAdmin reports whether the account is an administrator, however it was granted.
func (r UserRecord) IsAdmin() bool {
	return User{Roles: r.EffectiveRoles()}.IsAdmin()
}

// ManagedUser is a local account as an administrator sees it.
type ManagedUser struct {
	ID      string `json:"id"`
	Email   string `json:"email"`
	Name    string `json:"name"`
	IsAdmin bool   `json:"isAdmin"`
	// AdminFromProvider means the identity provider grants the role: it cannot be removed here.
	AdminFromProvider bool `json:"adminFromProvider"`
	// HasPassword is false for an account that only signs in through a provider.
	HasPassword bool `json:"hasPassword"`
	// MustChangePassword means the account still has the password an administrator chose.
	MustChangePassword bool `json:"mustChangePassword"`
	// Providers are the names of the providers this account is linked to.
	Providers []string  `json:"providers"`
	Disabled  bool      `json:"disabled"`
	CreatedAt time.Time `json:"createdAt"`
}

// NewUserInput is an account an administrator creates by hand.
type NewUserInput struct {
	Email    string `json:"email"`
	Name     string `json:"name"`
	Password string `json:"password"`
	Admin    bool   `json:"admin"`
	// MustChangePassword asks the person to choose their own password at first sign-in.
	MustChangePassword bool `json:"mustChangePassword"`
}

// AdminSettings are the instance settings an administrator can change.
type AdminSettings struct {
	RegistrationEnabled bool `json:"registrationEnabled"`
	// RegistrationLocked is true when the environment fixes the value.
	RegistrationLocked bool `json:"registrationLocked"`
}

type UserProfile struct {
	UserID            string
	DisplayName       string
	AvatarKey         string
	AvatarContentType string
	UpdatedAt         time.Time
}

type Session struct {
	ID            string
	User          User
	TokenEnvelope string
	ExpiresAt     time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

type LoginStart struct {
	URL        string
	StateToken string
	ExpiresAt  time.Time
}

type LoginResult struct {
	SessionToken string
	ReturnTo     string
	User         User
}

type AuthConfig struct {
	Provider            string
	RegistrationEnabled bool
	// SetupRequired is true while a local instance has no account yet.
	SetupRequired bool
	// Providers are the enabled external sign-in options.
	Providers []LoginProvider
}

type userContextKey struct{}

func ContextWithUser(ctx context.Context, user User) context.Context {
	return context.WithValue(ctx, userContextKey{}, user)
}

func UserFromContext(ctx context.Context) (User, bool) {
	user, ok := ctx.Value(userContextKey{}).(User)
	return user, ok && user.ID != ""
}

func RequireUser(ctx context.Context) (User, error) {
	user, ok := UserFromContext(ctx)
	if !ok {
		return User{}, NewUnauthorizedError("Authentication is required.")
	}
	return user, nil
}
