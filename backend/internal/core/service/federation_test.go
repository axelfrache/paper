package service

import (
	"context"
	"net/url"
	"sort"
	"testing"
	"time"

	"github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/memory"
	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
)

type providerRepoStub struct {
	byID map[string]domain.AuthProvider
}

func (r *providerRepoStub) List(context.Context) ([]domain.AuthProvider, error) {
	var all []domain.AuthProvider
	for _, provider := range r.byID {
		all = append(all, provider)
	}
	sort.Slice(all, func(i, j int) bool { return all[i].ID < all[j].ID })
	return all, nil
}
func (r *providerRepoStub) Get(_ context.Context, id string) (domain.AuthProvider, error) {
	provider, ok := r.byID[id]
	if !ok {
		return domain.AuthProvider{}, domain.NewNotFoundError("Provider was not found.")
	}
	return provider, nil
}
func (r *providerRepoStub) Save(_ context.Context, provider domain.AuthProvider) error {
	r.byID[provider.ID] = provider
	return nil
}
func (r *providerRepoStub) Delete(_ context.Context, id string) error {
	delete(r.byID, id)
	return nil
}

type identityRepoStub struct{ links map[string]string }

func (r *identityRepoStub) Find(_ context.Context, providerID, subject string) (string, bool, error) {
	id, ok := r.links[providerID+"|"+subject]
	return id, ok, nil
}
func (r *identityRepoStub) Link(_ context.Context, providerID, subject, userID string) error {
	r.links[providerID+"|"+subject] = userID
	return nil
}

type connectorStub struct {
	identity   domain.ProviderIdentity
	gotSecret  string
	connects   int
	exchangeOK bool
}

func (c *connectorStub) Connect(_ context.Context, provider domain.AuthProvider, _ string) (port.OIDCClient, error) {
	c.connects++
	c.gotSecret = provider.ClientSecret
	return c, nil
}
func (c *connectorStub) Check(context.Context, string) (domain.ProviderCheck, error) {
	return domain.ProviderCheck{AuthorizationEndpoint: "https://id.example/auth"}, nil
}
func (c *connectorStub) AuthorizationURL(state, nonce, challenge string) string {
	return "https://id.example/auth?" + url.Values{"state": {state}, "nonce": {nonce}, "code_challenge": {challenge}}.Encode()
}
func (c *connectorStub) Exchange(context.Context, string, string, string) (domain.ProviderIdentity, error) {
	return c.identity, nil
}
func (c *connectorStub) LogoutURL(idToken, returnTo string) string {
	return "https://id.example/logout?" + url.Values{"id_token_hint": {idToken}, "post_logout_redirect_uri": {returnTo}}.Encode()
}

type federationFixture struct {
	federation *Federation
	providers  *providerRepoStub
	users      *memory.UserRepository
	connector  *connectorStub
	admin      context.Context
}

func newFederationFixture(t *testing.T) federationFixture {
	t.Helper()
	box, err := NewSecretBox("test-secret")
	if err != nil {
		t.Fatal(err)
	}
	providers := &providerRepoStub{byID: map[string]domain.AuthProvider{}}
	users := memory.NewUserRepository()
	connector := &connectorStub{}
	federation := NewFederation(providers, &identityRepoStub{links: map[string]string{}}, users, connector, box, "https://paper.example/api/auth/callback")
	return federationFixture{federation, providers, users, connector, asUser(domain.User{ID: "root"}, true)}
}

func (f federationFixture) addProvider(t *testing.T, input domain.AuthProviderInput) domain.AuthProviderView {
	t.Helper()
	if input.Name == "" {
		input.Name = "Keycloak"
	}
	if input.IssuerURL == "" {
		input.IssuerURL = "https://id.example/realms/paper"
	}
	if input.ClientID == "" {
		input.ClientID = "paper"
	}
	input.Enabled = true
	view, err := f.federation.Create(f.admin, input)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

func (f federationFixture) signIn(identity domain.ProviderIdentity) (domain.User, error) {
	f.connector.identity = identity
	user, _, err := f.federation.Complete(context.Background(), "keycloak", "code", "verifier", "nonce")
	return user, err
}

func TestFirstSignInCreatesTheAccountAndMapsTheAdminRole(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true, RoleClaim: "groups", AdminRole: "paper-admin", ClientSecret: "s3cret"})
	identity := domain.ProviderIdentity{Subject: "sub-1", Email: "ada@example.com", EmailVerified: true, Name: "Ada", Roles: []string{"paper-admin"}}
	first, err := f.signIn(identity)
	if err != nil {
		t.Fatal(err)
	}
	if !first.IsAdmin() || first.Email != "ada@example.com" || first.Name != "Ada" {
		t.Fatalf("unexpected first sign-in: %#v", first)
	}
	second, err := f.signIn(identity)
	if err != nil || second.ID != first.ID {
		t.Fatalf("the same person got a different account: %#v, %v", second, err)
	}
	identity.Roles = nil
	demoted, err := f.signIn(identity)
	if err != nil || demoted.IsAdmin() {
		t.Fatalf("the admin role should follow the provider: %#v, %v", demoted, err)
	}
}

