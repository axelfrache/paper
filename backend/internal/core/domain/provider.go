package domain

import "time"

// AuthProvider is an OpenID Connect identity provider an administrator added.
// ClientSecret holds the plain secret in memory and the sealed value in storage.
type AuthProvider struct {
	ID           string
	Name         string
	IssuerURL    string
	ClientID     string
	ClientSecret string
	Scopes       []string
	// RoleClaim locates the roles in the ID token, for example "realm_access.roles" or "groups".
	RoleClaim string
	// AdminRole is the role value that makes a user a Paper administrator.
	AdminRole string
	// AutoCreate lets people who sign in for the first time get an account.
	AutoCreate     bool
	AllowedDomains []string
	Enabled        bool
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// AuthProviderView is a provider as the admin screen shows it: never with its secret.
type AuthProviderView struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	IssuerURL      string   `json:"issuerUrl"`
	ClientID       string   `json:"clientId"`
	HasSecret      bool     `json:"hasSecret"`
	Scopes         []string `json:"scopes"`
	RoleClaim      string   `json:"roleClaim"`
	AdminRole      string   `json:"adminRole"`
	AutoCreate     bool     `json:"autoCreate"`
	AllowedDomains []string `json:"allowedDomains"`
	Enabled        bool     `json:"enabled"`
}

// AuthProviderInput is what the admin screen sends. An empty ClientSecret keeps the stored one.
type AuthProviderInput struct {
	Name           string   `json:"name"`
	IssuerURL      string   `json:"issuerUrl"`
	ClientID       string   `json:"clientId"`
	ClientSecret   string   `json:"clientSecret"`
	Scopes         []string `json:"scopes"`
	RoleClaim      string   `json:"roleClaim"`
	AdminRole      string   `json:"adminRole"`
	AutoCreate     bool     `json:"autoCreate"`
	AllowedDomains []string `json:"allowedDomains"`
	Enabled        bool     `json:"enabled"`
}

// LoginProvider is what the sign-in screen needs to show a button.
type LoginProvider struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ProviderIdentity is who the identity provider says the person is.
type ProviderIdentity struct {
	Subject string
	// IDToken is the raw ID token, kept to end the session at the provider on logout.
	IDToken       string
	Email         string
	EmailVerified bool
	Name          string
	Roles         []string
}

// ProviderCheck is the result of testing an issuer URL.
type ProviderCheck struct {
	AuthorizationEndpoint string `json:"authorizationEndpoint"`
	TokenEndpoint         string `json:"tokenEndpoint"`
}
