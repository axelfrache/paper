package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	stdhttp "net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	httpadapter "github.com/axelfrache/paper/backend/internal/adapter/inbound/http"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/ai"
	authadapter "github.com/axelfrache/paper/backend/internal/adapter/outbound/auth"
	filesystemadapter "github.com/axelfrache/paper/backend/internal/adapter/outbound/filesystem"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/linkpreview"
	"github.com/axelfrache/paper/backend/internal/adapter/outbound/postgres"
	s3adapter "github.com/axelfrache/paper/backend/internal/adapter/outbound/s3"
	"github.com/axelfrache/paper/backend/internal/buildinfo"
	"github.com/axelfrache/paper/backend/internal/config"
	"github.com/axelfrache/paper/backend/internal/core/domain"
	"github.com/axelfrache/paper/backend/internal/core/port"
	"github.com/axelfrache/paper/backend/internal/core/service"
)

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "--version" || os.Args[1] == "version") {
		fmt.Println(buildinfo.String())
		return
	}
	log.Printf("Paper %s", buildinfo.String())

	cfg := config.Load()

	if len(os.Args) > 1 && os.Args[1] == "admin" {
		os.Exit(runAdminCommand(cfg, os.Args[2:]))
	}

	if cfg.AIProvider == "ai-gateway" && cfg.AIAPIKey == "" {
		log.Println("warning: AI_API_KEY/AI_GATEWAY_API_KEY is not set; ai-gateway actions will fail.")
	}

	startupCtx, cancelStartup := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelStartup()

	notes, err := postgres.NewNoteRepository(startupCtx, cfg.DatabaseURL, cfg.AuthLegacyOwner)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	defer notes.Close()
	sessions, err := postgres.NewSessionRepository(startupCtx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("session database connection failed: %v", err)
	}
	defer sessions.Close()

	authCfg := service.AuthConfig{
		Secret: cfg.AuthSecret, RegistrationEnabled: cfg.AuthRegistration,
		PostLogoutRedirectURL: cfg.AuthPublicURL,
		ProviderSessionTTL:    cfg.AuthProviderSessionTTL,
	}
	var authService *service.Auth
	var local *authadapter.Local
	var localUsers port.UserRepository
	switch cfg.AuthProvider {
	case "dev":
		provider := authadapter.NewDev(domain.User{
			ID: cfg.AuthDevUserID, Email: cfg.AuthDevEmail, Name: cfg.AuthDevName, Roles: cfg.AuthDevRoles,
		})
		authService, err = service.NewAuth(provider, sessions, authCfg)
	case "oidc":
		if cfg.AuthIssuerURL == "" {
			log.Fatal("OIDC_ISSUER_URL is required when AUTH_PROVIDER=oidc")
		}
		if cfg.AuthClientSecret == "" {
			log.Fatal("OIDC_CLIENT_SECRET is required when AUTH_PROVIDER=oidc")
		}
		var provider port.IdentityProvider
		provider, err = authadapter.NewOIDC(startupCtx, authadapter.OIDCConfig{
			IssuerURL: cfg.AuthIssuerURL, ClientID: cfg.AuthClientID,
			ClientSecret: cfg.AuthClientSecret, RedirectURL: cfg.AuthRedirectURL,
		})
		if err != nil {
			log.Fatalf("oidc configuration failed: %v", err)
		}
		authService, err = service.NewAuth(provider, sessions, authCfg)
	case "local":
		users, uerr := postgres.NewUserRepository(startupCtx, cfg.DatabaseURL)
		if uerr != nil {
			log.Fatalf("user database connection failed: %v", uerr)
		}
		defer users.Close()
		localUsers = users
		local = authadapter.NewLocal(users)
		if cfg.AuthLocalAdminEmail != "" {
			if cfg.AuthLocalAdminPassword == "" {
				log.Fatal("AUTH_LOCAL_ADMIN_PASSWORD is required when AUTH_LOCAL_ADMIN_EMAIL is set")
			}
			if _, aerr := local.EnsureAdmin(startupCtx, cfg.AuthLocalAdminEmail, cfg.AuthLocalAdminName, cfg.AuthLocalAdminPassword); aerr != nil {
				log.Fatalf("admin bootstrap failed: %v", aerr)
			}
		}
		authService, err = service.NewCredentialAuth("local", local, sessions, authCfg)
	default:
		log.Fatalf("unsupported AUTH_PROVIDER %q", cfg.AuthProvider)
	}
	if cfg.AuthJWTHeader != "" && cfg.AuthProvider != "local" {
		log.Fatal("AUTH_JWT_HEADER requires AUTH_PROVIDER=local")
	}
	if err != nil {
		log.Fatalf("auth configuration failed: %v", err)
	}

	aiEnabled := cfg.AIProvider != ""
	var assistant port.NoteAssistant
	if aiEnabled {
		assistant = ai.New(ai.Config{
			Provider: cfg.AIProvider,
			BaseURL:  cfg.AIBaseURL,
			APIKey:   cfg.AIAPIKey,
			Model:    cfg.AIModel,
			Timeout:  cfg.AITimeout,
		})
	} else {
		assistant = ai.NewDisabled()
	}
	noteService := service.NewNote(notes, assistant)
	var imageStorage port.ImageStorage
	switch cfg.StorageProvider {
	case "filesystem":
		imageStorage, err = filesystemadapter.New(cfg.FilesystemStoragePath)
	case "s3":
		if cfg.S3AccessKey == "" || cfg.S3SecretKey == "" {
			log.Fatal("S3_ACCESS_KEY and S3_SECRET_KEY are required when STORAGE_PROVIDER=s3")
		}
		imageStorage, err = s3adapter.New(startupCtx, s3adapter.Config{
			Endpoint:  cfg.S3Endpoint,
			Region:    cfg.S3Region,
			Bucket:    cfg.S3Bucket,
			AccessKey: cfg.S3AccessKey,
			SecretKey: cfg.S3SecretKey,
		})
	default:
		log.Fatalf("unsupported STORAGE_PROVIDER %q", cfg.StorageProvider)
	}
	if err != nil {
		log.Fatalf("image storage configuration failed: %v", err)
	}
	imageService := service.NewImage(notes, notes, imageStorage)

	go purgeExpiredNotesPeriodically(notes, imageStorage)

	profiles, err := postgres.NewUserProfileRepository(startupCtx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("profile database connection failed: %v", err)
	}
	defer profiles.Close()
	profileService := service.NewProfile(profiles, imageStorage)
	cleanupCtx, stopCleanup := context.WithCancel(context.Background())
	defer stopCleanup()
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			ctx, cancel := context.WithTimeout(cleanupCtx, 30*time.Second)
			if err := profiles.CleanupFiles(ctx, imageStorage); err != nil && cleanupCtx.Err() == nil {
				log.Printf("storage cleanup failed: %v", err)
			}
			cancel()
			select {
			case <-cleanupCtx.Done():
				return
			case <-ticker.C:
			}
		}
	}()

	liveStore, err := postgres.NewLiveStore(startupCtx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("live database connection failed: %v", err)
	}
	defer liveStore.Close()
	go liveStore.Run(cleanupCtx)
	liveService := service.NewLive(notes, liveStore)

	var localAdmin *httpadapter.LocalAdmin
	if local != nil {
		settings, serr := postgres.NewSettingsRepository(startupCtx, cfg.DatabaseURL)
		if serr != nil {
			log.Fatalf("settings database connection failed: %v", serr)
		}
		defer settings.Close()
		adminService := service.NewAdmin(localUsers, local, sessions, profiles, settings, service.AdminConfig{
			RegistrationDefault: cfg.AuthRegistration,
			RegistrationLocked:  cfg.AuthRegistrationFixed,
		})
		auditRepo, auerr := postgres.NewAuditRepository(startupCtx, cfg.DatabaseURL)
		if auerr != nil {
			log.Fatalf("audit database connection failed: %v", auerr)
		}
		defer auditRepo.Close()
		audit := service.NewAudit(auditRepo)
		adminService.SetAudit(audit)
		authService.SetRegistrationPolicy(adminService.RegistrationEnabled)
		setupToken := ""
		if count, cerr := localUsers.Count(startupCtx); cerr != nil {
			log.Fatalf("user count failed: %v", cerr)
		} else if count == 0 {
			setupToken = newSetupToken()
			log.Printf("Paper has no account yet. Open %s and create the administrator with this setup token: %s", cfg.AuthPublicURL, setupToken)
		}
		setupService := service.NewSetup(localUsers, local, setupToken)
		setupService.SetAudit(audit)
		authService.SetSetupCheck(func(ctx context.Context) bool {
			required, _ := setupService.Required(ctx)
			return required
		})
		box, berr := service.NewSecretBox(cfg.AuthSecret)
		if berr != nil {
			log.Fatalf("secret box failed: %v", berr)
		}
		federationRepo, ferr := postgres.NewFederationRepository(startupCtx, cfg.DatabaseURL)
		if ferr != nil {
			log.Fatalf("provider database connection failed: %v", ferr)
		}
		defer federationRepo.Close()
		federation := service.NewFederation(federationRepo, federationRepo, localUsers, authadapter.NewOIDCConnector(), box, cfg.AuthRedirectURL)
		adminService.SetDirectory(federationRepo)
		federation.SetAudit(audit)
		authService.SetFederation(federation)
		if cfg.AuthJWTHeader != "" {
			if cfg.AuthJWTJWKSURL == "" || cfg.AuthJWTIssuer == "" || cfg.AuthJWTAudience == "" {
				log.Fatal("AUTH_JWT_JWKS_URL, AUTH_JWT_ISSUER and AUTH_JWT_AUDIENCE are required when AUTH_JWT_HEADER is set")
			}
			authService.SetTrustedProxy(service.NewTrustedProxy(authadapter.NewAssertion(authadapter.AssertionConfig{
				JWKSURL: cfg.AuthJWTJWKSURL, Issuer: cfg.AuthJWTIssuer, Audience: cfg.AuthJWTAudience,
				EmailClaim: cfg.AuthJWTEmailClaim, EmailDomain: cfg.AuthJWTEmailDomain,
				NameClaim: cfg.AuthJWTNameClaim, RolesClaim: cfg.AuthJWTRolesClaim,
			}), localUsers, service.TrustedProxyConfig{
				AdminRoles: cfg.AuthJWTAdminRoles, AutoCreate: cfg.AuthJWTAutoCreate, AllowedDomains: cfg.AuthJWTAllowedDomains,
			}))
		}
		invitationRepo, ierr := postgres.NewInvitationRepository(startupCtx, cfg.DatabaseURL)
		if ierr != nil {
			log.Fatalf("invitation database connection failed: %v", ierr)
		}
		defer invitationRepo.Close()
		localAdmin = &httpadapter.LocalAdmin{
			Admin: adminService, Setup: setupService, Providers: federation,
			Invitations: service.NewInvitations(invitationRepo, localUsers, local),
		}
	}

	router := httpadapter.NewRouter(noteService, imageService, authService, profileService, liveService, linkpreview.New(), httpadapter.AuthHTTPConfig{
		CookieSecure: cfg.AuthCookieSecure,
		AIEnabled:    aiEnabled,
		ProxyHeader:  cfg.AuthJWTHeader,
	}, httpadapter.RateLimitConfig{
		Enabled:       cfg.RateLimitEnabled,
		TrustProxy:    cfg.TrustProxy,
		AuthPerMinute: cfg.RateLimitAuthPerMinute,
		AuthBurst:     cfg.RateLimitAuthBurst,
		AIPerMinute:   cfg.RateLimitAIPerMinute,
		AIBurst:       cfg.RateLimitAIBurst,
		APIPerMinute:  cfg.RateLimitAPIPerMinute,
		APIBurst:      cfg.RateLimitAPIBurst,
	}, cfg.AllowedOrigins, localAdmin)
	server := httpadapter.NewServer(cfg.Addr(), router, cfg.AITimeout+30*time.Second)

	go func() {
		log.Printf("Paper API listening on %s", cfg.Addr())
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, stdhttp.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	log.Println("shutting down...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		log.Printf("unclean shutdown: %v", err)
	}
}

