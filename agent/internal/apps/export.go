package apps

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Moving an app to another machine.
//
// The old machine's agent sends one archive (Export): what the app is (its row:
// store app, name, port, settings and folders), its recipe, its own data, and
// its folders on this machine ("local"). The new machine's agent takes it
// (Import), puts everything where it belongs there and starts the app, with
// the same id. gmAdmin then removes it from the old machine.
//
// An app with a folder on a network folder, or one taken over from ZeroOS,
// can't move: those belong to its machine.

// moveInfo is what an archive says about the app.
type moveInfo struct {
	ID       string            `json:"id"`
	StoreID  string            `json:"storeId"`
	Catalog  string            `json:"catalog"`
	Name     string            `json:"name"`
	Port     int               `json:"port"`
	Settings AppSettings       `json:"settings"`
	Folders  map[string]Picked `json:"folders"`
	Local    map[string]string `json:"local"` // folder key -> its name in the archive (local/<n>)
}

func (m *Manager) canMove(a *App) error {
	if a.Settings.Project != "" {
		return errors.New("This app was taken over from ZeroOS on its machine: it can't move.")
	}
	for _, p := range a.Folders {
		if p.Root != "local" {
			return errors.New("This app keeps files on a network folder of its machine: it can't move.")
		}
	}
	return canBackUp(a)
}

// ExportSize is about how much an export sends: its data and its local folders.
func (m *Manager) ExportSize(id string) (int64, error) {
	a, err := m.Get(id)
	if err != nil {
		return 0, err
	}
	n := dirSize(filepath.Join(m.appDir(id), "data")) + dirSize(m.recipeDir(id))
	for _, p := range a.Folders {
		if real, err := m.st.Resolve(p.Root, p.Path); err == nil {
			n += dirSize(real)
		}
	}
	return n, nil
}

// Export stops the app and writes it to w as one .tar.gz. It stays stopped; the
// caller starts it again if the move doesn't happen.
func (m *Manager) Export(id string, w io.Writer) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	if err := m.canMove(a); err != nil {
		return err
	}
	if !m.lock(id) {
		return ErrBusy
	}
	defer m.unlock(id)
	if err := m.ensureRecipe(a); err != nil {
		return errors.New("The app's recipe is missing.")
	}
	appDir := m.appDir(id)
	if _, err := os.Stat(filepath.Join(appDir, "docker-compose.yml")); err == nil {
		if err := m.compose(id, nil, "stop"); err != nil {
			return errors.New("Couldn't stop the app, so it wasn't moved.")
		}
		_ = m.hook(id, "stop", nil)
	}
	m.setState(id, "stopped")
	info := moveInfo{ID: a.ID, StoreID: a.StoreID, Catalog: a.Catalog, Name: a.Name, Port: a.Port, Settings: a.Settings, Folders: a.Folders, Local: map[string]string{}}
	type tree struct{ src, name string }
	trees := []tree{{m.recipeDir(id), "recipe"}, {filepath.Join(appDir, "data"), "data"}}
	i := 0
	for key, p := range a.Folders {
		real, err := m.st.Resolve(p.Root, p.Path)
		if err != nil {
			return err
		}
		if dirExists(real) {
			name := fmt.Sprintf("local/%d", i)
			i++
			info.Local[key] = name
			trees = append(trees, tree{real, name})
		}
	}
	gz, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
	tw := tar.NewWriter(gz)
	desc, _ := json.Marshal(info)
	if err := tw.WriteHeader(&tar.Header{Name: "move.json", Mode: 0o600, Size: int64(len(desc)), Typeflag: tar.TypeReg}); err != nil {
		return err
	}
	if _, err := tw.Write(desc); err != nil {
		return err
	}
	for _, t := range trees {
		if err := addTree(tw, t.src, t.name); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}

// addTree writes a folder into a tar under a name, keeping owners, modes and links.
func addTree(tw *tar.Writer, src, name string) error {
	_ = os.MkdirAll(src, 0o755)
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // something removed while it is read
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(src, p)
		link := ""
		if info.Mode()&os.ModeSymlink != 0 {
			link, _ = os.Readlink(p)
		} else if !info.Mode().IsRegular() && !info.IsDir() {
			return nil // sockets, pipes and devices aren't data
		}
		h, err := tar.FileInfoHeader(info, link)
		if err != nil {
			return err
		}
		h.Name = filepath.ToSlash(filepath.Join(name, rel))
		if info.IsDir() {
			h.Name += "/"
		}
		if err := tw.WriteHeader(h); err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			_, err = io.CopyN(tw, f, h.Size)
			f.Close()
			if err != nil {
				return err
			}
		}
		return nil
	})
}

