// Package server is gmAdmin's web server: the JSON API and the desktop web UI.
package server

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/MightyX3N/gmAdmin/agent/internal/apps"
	"github.com/MightyX3N/gmAdmin/agent/internal/auth"
	"github.com/MightyX3N/gmAdmin/agent/internal/core"
	"github.com/MightyX3N/gmAdmin/agent/internal/playit"
	"github.com/MightyX3N/gmAdmin/agent/internal/storage"
)

type Server struct {
	C       *core.Core
	Auth    *auth.Auth
	Cat     *apps.Catalog
	Apps    *apps.Manager
	Store   *storage.Storage
	Playit  *playit.Playit
	sys     *sysStats
	tickets sync.Map // setup tickets after the setup code was entered

	goneMu   sync.Mutex
	gone     map[string]int // tunnels playit no longer lists: how often in a row
	goneSeen time.Time
}

const cookieName = "gmadmin_agent_session"

type ctxKey int

const userKey ctxKey = 1

func New(c *core.Core, a *auth.Auth, cat *apps.Catalog, m *apps.Manager, st *storage.Storage, p *playit.Playit) *Server {
	s := &Server{C: c, Auth: a, Cat: cat, Apps: m, Store: st, Playit: p, sys: newSysStats()}
	m.Tunnels = &appTunnels{s: s}
	return s
}

// --- helpers ---------------------------------------------------------------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func ok(w http.ResponseWriter, v any) { writeJSON(w, 200, v) }

func fail(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func failErr(w http.ResponseWriter, err error) {
	fail(w, 400, err.Error())
}

func readJSON(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	if err := dec.Decode(v); err != nil {
		return errors.New("The request wasn't understood.")
	}
	return nil
}

func userOf(r *http.Request) *auth.User {
	u, _ := r.Context().Value(userKey).(*auth.User)
	return u
}

func pathInt(r *http.Request, name string) int64 {
	n, _ := strconv.ParseInt(r.PathValue(name), 10, 64)
	return n
}

// sameOrigin blocks cross-site form posts to the API.
func sameOrigin(r *http.Request) bool {
	if r.Method == "GET" || r.Method == "HEAD" {
		return true
	}
	o := r.Header.Get("Origin")
	if o == "" {
		return strings.HasPrefix(r.Header.Get("Content-Type"), "application/json")
	}
	u, err := url.Parse(o)
	return err == nil && u.Host == r.Host
}

// --- middleware ------------------------------------------------------------

type handler func(w http.ResponseWriter, r *http.Request)

// signedIn requires gmAdmin's token (the agent is only spoken to by gmAdmin, which checks who may do what),
// acting as the agent's owner account.
func (s *Server) signedIn(h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if tok, okTok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); okTok {
			want := AgentToken()
			if want == "" || subtle.ConstantTimeCompare([]byte(tok), []byte(want)) != 1 {
				fail(w, 401, "Wrong agent token.")
				return
			}
			u, err := s.agentUser()
			if err != nil {
				fail(w, 500, err.Error())
				return
			}
			h(w, r.WithContext(context.WithValue(r.Context(), userKey, u)))
			return
		}
		if !sameOrigin(r) {
			fail(w, 403, "Blocked a request from another website.")
			return
		}
		c, err := r.Cookie(cookieName)
		if err != nil {
			fail(w, 401, "Please sign in.")
			return
		}
		u, err := s.Auth.Session(c.Value)
		if err != nil {
			fail(w, 401, "Please sign in again.")
			return
		}
		h(w, r.WithContext(context.WithValue(r.Context(), userKey, u)))
	}
}

// need requires a global permission.
func (s *Server) need(perm string, h handler) http.HandlerFunc {
	return s.signedIn(func(w http.ResponseWriter, r *http.Request) {
		if !userOf(r).Can(perm) {
			fail(w, 403, "You don't have permission to do that.")
			return
		}
		h(w, r)
	})
}