func TestProviderAdminFlagAddsToTheOneAdminsGrant(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true, RoleClaim: "groups", AdminRole: "paper-admin"})
	user, err := f.signIn(domain.ProviderIdentity{Subject: "s", Email: "bob@example.com", EmailVerified: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.federationAdmin().SetAdmin(f.admin, user.ID, true); err != nil {
		t.Fatal(err)
	}
	again, err := f.signIn(domain.ProviderIdentity{Subject: "s", Email: "bob@example.com", EmailVerified: true})
	if err != nil || !again.IsAdmin() {
		t.Fatalf("a manual grant was lost at sign-in: %#v, %v", again, err)
	}
}

func (f federationFixture) federationAdmin() *Admin {
	return NewAdmin(f.users, auth.NewLocal(f.users), newSessionRepositoryStub(), &profilesStub{}, settingsStub{}, AdminConfig{})
}

func TestSignInRefusesWhenAutoCreateIsOff(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: false})
	if _, err := f.signIn(domain.ProviderIdentity{Subject: "s", Email: "new@example.com", EmailVerified: true}); err == nil {
		t.Fatal("an account was created although the provider does not allow it")
	}
}

func TestLinkingToAnExistingAccountNeedsAVerifiedEmail(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true})
	local, err := auth.NewLocal(f.users).Register(context.Background(), "owner@example.com", "Owner", "supersecret")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn(domain.ProviderIdentity{Subject: "evil", Email: "owner@example.com", EmailVerified: false}); err == nil {
		t.Fatal("an unverified email took over an existing account")
	}
	linked, err := f.signIn(domain.ProviderIdentity{Subject: "real", Email: "owner@example.com", EmailVerified: true})
	if err != nil || linked.ID != local.ID {
		t.Fatalf("a verified email should link to the existing account: %#v, %v", linked, err)
	}
}

