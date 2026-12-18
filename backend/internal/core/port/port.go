package port

import (
	"context"
	"io"
	"time"

	"github.com/axelfrache/paper/backend/internal/core/domain"
)

type NoteService interface {
	Chat(context.Context, domain.ChatRequest) (domain.ChatAnswer, error)
	ChatTitle(context.Context, domain.ChatTitleRequest) (domain.ChatTitle, error)
	ListFolders(context.Context) ([]domain.Folder, error)
	SaveFolder(context.Context, string, domain.FolderDraft) (domain.Folder, error)
	DeleteFolder(context.Context, string) error
	MoveNotes(context.Context, []domain.NoteMove) error
	CreateNote(ctx context.Context, draft domain.NoteDraft) (domain.Note, error)
	UpdateNote(ctx context.Context, id string, draft domain.NoteDraft) (domain.Note, error)
	GetNote(ctx context.Context, id string) (domain.Note, error)
	ListNotes(ctx context.Context) ([]domain.Note, error)
	SearchNotes(ctx context.Context, query domain.SearchQuery) ([]domain.Note, error)
	DeleteNote(ctx context.Context, id string) error
	RestoreNote(ctx context.Context, id string) (domain.Note, error)
	AssistNote(ctx context.Context, id string, action domain.AIAction) (domain.AISuggestion, error)
	AskNotes(ctx context.Context, req domain.AskRequest) (domain.AskAnswer, error)
	GenerateAI(ctx context.Context, req domain.AICompletionRequest) (domain.AICompletion, error)
	// ListShares includes the owner first, followed by explicitly granted access.
	ListShares(ctx context.Context, noteID string) ([]domain.NoteShare, error)
	ShareNote(ctx context.Context, noteID, email string, role domain.NoteRole) (domain.NoteShare, error)
	ShareNoteWithUser(ctx context.Context, noteID, userID string, role domain.NoteRole) (domain.NoteShare, error)
	// SearchUsers suggests share recipients by display name, without their emails.
	SearchUsers(ctx context.Context, query string) ([]domain.NoteShare, error)
	UnshareNote(ctx context.Context, noteID, userID string) error
	ListShareInvites(ctx context.Context) ([]domain.ShareInvite, error)
	AnswerShareInvite(ctx context.Context, noteID string, accept bool) error
}

type NoteRepository interface {
	ListFolders(context.Context, string) ([]domain.Folder, error)
	SaveFolder(context.Context, string, string, domain.FolderDraft) (domain.Folder, error)
	DeleteFolder(context.Context, string, string) error
	MoveNotes(context.Context, string, []domain.NoteMove) error
	Create(ctx context.Context, ownerID string, draft domain.NoteDraft) (domain.Note, error)
	Update(ctx context.Context, ownerID, id string, draft domain.NoteDraft) (domain.Note, error)
	// Update, GetByID and List also cover notes shared with the user; Note.Role tells which access applies.
	GetByID(ctx context.Context, userID, id string) (domain.Note, error)
	List(ctx context.Context, userID string) ([]domain.Note, error)
	Delete(ctx context.Context, ownerID, id string) error
	Restore(ctx context.Context, ownerID, id string) (domain.Note, error)
	PurgeExpired(ctx context.Context, olderThan time.Duration) ([]domain.NoteImageRecord, error)
	// ListShares includes the owner first, followed by explicitly granted access.
	ListShares(ctx context.Context, noteID string) ([]domain.NoteShare, error)
	SaveShare(ctx context.Context, noteID string, share domain.NoteShare) error
	DeleteShare(ctx context.Context, noteID, userID string) error
	// ListInvites returns the shares userID has not accepted yet; pending shares grant no access.
	ListInvites(ctx context.Context, userID string) ([]domain.ShareInvite, error)
	AcceptShare(ctx context.Context, noteID, userID string) error
	// FindUserByEmail resolves a Paper user who has signed in at least once.
	FindUserByEmail(ctx context.Context, email string) (domain.NoteShare, error)
	FindUserByID(ctx context.Context, userID string) (domain.NoteShare, error)
	// SearchUsers matches display names by prefix of the name or one of its words, excluding userID; Email stays empty.
	SearchUsers(ctx context.Context, userID, query string, limit int) ([]domain.NoteShare, error)
}

type NoteAssistant interface {
	Assist(ctx context.Context, note domain.Note, action domain.AIAction) (domain.AISuggestion, error)
	Ask(ctx context.Context, question string, notes []domain.Note) (domain.AskAnswer, error)
	Generate(ctx context.Context, prompt string) (domain.AICompletion, error)
}