// needApp requires a permission on the app in the {id} path segment.
func (s *Server) needApp(perm string, h handler) http.HandlerFunc {
	return s.signedIn(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if _, err := s.Apps.Get(id); err != nil {
			fail(w, 404, "App not found.")
			return
		}
		if !s.Auth.CanApp(userOf(r), id, perm) {
			fail(w, 403, "You don't have permission to do that.")
			return
		}
		h(w, r)
	})
}

func (s *Server) log(r *http.Request, action, target, appID string, success bool, detail string) {
	name := "system"
	if u := userOf(r); u != nil {
		name = u.Username
	}
	s.C.Log(name, action, target, appID, success, detail)
}

// AgentToken is the secret gmAdmin sends (GMADMIN_AGENT_TOKEN, or the file GMADMIN_AGENT_TOKEN_FILE,
// /etc/gmadmin/agent.token by default). Made on first start when there is none.
func AgentToken() string {
	if t := strings.TrimSpace(os.Getenv("GMADMIN_AGENT_TOKEN")); t != "" {
		return t
	}
	path := os.Getenv("GMADMIN_AGENT_TOKEN_FILE")
	if path == "" {
		path = "/etc/gmadmin/agent.token"
	}
	if b, err := os.ReadFile(path); err == nil && len(strings.TrimSpace(string(b))) >= 32 {
		return strings.TrimSpace(string(b))
	}
	tok := core.RandomString(48)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return ""
	}
	if err := os.WriteFile(path, []byte(tok+"\n"), 0o600); err != nil {
		return ""
	}
	return tok
}

// agentUser is the owner account the agent acts as (made on first use)
func (s *Server) agentUser() (*auth.User, error) {
	if !s.Auth.SetupDone() {
		if _, err := s.Auth.CreateOwner("gmadmin", core.RandomString(32)); err != nil {
			return nil, err
		}
	}
	us, err := s.Auth.Users()
	if err != nil {
		return nil, err
	}
	for _, u := range us {
		if u.IsOwner {
			return u, nil
		}
	}
	return nil, errors.New("The agent has no owner account.")
}

