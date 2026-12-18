package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Port                  string
	DatabaseURL           string
	AIProvider            string
	AIBaseURL             string
	AIAPIKey              string
	AIModel               string
	AITimeout             time.Duration
	StorageProvider       string
	FilesystemStoragePath string
	S3Endpoint            string
	S3AccessKey           string
	S3SecretKey           string
	S3Bucket              string
	S3Region              string
	AllowedOrigins        []string
	AuthProvider          string
	AuthSecret            string
	AuthIssuerURL         string
	AuthClientID          string
	AuthClientSecret      string
	AuthRedirectURL       string
	AuthPublicURL         string
	AuthCookieSecure      bool
	AuthRegistration      bool
	// AuthRegistrationFixed is true when AUTH_REGISTRATION_ENABLED is set, so the admin screen cannot change it.
	AuthRegistrationFixed bool
	// AuthProviderSessionTTL is how long a sign-in through an OIDC provider added from the console lasts.
	AuthProviderSessionTTL time.Duration
	AuthLegacyOwner        string
	AuthDevUserID          string
	AuthDevEmail           string
	AuthDevName            string
	AuthDevRoles           []string
	AuthLocalAdminEmail    string
	AuthLocalAdminName     string
	AuthLocalAdminPassword string
	// AuthJWTHeader names the header where a trusted proxy puts its signed assertion; empty disables it.
	AuthJWTHeader          string
	AuthJWTJWKSURL         string
	AuthJWTIssuer          string
	AuthJWTAudience        string
	AuthJWTEmailClaim      string
	AuthJWTEmailDomain     string
	AuthJWTNameClaim       string
	AuthJWTRolesClaim      string
	AuthJWTAdminRoles      []string
	AuthJWTAutoCreate      bool
	AuthJWTAllowedDomains  []string
	RateLimitEnabled       bool
	TrustProxy             bool
	RateLimitAuthPerMinute int
	RateLimitAuthBurst     int
	RateLimitAIPerMinute   int
	RateLimitAIBurst       int
	RateLimitAPIPerMinute  int
	RateLimitAPIBurst      int
}