type NoteImageService interface {
	Upload(ctx context.Context, noteID string, upload domain.ImageUpload) (domain.NoteImage, error)
	Open(ctx context.Context, imageID string) (StoredImage, error)
	Delete(ctx context.Context, imageID string) error
}

type ImageStorage interface {
	Put(ctx context.Context, key string, upload domain.ImageUpload) error
	Open(ctx context.Context, key string) (StoredImage, error)
	Delete(ctx context.Context, key string) error
}

type NoteImageRepository interface {
	SaveImage(ctx context.Context, image domain.NoteImageRecord) error
	// GetImage returns images of notes the user owns or that are shared with them.
	GetImage(ctx context.Context, userID, imageID string) (domain.NoteImageRecord, error)
	DeleteImage(ctx context.Context, ownerID, imageID string) error
}

type StoredImage struct {
	Body        io.ReadCloser
	Name        string
	ContentType string
	Size        int64
	ETag        string
}

type AuthService interface {
	Config(ctx context.Context) domain.AuthConfig
	BeginLogin(register bool, returnTo string) (domain.LoginStart, error)
	CompleteLogin(ctx context.Context, stateToken, state, code string) (domain.LoginResult, error)
	LoginWithPassword(ctx context.Context, email, password, returnTo string) (domain.LoginResult, error)
	RegisterWithPassword(ctx context.Context, email, name, password, returnTo string) (domain.LoginResult, error)
	// StartSession signs in a user already authenticated by other means, such as first-run setup.
	StartSession(ctx context.Context, user domain.User, returnTo string) (domain.LoginResult, error)
	// ChangePassword lets the signed-in account replace its own password and ends its other sessions.
	ChangePassword(ctx context.Context, current, next string) error
	BeginFederatedLogin(ctx context.Context, providerID, returnTo string) (domain.LoginStart, error)
	HoldSession(ctx context.Context, sessionToken string, write bool) (func(), error)
	Authenticate(ctx context.Context, sessionToken string) (domain.User, error)
	// SignInWithProxy returns the session of the person a trusted proxy vouches for:
	// sessionToken when it already belongs to them, otherwise a new one.
	SignInWithProxy(ctx context.Context, assertion, sessionToken string) (string, error)
	Logout(ctx context.Context, sessionToken string) (string, error)
}

type IdentityProvider interface {
	Name() string
	AuthorizationURL(state, nonce, codeChallenge string, register bool) string
	Exchange(ctx context.Context, code, verifier, nonce string) (domain.User, domain.IdentityTokens, error)
	Refresh(ctx context.Context, tokens domain.IdentityTokens) (domain.IdentityTokens, error)
	LogoutURL(idToken, returnTo string) string
}

// AssertionVerifier checks the signed token a trusted proxy adds to every request
// and reads the identity it vouches for.
type AssertionVerifier interface {
	Verify(ctx context.Context, assertion string) (domain.ProviderIdentity, error)
}

type CredentialProvider interface {
	Register(ctx context.Context, email, name, password string) (domain.User, error)
	Authenticate(ctx context.Context, email, password string) (domain.User, error)
	// Lookup returns the current state of an account, so roles and bans apply to open sessions.
	Lookup(ctx context.Context, id string) (domain.User, error)
	// SetPassword replaces the password of an account.
	SetPassword(ctx context.Context, id, password string) error
	// ChangePassword replaces the password after checking the current one.
	ChangePassword(ctx context.Context, id, current, next string) error
	// CreateFirstAdmin creates an administrator only while no account exists.
	CreateFirstAdmin(ctx context.Context, email, name, password string) (domain.User, error)
}

type UserRepository interface {
	Create(ctx context.Context, record domain.UserRecord) error
	// CreateFirst stores the record only when the table is empty and reports whether it did.
	CreateFirst(ctx context.Context, record domain.UserRecord) (bool, error)
	GetByID(ctx context.Context, id string) (domain.UserRecord, error)
	GetByEmail(ctx context.Context, email string) (domain.UserRecord, error)
	List(ctx context.Context) ([]domain.UserRecord, error)
	Count(ctx context.Context) (int, error)
	SetRoles(ctx context.Context, id string, roles []string) error
	SetDisabled(ctx context.Context, id string, disabled bool) error
	SetClaimAdmin(ctx context.Context, id string, admin bool) error
	SetMustChangePassword(ctx context.Context, id string, must bool) error
	SetPasswordHash(ctx context.Context, id, hash string) error
}

// SettingsRepository stores instance settings edited from the admin screens.
type SettingsRepository interface {
	Get(ctx context.Context, key string) (string, bool, error)
	Set(ctx context.Context, key, value string) error
}