// --- routes ----------------------------------------------------------------

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// before sign-in
	mux.HandleFunc("GET /api/state", s.state)
	mux.HandleFunc("POST /api/setup/code", s.setupCode)
	mux.HandleFunc("POST /api/setup/owner", s.setupOwner)
	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/logout", s.logout)

	// me
	mux.HandleFunc("GET /api/me", s.signedIn(s.me))
	mux.HandleFunc("PUT /api/me/password", s.signedIn(s.changePassword))
	mux.HandleFunc("GET /api/me/sessions", s.signedIn(s.mySessions))
	mux.HandleFunc("DELETE /api/me/sessions/{sid}", s.signedIn(s.endSession))
	mux.HandleFunc("POST /api/me/totp", s.signedIn(s.totpBegin))
	mux.HandleFunc("PUT /api/me/totp", s.signedIn(s.totpEnable))
	mux.HandleFunc("DELETE /api/me/totp", s.signedIn(s.totpDisable))

	// desktop
	mux.HandleFunc("GET /api/desktop", s.signedIn(s.desktop))
	mux.HandleFunc("GET /api/appstats", s.signedIn(s.appStats))
	mux.HandleFunc("POST /api/system/power", s.need("system.manage", s.systemPower))
	mux.HandleFunc("GET /api/system", s.need("system.view", s.system))
	mux.HandleFunc("PUT /api/system/lan", s.need("system.manage", s.systemLAN))
	mux.HandleFunc("GET /api/activity", s.signedIn(s.activity))

	// store
	mux.HandleFunc("GET /api/store", s.signedIn(s.storeList))
	mux.HandleFunc("GET /api/store/{sid}", s.signedIn(s.storeApp))
	mux.HandleFunc("GET /api/icons/{sid}", s.signedIn(s.icon))
	mux.HandleFunc("POST /api/store/sync", s.need("store.repos", s.storeSync))

	// apps
	mux.HandleFunc("POST /api/apps", s.need("apps.install", s.install))
	mux.HandleFunc("GET /api/jobs/{jid}", s.signedIn(s.job))
	// moving an app to another machine (gmAdmin sends the export of one agent to the import of the other)
	mux.HandleFunc("GET /api/apps/{id}/export-size", s.need("system.manage", s.appExportSize))
	mux.HandleFunc("POST /api/apps/{id}/export", s.need("system.manage", s.appExport))
	mux.HandleFunc("POST /api/apps/import", s.need("system.manage", s.appImport))
	mux.HandleFunc("PUT /api/apps/{id}/account", s.need("system.manage", s.appAccount))
	mux.HandleFunc("POST /api/apps/{id}/exec", s.need("system.manage", s.appExec))
	// the app's database in Adminer (the Database button): what it is, the pages (through gmAdmin), and closing it
	mux.HandleFunc("GET /api/apps/{id}/database", s.needApp("app.settings", s.appDatabase))
	mux.HandleFunc("DELETE /api/apps/{id}/database", s.needApp("app.settings", s.appDatabaseClose))
	mux.HandleFunc("/api/apps/{id}/database/{rest...}", s.needApp("app.settings", s.appDatabasePages))
	mux.HandleFunc("POST /api/custom/check", s.need("apps.custom", s.customCheck))
	mux.HandleFunc("POST /api/custom", s.need("apps.custom", s.customInstall))
	mux.HandleFunc("GET /api/apps/{id}/compose", s.needApp("app.settings", s.customSource))
	mux.HandleFunc("PUT /api/apps/{id}/compose", s.needApp("app.settings", s.customEdit))
	mux.HandleFunc("GET /api/apps/{id}", s.needApp("app.view", s.appDetail))
	mux.HandleFunc("GET /api/apps/{id}/open", s.needApp("app.open", s.appOpen))
	mux.HandleFunc("POST /api/apps/{id}/start", s.needApp("app.power", s.appStart))
	mux.HandleFunc("POST /api/apps/{id}/stop", s.needApp("app.power", s.appStop))
	mux.HandleFunc("POST /api/apps/{id}/restart", s.needApp("app.power", s.appRestart))
	mux.HandleFunc("GET /api/apps/{id}/logs", s.needApp("app.settings", s.appLogs))
	mux.HandleFunc("PUT /api/apps/{id}/logs/keep", s.needApp("app.settings", s.appLogDays))
	mux.HandleFunc("PUT /api/apps/{id}/folders", s.needApp("app.settings", s.appFolder))
	mux.HandleFunc("PUT /api/apps/{id}/gpu", s.needApp("app.settings", s.appGPU))
	mux.HandleFunc("PUT /api/apps/{id}/lan", s.needApp("app.settings", s.appLAN))
	mux.HandleFunc("PUT /api/apps/{id}/limits", s.need("system.manage", s.appLimits))
	mux.HandleFunc("PUT /api/apps/{id}/share", s.needApp("app.share", s.appShare))
	mux.HandleFunc("PUT /api/apps/{id}/net", s.needApp("app.share", s.appNet))
	mux.HandleFunc("PUT /api/apps/{id}/main", s.need("system.manage", s.appMain))
	mux.HandleFunc("PUT /api/apps/{id}/ports", s.needApp("app.settings", s.appPorts))
	mux.HandleFunc("GET /api/ports/check", s.signedIn(s.portCheck))
	mux.HandleFunc("GET /api/docker/network", s.need("system.manage", s.dockerNetwork))
	mux.HandleFunc("POST /api/ports/taken", s.need("system.manage", s.portsTaken))
	mux.HandleFunc("GET /api/ips", s.need("system.manage", s.machineIPs))
	mux.HandleFunc("GET /api/sharing/secure", s.need("system.manage", s.secureFor))
	mux.HandleFunc("POST /api/apps/{id}/update", s.needApp("app.update", s.appUpdate))
	mux.HandleFunc("POST /api/apps/{id}/check", s.needApp("app.update", s.appCheck))
	mux.HandleFunc("PUT /api/apps/{id}/builds", s.needApp("app.update", s.appBuilds))
	mux.HandleFunc("POST /api/apps/check", s.signedIn(s.appsCheck))
	mux.HandleFunc("POST /api/apps/{id}/undo", s.needApp("app.update", s.appUndo))
	mux.HandleFunc("DELETE /api/apps/{id}/undo", s.needApp("app.update", s.appDropUndo))
	mux.HandleFunc("GET /api/apps/{id}/access", s.needApp("app.access", s.appAccess))
	mux.HandleFunc("PUT /api/apps/{id}/access", s.needApp("app.access", s.appSetAccess))
	mux.HandleFunc("DELETE /api/apps/{id}", s.needApp("app.remove", s.appRemove))
	mux.HandleFunc("GET /api/apps/{id}/backups", s.needApp("app.backups", s.appBackups))
	mux.HandleFunc("POST /api/apps/{id}/backups", s.needApp("app.backups", s.appBackupMake))
	mux.HandleFunc("PUT /api/apps/{id}/backups/auto", s.needApp("app.backups", s.appBackupAuto))
	mux.HandleFunc("POST /api/apps/{id}/backups/{file}/restore", s.needApp("app.backups", s.appBackupRestore))
	mux.HandleFunc("DELETE /api/apps/{id}/backups/{file}", s.needApp("app.backups", s.appBackupDelete))
	mux.HandleFunc("GET /api/apps/{id}/backups/{file}/download", s.needApp("app.backups", s.appBackupDownload))
	mux.HandleFunc("GET /api/apps/{id}/files/list-directory", s.needApp("app.settings", s.filesList))
	mux.HandleFunc("GET /api/apps/{id}/files/contents", s.needApp("app.settings", s.filesContents))
	mux.HandleFunc("POST /api/apps/{id}/files/write", s.needApp("app.settings", s.filesWrite))
	mux.HandleFunc("POST /api/apps/{id}/files/create-directory", s.needApp("app.settings", s.filesMkdir))
	mux.HandleFunc("PUT /api/apps/{id}/files/rename", s.needApp("app.settings", s.filesRename))
	mux.HandleFunc("POST /api/apps/{id}/files/delete", s.needApp("app.settings", s.filesDelete))
	mux.HandleFunc("POST /api/apps/{id}/files/compress", s.needApp("app.settings", s.filesCompress))
	mux.HandleFunc("POST /api/apps/{id}/files/decompress", s.needApp("app.settings", s.filesDecompress))
	mux.HandleFunc("PUT /api/storage/files-nas", s.need("storage.manage", s.filesNAS))

	// backups
	mux.HandleFunc("GET /api/backups", s.need("backups.manage", s.backupsInfo))
	mux.HandleFunc("PUT /api/backups", s.need("backups.manage", s.backupsPlan))
	mux.HandleFunc("POST /api/backups/run", s.need("backups.manage", s.backupsRun))
	mux.HandleFunc("POST /api/backups/{app}/{file}/install", s.need("backups.manage", s.backupsPutBack))
	mux.HandleFunc("DELETE /api/backups/{app}/{file}", s.need("backups.manage", s.backupsDelete))

	// storage
	mux.HandleFunc("GET /api/storage", s.signedIn(s.storageInfo))
	mux.HandleFunc("POST /api/storage/discover", s.need("storage.manage", s.discover))
	mux.HandleFunc("POST /api/storage/list", s.need("storage.manage", s.listShares))
	mux.HandleFunc("POST /api/storage/shares", s.need("storage.manage", s.addShare))
	mux.HandleFunc("DELETE /api/storage/shares/{sid}", s.need("storage.manage", s.removeShare))
	mux.HandleFunc("POST /api/storage/shares/{sid}/reconnect", s.need("storage.manage", s.reconnectShare))
	mux.HandleFunc("PUT /api/storage/shares/{sid}/login", s.need("storage.manage", s.shareLogin))
	mux.HandleFunc("GET /api/folders/roots", s.signedIn(s.folderRoots))
	mux.HandleFunc("GET /api/folders", s.signedIn(s.folders))
	mux.HandleFunc("POST /api/folders", s.signedIn(s.makeFolder))
	// folders for game servers (Wings): shared folders, temporary folders, and what is in a shared folder
	mux.HandleFunc("PUT /api/wings/shared/{name}", s.need("system.manage", s.wingsSharedPut))
	mux.HandleFunc("DELETE /api/wings/shared/{name}", s.need("system.manage", s.wingsSharedDelete))
	mux.HandleFunc("POST /api/wings/temp", s.need("system.manage", s.wingsTemp))
	mux.HandleFunc("DELETE /api/wings/temp/{uuid}", s.need("system.manage", s.wingsTempDelete))
	mux.HandleFunc("GET /api/shared/files", s.need("system.manage", s.sharedFiles))
	mux.HandleFunc("GET /api/shared/download", s.need("system.manage", s.sharedDownload))

	// sharing (playit)
	mux.HandleFunc("GET /api/sharing", s.signedIn(s.sharing))
	mux.HandleFunc("POST /api/sharing/claim", s.need("playit.account", s.claimStart))
	mux.HandleFunc("GET /api/sharing/claim", s.need("playit.account", s.claimPoll))
	mux.HandleFunc("POST /api/sharing/key", s.need("playit.account", s.claimKey))
	mux.HandleFunc("DELETE /api/sharing", s.need("playit.account", s.unlink))
	mux.HandleFunc("PUT /api/sharing/remote", s.need("system.manage", s.setRemote))
	mux.HandleFunc("POST /api/sharing/refresh", s.signedIn(s.sharingRefresh))
	mux.HandleFunc("POST /api/sharing/ports", s.signedIn(s.sharePort))
	mux.HandleFunc("DELETE /api/sharing/tunnels/{tid}", s.signedIn(s.removeTunnel))
	mux.HandleFunc("GET /api/router", s.signedIn(s.routerInfo))
	mux.HandleFunc("GET /api/zeroos", s.need("system.manage", s.zeroosInfo))
	mux.HandleFunc("POST /api/zeroos/apps/{id}", s.need("system.manage", s.zeroosTakeOver))
	mux.HandleFunc("GET /api/zeroos/backups", s.need("system.manage", s.zeroosBackups))
	mux.HandleFunc("POST /api/zeroos/backups/{app}/{file}/install", s.need("system.manage", s.zeroosBackupInstall))
	mux.HandleFunc("POST /api/router/forwards", s.need("system.manage", s.routerForward))
	mux.HandleFunc("DELETE /api/router/forwards/{port}", s.need("system.manage", s.routerUnforward))

	// users & roles
	mux.HandleFunc("GET /api/perms", s.signedIn(s.permList))
	mux.HandleFunc("GET /api/users", s.need("users.manage", s.users))
	mux.HandleFunc("POST /api/users", s.need("users.manage", s.createUser))
	mux.HandleFunc("PUT /api/users/{uid}", s.need("users.manage", s.updateUser))
	mux.HandleFunc("DELETE /api/users/{uid}", s.need("users.manage", s.deleteUser))
	mux.HandleFunc("PUT /api/users/{uid}/password", s.need("users.manage", s.resetUserPassword))
	mux.HandleFunc("GET /api/users/{uid}/apps", s.need("users.manage", s.userApps))
	mux.HandleFunc("PUT /api/users/{uid}/apps", s.need("users.manage", s.setUserApps))
	mux.HandleFunc("GET /api/roles", s.signedIn(s.roles))
	mux.HandleFunc("POST /api/roles", s.need("roles.manage", s.saveRole))
	mux.HandleFunc("PUT /api/roles/{rid}", s.need("roles.manage", s.saveRole))
	mux.HandleFunc("DELETE /api/roles/{rid}", s.need("roles.manage", s.deleteRole))

	// no web UI: gmAdmin is the UI
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fail(w, 404, "This is gmAdmin's agent: open gmAdmin instead.")
	})
	return securityHeaders(s.guardRemote(mux))
}

