package main

import "context"

// accountRecoverer makes an account an enabled administrator with a new password and returns its id.
type accountRecoverer interface {
	Recover(ctx context.Context, email, password string) (string, error)
}

// sessionEnder signs an account out of every device.
type sessionEnder interface {
	DeleteByUser(ctx context.Context, userID string) error
}

// recoverAccess restores an account and ends the sessions it had: whoever held
// one before the recovery must sign in again with the new password.
func recoverAccess(ctx context.Context, accounts accountRecoverer, sessions sessionEnder, email, password string) error {
	id, err := accounts.Recover(ctx, email, password)
	if err != nil {
		return err
	}
	return sessions.DeleteByUser(ctx, id)
}
