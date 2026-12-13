package main

import (
	"context"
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
	}
	var authService *service.Auth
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
		local := authadapter.NewLocal(users)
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

	router := httpadapter.NewRouter(noteService, imageService, authService, profileService, liveService, linkpreview.New(), httpadapter.AuthHTTPConfig{
		CookieSecure: cfg.AuthCookieSecure,
		AIEnabled:    aiEnabled,
	}, httpadapter.RateLimitConfig{
		Enabled:       cfg.RateLimitEnabled,
		TrustProxy:    cfg.TrustProxy,
		AuthPerMinute: cfg.RateLimitAuthPerMinute,
		AuthBurst:     cfg.RateLimitAuthBurst,
		AIPerMinute:   cfg.RateLimitAIPerMinute,
		AIBurst:       cfg.RateLimitAIBurst,
		APIPerMinute:  cfg.RateLimitAPIPerMinute,
		APIBurst:      cfg.RateLimitAPIBurst,
	}, cfg.AllowedOrigins)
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
