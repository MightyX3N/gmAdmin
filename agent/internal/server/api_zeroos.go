package server

import (
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"github.com/MightyX3N/gmAdmin/agent/internal/apps"
)

// Moving from ZeroOS: its apps on this machine, taken over in place, and apps
// brought back from ZeroOS's backups on the NAS.

func (s *Server) zeroosInfo(w http.ResponseWriter, r *http.Request) {
	ok(w, s.Apps.ZeroOS())
}

// shareFor is gmAdmin's NAS share that is the same as one of ZeroOS's, added when missing.
func (s *Server) shareFor(name, host, share, user, pass string) (int64, error) {
	list, _ := s.Store.Shares()
	for _, sh := range list {
		if sh.Host == host && sh.Share == share {
			return sh.ID, nil
		}
	}
	for _, sh := range list {
		if sh.Name == name { // the name is taken by another share
			name = name + " (ZeroOS)"
		}
	}
	sh, err := s.Store.AddShare(name, host, share, user, pass)
	if err != nil {
		return 0, err
	}
	return sh.ID, nil
}

// takeOverPlayit links gmAdmin to ZeroOS's playit account (when gmAdmin isn't linked yet).
func (s *Server) takeOverPlayit() error {
	if s.Playit.Linked() {
		return nil
	}
	secret, certs := apps.ZeroOSPlayit()
	if secret == "" {
		return nil
	}
	// HTTPS tunnels keep their certificates
	mine := filepath.Join(s.C.Cfg.DataDir, "playit")
	if _, err := os.Stat(mine); errors.Is(err, os.ErrNotExist) {
		if _, err := os.Stat(certs); err == nil {
			_ = exec.Command("cp", "-a", certs, mine).Run()
		}
	}
	apps.ZeroOSLetGoOfPlayit()
	return s.Playit.SetSecret(secret)
}

// takeOverBackups uses ZeroOS's backup schedule when gmAdmin has none yet.
func (s *Server) takeOverBackups() {
	if s.Apps.Plan().Set {
		return
	}
	share, path, when, hour, keep, found := apps.ZeroOSBackupPlan()
	if !found {
		return
	}
	root := "local"
	if name, host, sh, user, pass := share.Details(); host != "" {
		id, err := s.shareFor(name, host, sh, user, pass)
		if err != nil {
			return
		}
		root = "nas:" + itoa(id)
	}
	_ = s.Apps.SetPlan(root, path, when, hour, keep)
}

func (s *Server) zeroosTakeOver(w http.ResponseWriter, r *http.Request) {
	zid := r.PathValue("id")
	a, tunnels, err := s.Apps.TakeOverZeroOS(zid, userOf(r).ID, s.shareFor)
	if err != nil {
		s.log(r, "took over from ZeroOS", zid, zid, false, errText(err))
		failErr(w, err)
		return
	}
	if len(tunnels) > 0 || a.NetOf() == apps.NetPlayit {
		if err := s.takeOverPlayit(); err != nil {
			s.C.Log("system", "linking ZeroOS's playit account", "", a.ID, false, err.Error())
		}
	}
	for _, t := range tunnels {
		_, _ = s.C.DB.Exec(`INSERT INTO tunnels(kind,app_id,name,local_port,proto,playit_id,address,created_by,created) VALUES(?,?,?,?,?,?,?,?,?)`,
			t.Kind, a.ID, t.Name, t.Port, t.Proto, t.PlayitID, t.Address, userOf(r).ID, time.Now().Unix())
	}
	s.takeOverBackups()
	startErr := s.Apps.Start(a.ID)
	s.log(r, "took over from ZeroOS", a.Name, a.ID, true, errText(startErr))
	out := map[string]any{"ok": true, "appId": a.ID}
	if startErr != nil {
		out["problem"] = "It was taken over, but didn't start: " + startErr.Error()
	}
	ok(w, out)
}

// zeroosBackups lists the apps with backups in a folder (ZeroOS's backups on the NAS).
func (s *Server) zeroosBackups(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	dir, err := s.Store.Resolve(q.Get("root"), q.Get("path"))
	if err != nil {
		failErr(w, err)
		return
	}
	if !s.Store.RootConnected(q.Get("root")) {
		fail(w, 400, "That network folder isn't connected right now.")
		return
	}
	ok(w, map[string]any{"apps": apps.BackupsIn(dir)})
}

func (s *Server) zeroosBackupInstall(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	dir, err := s.Store.Resolve(q.Get("root"), q.Get("path"))
	if err != nil {
		failErr(w, err)
		return
	}
	job, err := s.Apps.InstallBackupFrom(dir, r.PathValue("app"), r.PathValue("file"), userOf(r).ID)
	s.log(r, "started bringing back from a ZeroOS backup", r.PathValue("app"), "", err == nil, errText(err))
	if err != nil {
		failErr(w, err)
		return
	}
	ok(w, map[string]string{"job": job.ID, "appId": job.AppID})
}
func itoa(n int64) string { return strconv.FormatInt(n, 10) }