// Import takes an app sent by another machine's agent and installs it here:
// the archive is read now, the app is started by the job.
func (m *Manager) Import(r io.Reader, userID int64) (*Job, error) {
	tmp, err := os.MkdirTemp(m.c.Cfg.DataDir, "import-")
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(r)
	if err != nil {
		os.RemoveAll(tmp)
		return nil, errors.New("That isn't an app sent by gmAdmin.")
	}
	cmd := exec.Command("tar", "--numeric-owner", "-xpf", "-", "-C", tmp)
	cmd.Stdin = gz
	if out, err := cmd.CombinedOutput(); err != nil {
		os.RemoveAll(tmp)
		return nil, fmt.Errorf("The app couldn't be read: %s", strings.TrimSpace(string(out)))
	}
	var info moveInfo
	raw, err := os.ReadFile(filepath.Join(tmp, "move.json"))
	if err != nil || json.Unmarshal(raw, &info) != nil || !appIDRe.MatchString(info.ID) {
		os.RemoveAll(tmp)
		return nil, errors.New("That isn't an app sent by gmAdmin.")
	}
	id := info.ID
	if _, err := m.Get(id); err == nil {
		os.RemoveAll(tmp)
		return nil, errors.New(info.Name + " is on this machine already.")
	}
	// what belongs to the old machine starts fresh here
	s := info.Settings
	s.LAN, s.LastLAN, s.Undo, s.TunnelPorts, s.Off = nil, "", nil, nil, nil
	s.Desired = "running"
	port := info.Port
	if l, err := net.Listen("tcp", fmt.Sprintf(":%d", port)); err != nil || port <= 0 || m.portTaken(port, id) {
		if port, err = m.freePort(); err != nil {
			os.RemoveAll(tmp)
			return nil, err
		}
	} else {
		l.Close()
	}
	settings, _ := json.Marshal(s)
	fj, _ := json.Marshal(info.Folders)
	if _, err := m.c.DB.Exec(`INSERT INTO apps(id,store_id,catalog,name,port,state,settings,folders,installed_by,created) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		id, info.StoreID, info.Catalog, info.Name, port, "installing", string(settings), string(fj), userID, now().Unix()); err != nil {
		os.RemoveAll(tmp)
		return nil, err
	}
	m.lock(id)
	job := m.newJob(id)
	go func() {
		defer m.unlock(id)
		defer os.RemoveAll(tmp)
		fail := func(why string, err error) {
			if err != nil {
				job.log(err.Error())
			}
			m.setState(id, "failed")
			m.c.Log("system", "moving an app here failed", info.Name, id, false, why)
			job.finish(errors.New(why))
		}
		job.step("Putting its files in place")
		appDir := m.appDir(id)
		_ = os.RemoveAll(appDir)
		if err := os.MkdirAll(appDir, 0o755); err != nil {
			fail("Couldn't prepare the app's folder.", err)
			return
		}
		if err := os.Rename(filepath.Join(tmp, "data"), filepath.Join(appDir, "data")); err != nil {
			fail("Its data couldn't be put in place.", err)
			return
		}
		if err := copyRecipe(filepath.Join(tmp, "recipe"), m.recipeDir(id)); err != nil {
			fail("It came without its recipe.", err)
			return
		}
		for key, name := range info.Local {
			p, ok := info.Folders[key]
			if !ok {
				continue
			}
			real, err := m.st.Resolve(p.Root, p.Path)
			if err != nil {
				fail("One of its folders couldn't be made here.", err)
				return
			}
			_ = os.MkdirAll(filepath.Dir(real), 0o755)
			_ = os.RemoveAll(real)
			if err := os.Rename(filepath.Join(tmp, filepath.FromSlash(name)), real); err != nil {
				fail("One of its folders couldn't be put in place.", err)
				return
			}
		}
		if err := m.writeCompose(id, false); err != nil {
			fail("The app couldn't be prepared.", err)
			return
		}
		job.step("Downloading")
		if err := m.compose(id, job, "pull", "--ignore-pull-failures"); err != nil {
			if err2 := m.compose(id, job, "pull"); err2 != nil && !m.imagesPresent(id) {
				fail("Couldn't download the app. Check that this machine is online.", nil)
				return
			}
		}
		job.step("Starting")
		if err := m.compose(id, job, "up", "-d", "--remove-orphans"); err != nil {
			fail("The app didn't start. See the details below.", nil)
			return
		}
		m.setState(id, "running")
		m.c.Log("system", "moved here", info.Name, id, true, "")
		job.step("Done")
		job.finish(nil)
	}()
	return job, nil
}

// SetAccount gives an app the account it belongs to (its own root folder) and
// moves its own folders on this machine to new places in that account's folder
// (once, for apps made before accounts had folders of their own).
func (m *Manager) SetAccount(id, account string, folders map[string]Picked) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	if !m.lock(id) {
		return ErrBusy
	}
	running := a.Settings.Desired == "running"
	if _, err := os.Stat(filepath.Join(m.appDir(id), "docker-compose.yml")); err == nil && len(folders) > 0 {
		_ = m.compose(id, nil, "stop")
	}
	for key, to := range folders {
		from, ok := a.Folders[key]
		if !ok || from.Root != "local" || to.Root != "local" {
			continue
		}
		src, err1 := m.st.Resolve(from.Root, from.Path)
		dst, err2 := m.st.Resolve(to.Root, to.Path)
		if err1 != nil || err2 != nil {
			continue
		}
		if dirExists(dst) && src != dst {
			_ = os.Remove(dst) // an empty folder made in the new place already (a full one stays)
		}
		if dirExists(src) && !dirExists(dst) {
			_ = os.MkdirAll(filepath.Dir(dst), 0o755)
			if err := os.Rename(src, dst); err != nil {
				m.unlock(id)
				return fmt.Errorf("couldn't move %s: %v", from.Path, err)
			}
		}
		a.Folders[key] = to
	}
	a.Settings.Account = cleanAccount(account)
	m.saveSettings(a)
	m.unlock(id)
	if running {
		return m.Start(id)
	}
	return m.writeCompose(id, false)
}
