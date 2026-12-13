package service

import (
	"context"
	"strconv"

	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

const registrationSetting = "auth.registration"

// AdminConfig carries the environment values that win over what the screens store.
type AdminConfig struct {
	// RegistrationDefault applies until an administrator chooses.
	RegistrationDefault bool
	// RegistrationLocked means AUTH_REGISTRATION_ENABLED was set: the screen cannot change it.
	RegistrationLocked bool
}

// Admin lets administrators manage the accounts and settings of a local instance.
type Admin struct {
	users       port.UserRepository
	credentials port.CredentialProvider
	sessions    port.SessionRepository
	profiles    port.UserProfileRepository
	settings    port.SettingsRepository
	config      AdminConfig
	directory   port.IdentityDirectory
	audit       *Audit
}

// SetAudit makes administration actions appear in the audit log.
func (s *Admin) SetAudit(audit *Audit) {
	s.audit = audit
}

// AuditLog lists the latest administration actions for an administrator.
func (s *Admin) AuditLog(ctx context.Context, limit int) ([]domain.AuditEvent, error) {
	if _, err := requireAdmin(ctx); err != nil {
		return nil, err
	}
	return s.audit.List(ctx, limit)
}

// SetDirectory lets the user list show how each account signs in.
func (s *Admin) SetDirectory(directory port.IdentityDirectory) {
	s.directory = directory
}

func NewAdmin(users port.UserRepository, credentials port.CredentialProvider, sessions port.SessionRepository, profiles port.UserProfileRepository, settings port.SettingsRepository, config AdminConfig) *Admin {
	return &Admin{users: users, credentials: credentials, sessions: sessions, profiles: profiles, settings: settings, config: config}
}

func requireAdmin(ctx context.Context) (domain.User, error) {
	user, err := domain.RequireUser(ctx)
	if err != nil {
		return domain.User{}, err
	}
	if !user.IsAdmin() {
		return domain.User{}, domain.NewForbiddenError("Administrator access is required.")
	}
	return user, nil
}

func isAdminRecord(record domain.UserRecord) bool {
	return record.IsAdmin()
}

func (s *Admin) ListUsers(ctx context.Context) ([]domain.ManagedUser, error) {
	if _, err := requireAdmin(ctx); err != nil {
		return nil, err
	}
	records, err := s.users.List(ctx)
	if err != nil {
		return nil, err
	}
	var linked map[string][]string
	if s.directory != nil {
		if linked, err = s.directory.LinkedProviders(ctx); err != nil {
			return nil, err
		}
	}
	users := make([]domain.ManagedUser, 0, len(records))
	for _, record := range records {
		providers := linked[record.ID]
		if providers == nil {
			providers = []string{}
		}
		users = append(users, domain.ManagedUser{
			ID: record.ID, Email: record.Email, Name: record.Name,
			IsAdmin: isAdminRecord(record), AdminFromProvider: record.ClaimAdmin, Disabled: record.Disabled, CreatedAt: record.CreatedAt,
			HasPassword: record.PasswordHash != "", MustChangePassword: record.MustChangePassword, Providers: providers,
		})
	}
	return users, nil
}

// CreateUser adds an account whatever the sign-up setting says: it is how an
// administrator brings people in when self-registration is closed.
func (s *Admin) CreateUser(ctx context.Context, input domain.NewUserInput) (domain.ManagedUser, error) {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return domain.ManagedUser{}, err
	}
	user, err := s.credentials.Register(ctx, input.Email, input.Name, input.Password)
	if err != nil {
		return domain.ManagedUser{}, err
	}
	if input.Admin {
		if err := s.users.SetRoles(ctx, user.ID, []string{domain.AdminRole}); err != nil {
			return domain.ManagedUser{}, err
		}
	}
	if input.MustChangePassword {
		if err := s.users.SetMustChangePassword(ctx, user.ID, true); err != nil {
			return domain.ManagedUser{}, err
		}
	}
	record, err := s.users.GetByID(ctx, user.ID)
	if err != nil {
		return domain.ManagedUser{}, err
	}
	detail := "member"
	if input.Admin {
		detail = "administrator"
	}
	s.audit.Record(ctx, actor, "user.create", record.ID, record.Email, detail)
	return domain.ManagedUser{
		ID: record.ID, Email: record.Email, Name: record.Name,
		IsAdmin: isAdminRecord(record), MustChangePassword: record.MustChangePassword, CreatedAt: record.CreatedAt,
		HasPassword: record.PasswordHash != "", Providers: []string{},
	}, nil
}

// otherActiveAdmin reports whether an enabled administrator besides id remains.
func (s *Admin) otherActiveAdmin(ctx context.Context, id string) (bool, error) {
	records, err := s.users.List(ctx)
	if err != nil {
		return false, err
	}
	for _, record := range records {
		if record.ID != id && !record.Disabled && isAdminRecord(record) {
			return true, nil
		}
	}
	return false, nil
}

