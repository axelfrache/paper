package service

import (
	"context"
	"crypto/subtle"
	"strings"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

// Setup creates the first administrator of a fresh local instance. The token,
// printed in the server log, proves the person has access to the machine and
// not only to the page: otherwise anyone reaching a new instance first could
// claim it.
type Setup struct {
	users       port.UserRepository
	credentials port.CredentialProvider
	token       string
	audit       *Audit
}

// SetAudit makes the creation of the first administrator appear in the audit log.
func (s *Setup) SetAudit(audit *Audit) {
	s.audit = audit
}

func NewSetup(users port.UserRepository, credentials port.CredentialProvider, token string) *Setup {
	return &Setup{users: users, credentials: credentials, token: token}
}

func (s *Setup) Required(ctx context.Context) (bool, error) {
	count, err := s.users.Count(ctx)
	return count == 0, err
}

func (s *Setup) Complete(ctx context.Context, token, email, name, password string) (domain.User, error) {
	required, err := s.Required(ctx)
	if err != nil {
		return domain.User{}, err
	}
	if !required {
		return domain.User{}, domain.NewForbiddenError("Setup is already complete.")
	}
	if s.token == "" || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(token)), []byte(s.token)) != 1 {
		return domain.User{}, domain.NewForbiddenError("The setup token is incorrect. Find it in the Paper server log.")
	}
	user, err := s.credentials.CreateFirstAdmin(ctx, email, name, password)
	if err != nil {
		return domain.User{}, err
	}
	s.audit.Record(ctx, user, "setup.first-admin", user.ID, user.Email, "")
	return user, nil
}
