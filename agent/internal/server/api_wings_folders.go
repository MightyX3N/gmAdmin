package server

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"
)

// Folders for game servers (Wings) on this machine: the host's shared folders and the servers'
// temporary folders. Wings gives a server only folders under the places it is allowed to mount, and
// checks that nothing above them can be changed by the user servers run as; gmAdmin runs Wings inside
// its own container, where the machine's network folders aren't there. So each shared folder a server
// may get is put (bound) at /var/lib/pelican/shared/<name>, a place Wings sees and Docker mounts from,
// read-only when the host shares it read-only. The binds are made again after the machine restarts.

const (
	wingsSharedDir = "/var/lib/pelican/shared"
	wingsTempDir   = "/var/lib/pelican/temp"
	wingsSharedKey = "wings.shared"
)

var wingsNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

type wingsShared struct {
	Root     string `json:"root"`
	Path     string `json:"path"`
	ReadOnly bool   `json:"readOnly"`
}

func (s *Server) wingsSharedList() map[string]wingsShared {
	out := map[string]wingsShared{}
	_ = json.Unmarshal([]byte(s.C.Setting(wingsSharedKey)), &out)
	return out
}

// mountedAt tells whether something is mounted at p.
func mountedAt(p string) bool {
	f, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) > 4 && strings.ReplaceAll(fields[4], `\040`, " ") == p {
			return true
		}
	}
	return false
}

// rootDir makes a directory owned by root that only root can change (what Wings asks of the places above a mount).
func rootDir(p string) error {
	if err := os.MkdirAll(p, 0o755); err != nil {
		return err
	}
	if err := os.Chown(p, 0, 0); err != nil {
		return err
	}
	return os.Chmod(p, 0o755)
}

// bindShared puts one shared folder where Wings can give it to servers.
func (s *Server) bindShared(name string, sh wingsShared) error {
	real, err := s.Store.Resolve(sh.Root, sh.Path)
	if err != nil {
		return err
	}
	if !s.Store.RootConnected(sh.Root) {
		return errors.New("That folder's network folder isn't connected right now.")
	}
	if st, err := os.Stat(real); err != nil || !st.IsDir() {
		return errors.New("That folder isn't there.")
	}
	target := filepath.Join(wingsSharedDir, name)
	for _, d := range []string{filepath.Dir(wingsSharedDir), wingsSharedDir} {
		if err := rootDir(d); err != nil {
			return err
		}
	}
	if mountedAt(target) {
		_ = syscall.Unmount(target, syscall.MNT_DETACH)
	}
	if err := rootDir(target); err != nil {
		return err
	}
	if err := syscall.Mount(real, target, "", syscall.MS_BIND, ""); err != nil {
		return fmt.Errorf("Couldn't give the folder to game servers: %v", err)
	}
	if sh.ReadOnly {
		if err := syscall.Mount("", target, "", syscall.MS_BIND|syscall.MS_REMOUNT|syscall.MS_RDONLY, ""); err != nil {
			_ = syscall.Unmount(target, syscall.MNT_DETACH)
			return fmt.Errorf("Couldn't make the folder read-only: %v", err)
		}
	}
	return nil
}

// PUT /api/wings/shared/{name} {root, path, readOnly}
func (s *Server) wingsSharedPut(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !wingsNameRe.MatchString(name) {
		fail(w, 400, "Invalid name.")
		return
	}
	var in wingsShared
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if err := s.bindShared(name, in); err != nil {
		failErr(w, err)
		return
	}
	list := s.wingsSharedList()
	list[name] = in
	b, _ := json.Marshal(list)
	_ = s.C.SetSetting(wingsSharedKey, string(b))
	ok(w, map[string]string{"path": filepath.Join(wingsSharedDir, name)})
}

// DELETE /api/wings/shared/{name}
func (s *Server) wingsSharedDelete(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !wingsNameRe.MatchString(name) {
		fail(w, 400, "Invalid name.")
		return
	}
	target := filepath.Join(wingsSharedDir, name)
	if mountedAt(target) {
		if err := syscall.Unmount(target, syscall.MNT_DETACH); err != nil {
			failErr(w, err)
			return
		}
	}
	_ = os.Remove(target)
	list := s.wingsSharedList()
	delete(list, name)
	b, _ := json.Marshal(list)
	_ = s.C.SetSetting(wingsSharedKey, string(b))
	ok(w, map[string]bool{"ok": true})
}

