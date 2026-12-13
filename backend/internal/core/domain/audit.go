package domain

import "time"

// AuditEvent is one administration action: who did what to whom, and when.
type AuditEvent struct {
	ID         int64     `json:"id"`
	At         time.Time `json:"at"`
	ActorID    string    `json:"actorId"`
	ActorEmail string    `json:"actorEmail"`
	// Action is a stable code such as "user.disable" or "provider.delete".
	Action   string `json:"action"`
	TargetID string `json:"targetId"`
	// Target names what the action was about, as it was when it happened.
	Target string `json:"target"`
	Detail string `json:"detail"`
}
