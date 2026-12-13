package main

import (
	"context"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

// accountRecoverer makes an account an enabled administrator with a new password and returns its id.
type accountRecoverer interface {
	Recover(ctx context.Context, email, password string) (string, error)
}

// sessionEnder signs an account out of every device.
type sessionEnder interface {
	DeleteByUser(ctx context.Context, userID string) error
}

// auditRecorder writes the administration log; nil means no log.
type auditRecorder interface {
	Record(ctx context.Context, actor domain.User, action, targetID, target, detail string)
}

// recoverAccess restores an account and ends the sessions it had: whoever held
// one before the recovery must sign in again with the new password. The action
// is logged as done from the command line.
func recoverAccess(ctx context.Context, accounts accountRecoverer, sessions sessionEnder, audit auditRecorder, email, password string) error {
	id, err := accounts.Recover(ctx, email, password)
	if err != nil {
		return err
	}
	if err := sessions.DeleteByUser(ctx, id); err != nil {
		return err
	}
	if audit != nil {
		audit.Record(ctx, domain.User{Email: "command line"}, "recover", id, email, "")
	}
	return nil
}