func TestAllowedDomainsAndDisabledAccountsAreRefused(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true, AllowedDomains: []string{"corp.example"}})
	if _, err := f.signIn(domain.ProviderIdentity{Subject: "x", Email: "x@other.example", EmailVerified: true}); err == nil {
		t.Fatal("an email outside the allowed domains signed in")
	}
	user, err := f.signIn(domain.ProviderIdentity{Subject: "y", Email: "y@CORP.example", EmailVerified: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.users.SetDisabled(context.Background(), user.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn(domain.ProviderIdentity{Subject: "y", Email: "y@corp.example", EmailVerified: true}); err == nil {
		t.Fatal("a disabled account signed in")
	}
}

func TestClientSecretIsSealedAtRestAndKeptWhenLeftEmpty(t *testing.T) {
	f := newFederationFixture(t)
	view := f.addProvider(t, domain.AuthProviderInput{AutoCreate: true, ClientSecret: "s3cret"})
	if !view.HasSecret {
		t.Fatal("the secret was not stored")
	}
	if stored := f.providers.byID[view.ID].ClientSecret; stored == "" || stored == "s3cret" {
		t.Fatalf("the secret is not sealed in storage: %q", stored)
	}
	if _, err := f.federation.Update(f.admin, view.ID, domain.AuthProviderInput{Name: "Keycloak", IssuerURL: "https://id.example/realms/paper", ClientID: "paper", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.signIn(domain.ProviderIdentity{Subject: "s", Email: "a@example.com", EmailVerified: true}); err == nil {
		// AutoCreate was switched off by the update above, so this must refuse after the secret check.
		t.Fatal("expected a refusal")
	}
	if f.connector.gotSecret != "s3cret" {
		t.Fatalf("the connector received %q instead of the original secret", f.connector.gotSecret)
	}
}

func TestProviderAdministrationRequiresAnAdminAndUniqueIDs(t *testing.T) {
	f := newFederationFixture(t)
	member := asUser(domain.User{ID: "m"}, false)
	if _, err := f.federation.List(member); err == nil {
		t.Fatal("a member listed the providers")
	}
	if _, err := f.federation.Create(member, domain.AuthProviderInput{Name: "X", IssuerURL: "https://x", ClientID: "x"}); err == nil {
		t.Fatal("a member added a provider")
	}
	first := f.addProvider(t, domain.AuthProviderInput{Name: "Company SSO"})
	second := f.addProvider(t, domain.AuthProviderInput{Name: "Company SSO"})
	if first.ID != "company-sso" || second.ID != "company-sso-2" {
		t.Fatalf("unexpected ids %q and %q", first.ID, second.ID)
	}
	if _, err := f.federation.Create(f.admin, domain.AuthProviderInput{Name: "No issuer"}); err == nil {
		t.Fatal("an incomplete provider was saved")
	}
}

func TestOnlyEnabledProvidersAreOffered(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{Name: "On"})
	off, err := f.federation.Create(f.admin, domain.AuthProviderInput{Name: "Off", IssuerURL: "https://off", ClientID: "off", Enabled: false})
	if err != nil {
		t.Fatal(err)
	}
	providers, err := f.federation.Providers(context.Background())
	if err != nil || len(providers) != 1 || providers[0].ID != "on" {
		t.Fatalf("unexpected providers %#v, %v", providers, err)
	}
	if _, _, err := f.federation.client(context.Background(), off.ID); err == nil {
		t.Fatal("a disabled provider accepted a sign-in")
	}
}

func TestFederatedLoginCreatesAnOrdinarySession(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true, RoleClaim: "groups", AdminRole: "paper-admin"})
	f.connector.identity = domain.ProviderIdentity{Subject: "s", Email: "ada@example.com", EmailVerified: true, Name: "Ada", Roles: []string{"paper-admin"}}
	service, err := NewCredentialAuth("local", auth.NewLocal(f.users), newSessionRepositoryStub(), AuthConfig{Secret: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	service.SetFederation(f.federation)
	start, err := service.BeginFederatedLogin(context.Background(), "keycloak", "/notes")
	if err != nil {
		t.Fatal(err)
	}
	target, _ := url.Parse(start.URL)
	result, err := service.CompleteLogin(context.Background(), start.StateToken, target.Query().Get("state"), "code")
	if err != nil {
		t.Fatal(err)
	}
	if result.ReturnTo != "/notes" {
		t.Fatalf("unexpected return path %q", result.ReturnTo)
	}
	user, err := service.Authenticate(context.Background(), result.SessionToken)
	if err != nil || !user.IsAdmin() || user.Email != "ada@example.com" {
		t.Fatalf("the session does not resolve to the signed-in admin: %#v, %v", user, err)
	}
	if providers := service.Config(context.Background()).Providers; len(providers) != 1 {
		t.Fatalf("the sign-in screen would not show the provider: %#v", providers)
	}
	if _, err := service.CompleteLogin(context.Background(), start.StateToken, "forged-state", "code"); err == nil {
		t.Fatal("a callback with the wrong state was accepted")
	}
}

func TestSecretBoxRoundTripsAndRejectsAnotherSecret(t *testing.T) {
	box, _ := NewSecretBox("one")
	other, _ := NewSecretBox("two")
	sealed, err := box.Seal("hello")
	if err != nil || sealed == "hello" {
		t.Fatalf("not sealed: %q, %v", sealed, err)
	}
	if plain, err := box.Open(sealed); err != nil || plain != "hello" {
		t.Fatalf("round trip failed: %q, %v", plain, err)
	}
	if _, err := other.Open(sealed); err == nil {
		t.Fatal("a different server secret opened the value")
	}
	if empty, _ := box.Seal(""); empty != "" {
		t.Fatal("an empty secret should stay empty")
	}
}

func TestLogoutEndsTheSessionAtTheProvider(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true})
	f.connector.identity = domain.ProviderIdentity{Subject: "s", Email: "ada@example.com", EmailVerified: true, IDToken: "id-token-1"}
	service, err := NewCredentialAuth("local", auth.NewLocal(f.users), newSessionRepositoryStub(), AuthConfig{Secret: "test-secret", PostLogoutRedirectURL: "https://paper.example"})
	if err != nil {
		t.Fatal(err)
	}
	service.SetFederation(f.federation)
	start, err := service.BeginFederatedLogin(context.Background(), "keycloak", "/")
	if err != nil {
		t.Fatal(err)
	}
	target, _ := url.Parse(start.URL)
	result, err := service.CompleteLogin(context.Background(), start.StateToken, target.Query().Get("state"), "code")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Authenticate(context.Background(), result.SessionToken); err != nil {
		t.Fatalf("a provider session is not accepted: %v", err)
	}

	redirect, err := service.Logout(context.Background(), result.SessionToken)
	if err != nil {
		t.Fatal(err)
	}
	logout, _ := url.Parse(redirect)
	if logout.Host != "id.example" || logout.Query().Get("id_token_hint") != "id-token-1" ||
		logout.Query().Get("post_logout_redirect_uri") != "https://paper.example" {
		t.Fatalf("logout does not go through the provider: %s", redirect)
	}
	if _, err := service.Authenticate(context.Background(), result.SessionToken); err == nil {
		t.Fatal("the Paper session survived the logout")
	}
}

func TestLogoutOfAPasswordSessionOrOfARemovedProviderStaysInPaper(t *testing.T) {
	f := newFederationFixture(t)
	view := f.addProvider(t, domain.AuthProviderInput{AutoCreate: true})
	if _, err := auth.NewLocal(f.users).Register(context.Background(), "pw@example.com", "", "first-password"); err != nil {
		t.Fatal(err)
	}
	f.connector.identity = domain.ProviderIdentity{Subject: "s", Email: "ada@example.com", EmailVerified: true, IDToken: "id-token-1"}
	service, err := NewCredentialAuth("local", auth.NewLocal(f.users), newSessionRepositoryStub(), AuthConfig{Secret: "test-secret", PostLogoutRedirectURL: "https://paper.example"})
	if err != nil {
		t.Fatal(err)
	}
	service.SetFederation(f.federation)

	password, err := service.LoginWithPassword(context.Background(), "pw@example.com", "first-password", "/")
	if err != nil {
		t.Fatal(err)
	}
	if redirect, _ := service.Logout(context.Background(), password.SessionToken); redirect != "https://paper.example" {
		t.Fatalf("a password session went to %q", redirect)
	}

	start, _ := service.BeginFederatedLogin(context.Background(), "keycloak", "/")
	target, _ := url.Parse(start.URL)
	federated, err := service.CompleteLogin(context.Background(), start.StateToken, target.Query().Get("state"), "code")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.federation.Delete(f.admin, view.ID); err != nil {
		t.Fatal(err)
	}
	if redirect, _ := service.Logout(context.Background(), federated.SessionToken); redirect != "https://paper.example" {
		t.Fatalf("a session of a removed provider went to %q", redirect)
	}
}

func TestProviderSessionsEndSoonerThanPasswordSessions(t *testing.T) {
	f := newFederationFixture(t)
	f.addProvider(t, domain.AuthProviderInput{AutoCreate: true})
	if _, err := auth.NewLocal(f.users).Register(context.Background(), "pw@example.com", "", "first-password"); err != nil {
		t.Fatal(err)
	}
	f.connector.identity = domain.ProviderIdentity{Subject: "s", Email: "ada@example.com", EmailVerified: true}
	sessions := newSessionRepositoryStub()
	service, err := NewCredentialAuth("local", auth.NewLocal(f.users), sessions, AuthConfig{
		Secret: "test-secret", SessionTTL: 30 * 24 * time.Hour, ProviderSessionTTL: 24 * time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}
	service.SetFederation(f.federation)
	lifetime := func(token string) time.Duration {
		session := sessions.sessions[hashToken(token)]
		return session.ExpiresAt.Sub(session.CreatedAt)
	}

	password, err := service.LoginWithPassword(context.Background(), "pw@example.com", "first-password", "/")
	if err != nil {
		t.Fatal(err)
	}
	if got := lifetime(password.SessionToken); got != 30*24*time.Hour {
		t.Fatalf("a password session lasts %v", got)
	}
	start, _ := service.BeginFederatedLogin(context.Background(), "keycloak", "/")
	target, _ := url.Parse(start.URL)
	federated, err := service.CompleteLogin(context.Background(), start.StateToken, target.Query().Get("state"), "code")
	if err != nil {
		t.Fatal(err)
	}
	if got := lifetime(federated.SessionToken); got != 24*time.Hour {
		t.Fatalf("a provider session lasts %v", got)
	}

	same, err := NewCredentialAuth("local", auth.NewLocal(f.users), newSessionRepositoryStub(), AuthConfig{Secret: "test-secret", SessionTTL: 48 * time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	if same.config.ProviderSessionTTL != 48*time.Hour {
		t.Fatalf("an unset provider length should follow the normal one, got %v", same.config.ProviderSessionTTL)
	}
}