const (
	noteRetention = 30 * 24 * time.Hour
	purgeInterval = 6 * time.Hour
	purgeTimeout  = 30 * time.Second
)

func purgeExpiredNotesPeriodically(notes port.NoteRepository, images port.ImageStorage) {
	ticker := time.NewTicker(purgeInterval)
	defer ticker.Stop()
	for range ticker.C {
		ctx, cancel := context.WithTimeout(context.Background(), purgeTimeout)
		purged, err := notes.PurgeExpired(ctx, noteRetention)
		cancel()
		if err != nil {
			log.Printf("purge expired notes failed: %v", err)
			continue
		}
		for _, image := range purged {
			deleteCtx, cancel := context.WithTimeout(context.Background(), purgeTimeout)
			if err := images.Delete(deleteCtx, image.StorageKey); err != nil {
				log.Printf("purge expired note image %q failed: %v", image.ID, err)
			}
			cancel()
		}
	}
}

func newSetupToken() string {
	value := make([]byte, 12)
	if _, err := rand.Read(value); err != nil {
		log.Fatalf("setup token generation failed: %v", err)
	}
	return hex.EncodeToString(value)
}

// runAdminCommand runs the maintenance commands: `paper admin recover <email>`
// is the way back in when every administrator is locked out.
func runAdminCommand(cfg config.Config, args []string) int {
	if cfg.AuthProvider != "local" {
		fmt.Fprintln(os.Stderr, "admin commands need AUTH_PROVIDER=local")
		return 2
	}
	if len(args) != 2 || args[0] != "recover" {
		fmt.Fprintln(os.Stderr, "usage: paper admin recover <email>")
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	users, err := postgres.NewUserRepository(ctx, cfg.DatabaseURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "database connection failed: %v\n", err)
		return 1
	}
	defer users.Close()
	sessions, err := postgres.NewSessionRepository(ctx, cfg.DatabaseURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "database connection failed: %v\n", err)
		return 1
	}
	defer sessions.Close()
	auditRepo, err := postgres.NewAuditRepository(ctx, cfg.DatabaseURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "database connection failed: %v\n", err)
		return 1
	}
	defer auditRepo.Close()
	password := newSetupToken()
	if err := recoverAccess(ctx, authadapter.NewLocal(users), sessions, service.NewAudit(auditRepo), args[1], password); err != nil {
		fmt.Fprintf(os.Stderr, "recover failed: %v\n", err)
		return 1
	}
	fmt.Printf("%s is an enabled administrator again, signed out everywhere.\nNew password: %s\nChange it after signing in.\n", args[1], password)
	return 0
}