// AdminService manages the accounts and settings of a local instance.
type AdminService interface {
	ListUsers(ctx context.Context) ([]domain.ManagedUser, error)
	// AuditLog returns the latest administration actions, newest first.
	AuditLog(ctx context.Context, limit int) ([]domain.AuditEvent, error)
	CreateUser(ctx context.Context, input domain.NewUserInput) (domain.ManagedUser, error)
	SetAdmin(ctx context.Context, id string, admin bool) error
	SetDisabled(ctx context.Context, id string, disabled bool) error
	// ResetPassword sets a new password; mustChange makes the person choose their own at next sign-in.
	ResetPassword(ctx context.Context, id, password string, mustChange bool) error
	DeleteUser(ctx context.Context, id string) error
	Settings(ctx context.Context) (domain.AdminSettings, error)
	SetRegistration(ctx context.Context, enabled bool) (domain.AdminSettings, error)
}

// SetupService creates the first administrator of a fresh local instance.
type SetupService interface {
	Required(ctx context.Context) (bool, error)
	Complete(ctx context.Context, token, email, name, password string) (domain.User, error)
}

type ProfileService interface {
	Get(ctx context.Context) (domain.UserProfile, error)
	SetDisplayName(ctx context.Context, name string) (domain.UserProfile, error)
	SetAvatar(ctx context.Context, upload domain.ImageUpload) (domain.UserProfile, error)
	RemoveAvatar(ctx context.Context) (domain.UserProfile, error)
	OpenAvatar(ctx context.Context) (StoredImage, error)
	OpenAvatarForUser(ctx context.Context, userID string) (StoredImage, error)
	DeleteAccount(ctx context.Context) error
}

type UserProfileRepository interface {
	Get(ctx context.Context, userID string) (domain.UserProfile, error)
	Upsert(ctx context.Context, profile domain.UserProfile) error
	// DeleteAccount removes every row owned by the user and returns the storage keys left to delete.
	DeleteAccount(ctx context.Context, userID, sessionID string) ([]string, error)
}

type SessionRepository interface {
	Save(ctx context.Context, session domain.Session) error
	SaveLocal(ctx context.Context, session domain.Session) error
	Update(ctx context.Context, session domain.Session) error
	Hold(ctx context.Context, id string, write bool) (func(), error)
	Get(ctx context.Context, id string) (domain.Session, error)
	Delete(ctx context.Context, id string) error
	// DeleteByUser signs an account out of every device.
	DeleteByUser(ctx context.Context, userID string) error
	// DeleteOthers signs an account out of every device but the one that holds keepID.
	DeleteOthers(ctx context.Context, userID, keepID string) error
}

// LiveEvent is a realtime change fanned out to every replica.
type LiveEvent struct {
	// Kind is "update", "init", "awareness", "message" or "resync" (the client must reload the document).
	Kind   string
	NoteID string
	Epoch  string
	Seq    int64
	Data   []byte
	// Origin identifies the connection that produced the event, so it is not echoed back.
	Origin string
	// Message is set for "message" events.
	Message *domain.NoteMessage
}

// LiveState is the stored Yjs document of a note; an empty Epoch means none exists yet.
type LiveState struct {
	Epoch    string
	Snapshot []byte
	Updates  [][]byte
	Seq      int64
}

var ErrLiveStale = domain.NewInvalidError("The live document changed; reload it.")

// LiveStore keeps Yjs documents and fans changes out across replicas.
// It holds no state a replica needs to own: any replica can serve any note.
type LiveStore interface {
	Subscribe(noteID string) (<-chan LiveEvent, func())
	Load(ctx context.Context, noteID string) (LiveState, error)
	// Init stores the first document state; false means another client won the race.
	Init(ctx context.Context, noteID, epoch string, state []byte, origin string) (bool, error)
	// Append stores an update; it returns ErrLiveStale when epoch is not the current one.
	Append(ctx context.Context, noteID, epoch string, update []byte, origin string) (int64, error)
	// Compact replaces the updates up to seq with a snapshot of the document.
	Compact(ctx context.Context, noteID, epoch string, seq int64, snapshot []byte) error
	Awareness(ctx context.Context, noteID string, data []byte, origin string) error
	// ListMessages returns the latest discussion messages of a note, oldest first.
	ListMessages(ctx context.Context, noteID string) ([]domain.NoteMessage, error)
	// PostMessage stores a message and fans it out as a "message" event.
	PostMessage(ctx context.Context, message domain.NoteMessage) (domain.NoteMessage, error)
}