func Load() Config {
	provider := strings.ToLower(getEnv("AI_PROVIDER", ""))
	if provider == "none" {
		provider = ""
	}
	authProvider := getEnv("AUTH_PROVIDER", "dev")
	authSecretDefault := ""
	if authProvider == "dev" {
		authSecretDefault = "paper-local-session-secret"
	}
	publicURL := strings.TrimRight(getEnv("AUTH_PUBLIC_URL", "http://localhost:5173"), "/")
	devUserID := getEnv("AUTH_DEV_USER_ID", "dev-user")
	legacyOwner := getEnv("AUTH_LEGACY_OWNER_ID", "legacy")
	if authProvider == "dev" {
		legacyOwner = getEnv("AUTH_LEGACY_OWNER_ID", devUserID)
	}
	return Config{
		Port:                   getEnv("PORT", "8080"),
		DatabaseURL:            getEnv("DATABASE_URL", "postgres://paper:paper@postgres:5432/paper?sslmode=disable"),
		AIProvider:             provider,
		AIBaseURL:              defaultBaseURL(provider),
		AIAPIKey:               getEnv("AI_API_KEY", os.Getenv("AI_GATEWAY_API_KEY")),
		AIModel:                getEnv("AI_MODEL", getEnv("AI_GATEWAY_MODEL", defaultModel(provider))),
		AITimeout:              getDuration("AI_TIMEOUT_SECONDS", 120*time.Second),
		StorageProvider:        strings.ToLower(getEnv("STORAGE_PROVIDER", "filesystem")),
		FilesystemStoragePath:  getEnv("FILESYSTEM_STORAGE_PATH", "data/uploads"),
		S3Endpoint:             getEnv("S3_ENDPOINT", "http://localhost:3902"),
		S3AccessKey:            getEnv("S3_ACCESS_KEY", os.Getenv("GARAGE_ACCESS_KEY_ID")),
		S3SecretKey:            getEnv("S3_SECRET_KEY", os.Getenv("GARAGE_SECRET_ACCESS_KEY")),
		S3Bucket:               getEnv("S3_BUCKET", "paper-images"),
		S3Region:               getEnv("S3_REGION", "garage"),
		AllowedOrigins:         splitOrigins(getEnv("ALLOWED_ORIGINS", "http://localhost:5173")),
		AuthProvider:           authProvider,
		AuthSecret:             getEnv("AUTH_SESSION_SECRET", authSecretDefault),
		AuthIssuerURL:          getEnv("OIDC_ISSUER_URL", ""),
		AuthClientID:           getEnv("OIDC_CLIENT_ID", "paper"),
		AuthClientSecret:       os.Getenv("OIDC_CLIENT_SECRET"),
		AuthRedirectURL:        getEnv("OIDC_REDIRECT_URL", publicURL+"/api/auth/callback"),
		AuthPublicURL:          publicURL,
		AuthCookieSecure:       getBool("AUTH_COOKIE_SECURE", authProvider == "oidc"),
		AuthRegistration:       getBool("AUTH_REGISTRATION_ENABLED", true),
		AuthRegistrationFixed:  strings.TrimSpace(os.Getenv("AUTH_REGISTRATION_ENABLED")) != "",
		AuthProviderSessionTTL: time.Duration(getInt("AUTH_PROVIDER_SESSION_HOURS", 24)) * time.Hour,
		AuthLegacyOwner:        legacyOwner,
		AuthDevUserID:          devUserID,
		AuthDevEmail:           getEnv("AUTH_DEV_EMAIL", "developer@paper.local"),
		AuthDevName:            getEnv("AUTH_DEV_NAME", "Local developer"),
		AuthDevRoles:           splitOrigins(getEnv("AUTH_DEV_ROLES", "paper-admin")),
		AuthLocalAdminEmail:    getEnv("AUTH_LOCAL_ADMIN_EMAIL", ""),
		AuthLocalAdminName:     getEnv("AUTH_LOCAL_ADMIN_NAME", "Administrator"),
		AuthLocalAdminPassword: os.Getenv("AUTH_LOCAL_ADMIN_PASSWORD"),
		AuthJWTHeader:          getEnv("AUTH_JWT_HEADER", ""),
		AuthJWTJWKSURL:         getEnv("AUTH_JWT_JWKS_URL", ""),
		AuthJWTIssuer:          getEnv("AUTH_JWT_ISSUER", ""),
		AuthJWTAudience:        getEnv("AUTH_JWT_AUDIENCE", ""),
		AuthJWTEmailClaim:      getEnv("AUTH_JWT_EMAIL_CLAIM", "email"),
		AuthJWTEmailDomain:     getEnv("AUTH_JWT_EMAIL_DOMAIN", ""),
		AuthJWTNameClaim:       getEnv("AUTH_JWT_NAME_CLAIM", "name"),
		AuthJWTRolesClaim:      getEnv("AUTH_JWT_ROLES_CLAIM", "roles"),
		AuthJWTAdminRoles:      splitOrigins(getEnv("AUTH_JWT_ADMIN_ROLES", "")),
		AuthJWTAutoCreate:      getBool("AUTH_JWT_AUTO_CREATE", false),
		AuthJWTAllowedDomains:  splitOrigins(getEnv("AUTH_JWT_ALLOWED_DOMAINS", "")),
		RateLimitEnabled:       getBool("RATE_LIMIT_ENABLED", true),
		TrustProxy:             getBool("TRUST_PROXY", false),
		RateLimitAuthPerMinute: getInt("RATE_LIMIT_AUTH_PER_MINUTE", 10),
		RateLimitAuthBurst:     getInt("RATE_LIMIT_AUTH_BURST", 5),
		RateLimitAIPerMinute:   getInt("RATE_LIMIT_AI_PER_MINUTE", 20),
		RateLimitAIBurst:       getInt("RATE_LIMIT_AI_BURST", 5),
		RateLimitAPIPerMinute:  getInt("RATE_LIMIT_API_PER_MINUTE", 300),
		RateLimitAPIBurst:      getInt("RATE_LIMIT_API_BURST", 60),
	}
}

func getInt(key string, fallback int) int {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func (c Config) Addr() string {
	return ":" + c.Port
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

// getDuration reads a whole number of seconds, falling back when unset or unusable.
func getDuration(key string, fallback time.Duration) time.Duration {
	seconds, err := strconv.Atoi(getEnv(key, ""))
	if err != nil || seconds <= 0 {
		return fallback
	}
	return time.Duration(seconds) * time.Second
}

func getBool(key string, fallback bool) bool {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func defaultBaseURL(provider string) string {
	switch provider {
	case "ollama":
		return getEnv("AI_BASE_URL", "http://localhost:11434")
	case "openai-compatible":
		return getEnv("AI_BASE_URL", "http://localhost:11434/v1")
	default:
		return getEnv("AI_BASE_URL", getEnv("AI_GATEWAY_URL", "http://ai-gateway.ai.svc.cluster.local:8080"))
	}
}

func defaultModel(provider string) string {
	switch provider {
	case "ollama":
		return "llama3.1"
	case "openai-compatible":
		return "llama3.1"
	default:
		return "ai-gateway:auto"
	}
}

func splitOrigins(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