func securityHeaders(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		h.ServeHTTP(w, r)
	})
}

// Run serves the web UI until ctx ends, and keeps background jobs going.
func (s *Server) Run(ctx context.Context) error {
	if AgentToken() == "" {
		log.Printf("! The agent token couldn't be made (GMADMIN_AGENT_TOKEN_FILE): gmAdmin can't talk to this agent.")
	}
	srv := &http.Server{Addr: s.C.Cfg.Listen, Handler: s.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		sc, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(sc)
	}()
	go s.background(ctx)
	go s.Apps.RenewHostForwards(ctx)
	go func() { _ = s.Apps.SyncProxy() }()
	go s.serveSocket(ctx)
	// The encrypted port, for reaching gmAdmin from outside through playit.
	if s.C.Cfg.TLSListen == "" {
		// not used: gmAdmin itself is what people open
	} else if cert, err := s.certificate(); err != nil {
		log.Printf("encrypted port not started: %v", err)
	} else if tln, err := tls.Listen("tcp", s.C.Cfg.TLSListen, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}); err != nil {
		log.Printf("encrypted port not started: %v", err)
	} else {
		tsrv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 10 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
		go func() { <-ctx.Done(); _ = tsrv.Close() }()
		go func() { _ = tsrv.Serve(tln) }()
	}
	ln, err := net.Listen("tcp", s.C.Cfg.Listen)
	if err != nil {
		return err
	}
	log.Printf("gmadmin-agent %s is running on %s.", core.Version, s.C.Cfg.Listen)
	err = srv.Serve(ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// background: NAS reconnects, keeping apps in step with the NAS, store sync, tunnel addresses.
func (s *Server) background(ctx context.Context) {
	s.Apps.Recover()
	s.migrateSharing()
	go s.Apps.KeepForwards()
	go s.Store.KeepConnected(ctx, s.Apps.NASBack)
	go s.keepWingsShared(ctx)
	go s.Apps.KeepDiscovery()
	go s.Apps.KeepLAN()
	go s.Apps.KeepLogs(ctx)
	go func() {
		s.Playit.EnsureAgent()
		s.Playit.Refresh()
	}()
	go func() {
		// Keep trying until the store has its catalog (the network may not be up yet at boot).
		for wait := 5 * time.Second; !s.Cat.Downloaded(); {
			err := s.Cat.Sync()
			if err == nil {
				break
			}
			log.Printf("store: %v (trying again in %s)", err, wait)
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
			if wait < 10*time.Minute {
				wait *= 2
			}
		}
	}()
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	n := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			n++
			if n%4 == 0 {
				apps.StopIdleAdminers()
				s.Apps.BackupTick()
				s.Playit.Refresh()
				s.refreshTunnelAddresses()
			}
			if n%(4*60) == 0 {
				s.Apps.ExpireUndo()
			}
			if n == 8 || n%(4*60) == 0 {
				go core.SettingsBackupIfDue(s.C.Cfg) // a copy of gmAdmin's own settings, daily
			}
			if n == 8 || n%(4*60*24) == 0 {
				go s.Apps.CheckBuilds() // two minutes after starting, then daily
			}
			if n%(4*60*24) == 0 {
				_ = s.Cat.Sync()
			}
		}
	}
}

// WebAddresses lists how to reach the web UI.
func (s *Server) WebAddresses() []string {
	_, port, _ := net.SplitHostPort(s.C.Cfg.Listen)
	suffix := ""
	if port != "80" && port != "" {
		suffix = ":" + port
	}
	host, _ := os.Hostname()
	out := []string{}
	if host != "" {
		out = append(out, "http://"+host+".local"+suffix)
	}
	out = append(out, "http://"+apps.HostIP()+suffix)
	return out
}