func (s *Admin) SetAdmin(ctx context.Context, id string, admin bool) error {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return err
	}
	record, err := s.users.GetByID(ctx, id)
	if err != nil {
		return err
	}
	if admin == isAdminRecord(record) {
		return nil
	}
	if !admin && record.ClaimAdmin {
		return domain.NewInvalidError("This administrator comes from the sign-in provider. Change their role there.")
	}
	roles := make([]string, 0, len(record.Roles)+1)
	for _, role := range record.Roles {
		if role != domain.AdminRole {
			roles = append(roles, role)
		}
	}
	if admin {
		roles = append(roles, domain.AdminRole)
	} else if ok, err := s.otherActiveAdmin(ctx, id); err != nil {
		return err
	} else if !ok {
		return domain.NewInvalidError("Paper needs at least one active administrator.")
	}
	if err := s.users.SetRoles(ctx, id, roles); err != nil {
		return err
	}
	action := "user.admin.revoke"
	if admin {
		action = "user.admin.grant"
	}
	s.audit.Record(ctx, actor, action, record.ID, record.Email, "")
	return nil
}

func (s *Admin) SetDisabled(ctx context.Context, id string, disabled bool) error {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return err
	}
	record, err := s.users.GetByID(ctx, id)
	if err != nil {
		return err
	}
	if disabled {
		if id == actor.ID {
			return domain.NewInvalidError("You cannot disable your own account.")
		}
		if isAdminRecord(record) {
			if ok, err := s.otherActiveAdmin(ctx, id); err != nil {
				return err
			} else if !ok {
				return domain.NewInvalidError("Paper needs at least one active administrator.")
			}
		}
	}
	if err := s.users.SetDisabled(ctx, id, disabled); err != nil {
		return err
	}
	action := "user.enable"
	if disabled {
		action = "user.disable"
	}
	s.audit.Record(ctx, actor, action, record.ID, record.Email, "")
	if disabled {
		return s.sessions.DeleteByUser(ctx, id)
	}
	return nil
}

func (s *Admin) ResetPassword(ctx context.Context, id, password string, mustChange bool) error {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return err
	}
	if err := s.credentials.SetPassword(ctx, id, password); err != nil {
		return err
	}
	if err := s.users.SetMustChangePassword(ctx, id, mustChange); err != nil {
		return err
	}
	target := id
	if record, err := s.users.GetByID(ctx, id); err == nil {
		target = record.Email
	}
	detail := ""
	if mustChange {
		detail = "temporary"
	}
	s.audit.Record(ctx, actor, "user.password.reset", id, target, detail)
	// Whoever knew the old password is signed out everywhere.
	return s.sessions.DeleteByUser(ctx, id)
}

func (s *Admin) DeleteUser(ctx context.Context, id string) error {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return err
	}
	if id == actor.ID {
		return domain.NewInvalidError("Delete your own account from the account menu.")
	}
	record, err := s.users.GetByID(ctx, id)
	if err != nil {
		return err
	}
	if isAdminRecord(record) {
		if ok, err := s.otherActiveAdmin(ctx, id); err != nil {
			return err
		} else if !ok {
			return domain.NewInvalidError("Paper needs at least one active administrator.")
		}
	}
	if _, err := s.profiles.DeleteAccount(ctx, id, ""); err != nil {
		return err
	}
	s.audit.Record(ctx, actor, "user.delete", record.ID, record.Email, "")
	return nil
}

func (s *Admin) registrationEnabled(ctx context.Context) (bool, error) {
	if s.config.RegistrationLocked {
		return s.config.RegistrationDefault, nil
	}
	value, found, err := s.settings.Get(ctx, registrationSetting)
	if err != nil || !found {
		return s.config.RegistrationDefault, err
	}
	enabled, err := strconv.ParseBool(value)
	if err != nil {
		return s.config.RegistrationDefault, nil
	}
	return enabled, nil
}

// RegistrationEnabled is the policy the sign-in service consults on every request.
func (s *Admin) RegistrationEnabled(ctx context.Context) bool {
	enabled, err := s.registrationEnabled(ctx)
	if err != nil {
		// Fail closed: a settings outage must not open sign-ups.
		return false
	}
	return enabled
}

func (s *Admin) Settings(ctx context.Context) (domain.AdminSettings, error) {
	if _, err := requireAdmin(ctx); err != nil {
		return domain.AdminSettings{}, err
	}
	enabled, err := s.registrationEnabled(ctx)
	if err != nil {
		return domain.AdminSettings{}, err
	}
	return domain.AdminSettings{RegistrationEnabled: enabled, RegistrationLocked: s.config.RegistrationLocked}, nil
}

func (s *Admin) SetRegistration(ctx context.Context, enabled bool) (domain.AdminSettings, error) {
	actor, err := requireAdmin(ctx)
	if err != nil {
		return domain.AdminSettings{}, err
	}
	if s.config.RegistrationLocked {
		return domain.AdminSettings{}, domain.NewInvalidError("Registration is set by AUTH_REGISTRATION_ENABLED and cannot be changed here.")
	}
	if err := s.settings.Set(ctx, registrationSetting, strconv.FormatBool(enabled)); err != nil {
		return domain.AdminSettings{}, err
	}
	detail := "closed"
	if enabled {
		detail = "open"
	}
	s.audit.Record(ctx, actor, "settings.registration", registrationSetting, "Sign-up", detail)
	return s.Settings(ctx)
}
