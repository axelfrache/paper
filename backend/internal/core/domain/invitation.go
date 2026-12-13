package domain

import "time"

// Invitation lets one person create their own account, with a password they choose.
type Invitation struct {
	ID string
	// TokenHash is the SHA-256 of the secret in the link: the secret itself is never stored.
	TokenHash string
	// Email, when set, is the only address the invitation creates an account for.
	Email     string
	Admin     bool
	CreatedBy string
	CreatedAt time.Time
	ExpiresAt time.Time
}

// InvitationInput is what an administrator chooses when inviting someone.
type InvitationInput struct {
	Email string `json:"email"`
	Admin bool   `json:"admin"`
}

// InvitationView is a pending invitation as the administration console lists it.
type InvitationView struct {
	ID        string    `json:"id"`
	Email     string    `json:"email"`
	Admin     bool      `json:"admin"`
	CreatedBy string    `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// InvitationLink is returned once, when the invitation is created: the token is not recoverable later.
type InvitationLink struct {
	Invitation InvitationView `json:"invitation"`
	Token      string         `json:"token"`
}

// InvitationInfo is what the person opening the link may know before accepting.
type InvitationInfo struct {
	Email     string    `json:"email"`
	ExpiresAt time.Time `json:"expiresAt"`
}