// LinkPreviewer reads the preview of an external http(s) page without ever reaching private networks.
type LinkPreviewer interface {
	Preview(ctx context.Context, rawURL string) (domain.LinkPreview, error)
}

type ConversationalAssistant interface {
	Chat(context.Context, domain.AssistantRequest) (domain.AssistantResponse, error)
	ChatEnabled() bool
	ChatBudget() time.Duration
}

type AINoteSearch interface {
	SearchAI(context.Context, string, string, int) ([]domain.Note, error)
}

// AuditRepository stores the log of administration actions.
type AuditRepository interface {
	Record(ctx context.Context, event domain.AuditEvent) error
	List(ctx context.Context, limit int) ([]domain.AuditEvent, error)
}

// InvitationRepository stores the invitation links administrators create.
type InvitationRepository interface {
	Create(ctx context.Context, invitation domain.Invitation) error
	ListPending(ctx context.Context, now time.Time) ([]domain.Invitation, error)
	Find(ctx context.Context, tokenHash string, now time.Time) (domain.Invitation, bool, error)
	// Consume marks an unused, unexpired invitation used and returns it; false when there is none.
	Consume(ctx context.Context, tokenHash string, now time.Time) (domain.Invitation, bool, error)
	// Release makes a consumed invitation usable again.
	Release(ctx context.Context, id string) error
	Delete(ctx context.Context, id string) error
}

// InvitationService invites people with a link: administrators create and revoke
// invitations, the invited person looks the link up and accepts it.
type InvitationService interface {
	Create(ctx context.Context, input domain.InvitationInput) (domain.InvitationLink, error)
	List(ctx context.Context) ([]domain.InvitationView, error)
	Revoke(ctx context.Context, id string) error
	Lookup(ctx context.Context, token string) (domain.InvitationInfo, error)
	Accept(ctx context.Context, token, email, name, password string) (domain.User, error)
}

// ProviderRepository stores the OIDC providers added from the admin screen.
// The client secret travels sealed: the service seals and opens it.
type ProviderRepository interface {
	List(ctx context.Context) ([]domain.AuthProvider, error)
	Get(ctx context.Context, id string) (domain.AuthProvider, error)
	Save(ctx context.Context, provider domain.AuthProvider) error
	Delete(ctx context.Context, id string) error
}

// IdentityRepository links a provider's subject to a Paper account.
type IdentityRepository interface {
	Find(ctx context.Context, providerID, subject string) (userID string, found bool, err error)
	Link(ctx context.Context, providerID, subject, userID string) error
}

// IdentityDirectory tells which providers each account is linked to.
type IdentityDirectory interface {
	// LinkedProviders maps a user id to the names of the providers linked to it.
	LinkedProviders(ctx context.Context) (map[string][]string, error)
}

// OIDCClient talks to one identity provider.
type OIDCClient interface {
	AuthorizationURL(state, nonce, codeChallenge string) string
	Exchange(ctx context.Context, code, verifier, nonce string) (domain.ProviderIdentity, error)
	// LogoutURL is where to send the browser to end the session at the provider, or returnTo when it has no such page.
	LogoutURL(idToken, returnTo string) string
}

// OIDCConnector discovers a provider and returns a client for it.
type OIDCConnector interface {
	Connect(ctx context.Context, provider domain.AuthProvider, redirectURL string) (OIDCClient, error)
	// Check only discovers the issuer, to tell an admin whether the URL is right.
	Check(ctx context.Context, issuerURL string) (domain.ProviderCheck, error)
}

// ProviderAdminService manages the OIDC providers of a local instance.
type ProviderAdminService interface {
	RedirectURL() string
	List(ctx context.Context) ([]domain.AuthProviderView, error)
	Create(ctx context.Context, input domain.AuthProviderInput) (domain.AuthProviderView, error)
	Update(ctx context.Context, id string, input domain.AuthProviderInput) (domain.AuthProviderView, error)
	Delete(ctx context.Context, id string) error
	Check(ctx context.Context, issuerURL string) (domain.ProviderCheck, error)
}

// Federation signs people in through the providers an administrator configured.
type Federation interface {
	Providers(ctx context.Context) ([]domain.LoginProvider, error)
	Begin(ctx context.Context, providerID, state, nonce, codeChallenge string) (string, error)
	// Complete returns the signed-in account and the ID token to keep for logout.
	Complete(ctx context.Context, providerID, code, verifier, nonce string) (domain.User, string, error)
	// LogoutURL is where to send the browser to end the session at the provider, or returnTo when it cannot.
	LogoutURL(ctx context.Context, providerID, idToken, returnTo string) string
}