// keepWingsShared makes the binds again when they are missing (after a restart, or once a network folder is back).
func (s *Server) keepWingsShared(ctx context.Context) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	for {
		list := s.wingsSharedList()
		names := make([]string, 0, len(list))
		for n := range list {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			if mountedAt(filepath.Join(wingsSharedDir, n)) {
				continue
			}
			if err := s.bindShared(n, list[n]); err != nil {
				log.Printf("shared folder %s for game servers: %v", n, err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

var uuidRe = regexp.MustCompile(`^[0-9a-f-]{36}$`)

// POST /api/wings/temp {uuid, keys, uid, gid, clear}: a server's temporary folders, made (and emptied)
func (s *Server) wingsTemp(w http.ResponseWriter, r *http.Request) {
	var in struct {
		UUID  string   `json:"uuid"`
		Keys  []string `json:"keys"`
		UID   int      `json:"uid"`
		GID   int      `json:"gid"`
		Clear bool     `json:"clear"`
	}
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	if !uuidRe.MatchString(in.UUID) || in.UID <= 0 || in.GID <= 0 {
		fail(w, 400, "Invalid server.")
		return
	}
	for _, d := range []string{filepath.Dir(wingsTempDir), wingsTempDir, filepath.Join(wingsTempDir, in.UUID)} {
		if err := rootDir(d); err != nil {
			failErr(w, err)
			return
		}
	}
	for _, k := range in.Keys {
		if !wingsNameRe.MatchString(strings.ToLower(k)) || strings.ToLower(k) != k {
			fail(w, 400, "Invalid folder.")
			return
		}
		dir := filepath.Join(wingsTempDir, in.UUID, k)
		if in.Clear {
			_ = os.RemoveAll(dir)
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			failErr(w, err)
			return
		}
		if err := os.Chown(dir, in.UID, in.GID); err != nil {
			failErr(w, err)
			return
		}
		// the user a node's servers run as isn't always known here: anyone may write in it (only what is
		// above it has to be root's)
		_ = os.Chmod(dir, 0o777)
	}
	ok(w, map[string]bool{"ok": true})
}

// DELETE /api/wings/temp/{uuid}: a removed server's temporary folders
func (s *Server) wingsTempDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("uuid")
	if !uuidRe.MatchString(id) {
		fail(w, 400, "Invalid server.")
		return
	}
	_ = os.RemoveAll(filepath.Join(wingsTempDir, id))
	ok(w, map[string]bool{"ok": true})
}

// sharedPath is a file or folder inside a shared folder, never outside it.
func (s *Server) sharedPath(root, base, rel string) (string, error) {
	top, err := s.Store.Resolve(root, base)
	if err != nil {
		return "", err
	}
	clean := strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(rel, "\\", "/")), "/")
	abs := filepath.Join(top, filepath.FromSlash(clean))
	realTop, err := filepath.EvalSymlinks(top)
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(abs); err == nil && real != realTop && !strings.HasPrefix(real, realTop+string(filepath.Separator)) {
		return "", errOutside
	}
	return abs, nil
}

// GET /api/shared/files?root&path&dir: what is in a shared folder (read-only, for a server's Files page)
func (s *Server) sharedFiles(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	dir, err := s.sharedPath(q.Get("root"), q.Get("path"), q.Get("dir"))
	if err != nil {
		filesFail(w, err)
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		filesFail(w, err)
		return
	}
	out := []wingsStat{}
	for _, e := range entries {
		out = append(out, statOf(e.Name(), filepath.Join(dir, e.Name())))
	}
	ok(w, out)
}

// GET /api/shared/download?root&path&file: one file of a shared folder
func (s *Server) sharedDownload(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	abs, err := s.sharedPath(q.Get("root"), q.Get("path"), q.Get("file"))
	if err != nil {
		filesFail(w, err)
		return
	}
	f, err := os.Open(abs)
	if err != nil {
		filesFail(w, err)
		return
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || st.IsDir() {
		fail(w, 400, "That's a folder.")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filepath.Base(abs)))
	_, _ = io.Copy(w, f)
}
