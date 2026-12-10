package apps

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/MightyX3N/gmAdmin/agent/internal/storage"
)

// Folders a recipe gives an app (readonly-folders, readwrite-folders, temp-folders in gmAdmin's recipes).
// Each one is a shared folder of the host (a folder on this machine or one of its network folders), a
// folder of the app's own (in its data folder, so it is backed up and its Files page can fill it), or a
// temporary folder that is emptied every time the app is started and is not backed up.

// AppMount is one such folder.
type AppMount struct {
	Key      string `json:"key"`             // its name in the recipe
	Label    string `json:"label"`           // what people see ("Films")
	Kind     string `json:"kind"`            // ro, rw or temp
	To       string `json:"to"`              // where the app sees it
	Root     string `json:"root,omitempty"`  // a shared folder: its place on this machine
	Path     string `json:"path,omitempty"`
	Shared   string `json:"shared,omitempty"` // the shared folder's name in gmAdmin
	ReadOnly bool   `json:"readOnly"`         // the app can only read it
}

var mountKeyRe = regexp.MustCompile(`^[A-Za-z0-9][\w-]{0,39}$`)

// cleanMounts checks the folders gmAdmin asks for.
func (m *Manager) cleanMounts(in []AppMount) ([]AppMount, error) {
	var out []AppMount
	seen := map[string]bool{}
	for _, mt := range in {
		if !mountKeyRe.MatchString(mt.Key) || seen[mt.Key] {
			return nil, fmt.Errorf("%q isn't a folder name.", mt.Key)
		}
		seen[mt.Key] = true
		to := path.Clean("/" + mt.To)
		if mt.To == "" || !strings.HasPrefix(mt.To, "/") || to == "/" || strings.Contains(mt.To, "..") {
			return nil, fmt.Errorf("The folder %q needs a place inside the app.", mt.Key)
		}
		mt.To = to
		switch mt.Kind {
		case "ro", "rw", "temp":
		default:
			return nil, fmt.Errorf("The folder %q isn't read-only, read and write or temporary.", mt.Key)
		}
		if mt.Kind == "ro" {
			mt.ReadOnly = true
		}
		if mt.Kind == "temp" {
			mt.Root, mt.Path, mt.Shared, mt.ReadOnly = "", "", "", false
		}
		if mt.Root != "" {
			if _, err := m.st.Resolve(mt.Root, mt.Path); err != nil {
				return nil, err
			}
		}
		if mt.Label == "" {
			mt.Label = mt.Key
		}
		out = append(out, mt)
	}
	return out, nil
}

// ownMountDir is where a folder of the app's own is kept: in its data folder.
func (m *Manager) ownMountDir(id, key string) string {
	return filepath.Join(m.appDir(id), "data", "folders", key)
}

// tempMountDir is where a temporary folder is kept: next to the data folder, so backups leave it out.
func (m *Manager) tempMountDir(id, key string) string {
	return filepath.Join(m.appDir(id), "temp", key)
}

// mountPaths turns an app's folders into paths on this machine, making its own and temporary ones.
func (m *Manager) mountPaths(a *App) ([]HostMount, error) {
	var out []HostMount
	for _, mt := range a.Settings.Mounts {
		var src string
		switch {
		case mt.Kind == "temp":
			src = m.tempMountDir(a.ID, mt.Key)
		case mt.Root != "":
			real, err := m.st.Resolve(mt.Root, mt.Path)
			if err != nil {
				return nil, err
			}
			if !m.st.RootConnected(mt.Root) {
				return nil, fmt.Errorf("The shared folder %s isn't connected right now.", mt.Label)
			}
			if _, err := os.Stat(real); err != nil {
				return nil, fmt.Errorf("The shared folder %s isn't there any more.", mt.Label)
			}
			src = real
		default:
			src = m.ownMountDir(a.ID, mt.Key)
		}
		if mt.Root == "" {
			if err := os.MkdirAll(src, 0o755); err != nil {
				return nil, err
			}
			_ = os.Chown(src, storage.AppUID, storage.AppGID)
		}
		out = append(out, HostMount{Src: src, Dst: mt.To, RO: mt.ReadOnly})
	}
	return out, nil
}

// clearTemp empties the app's temporary folders (it isn't running).
func (m *Manager) clearTemp(a *App) {
	for _, mt := range a.Settings.Mounts {
		if mt.Kind != "temp" {
			continue
		}
		dir := m.tempMountDir(a.ID, mt.Key)
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			_ = os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
}

// FileMount is a folder from a recipe as the Files page shows it.
type FileMount struct {
	Name     string // what it is called at the top of the Files page
	Path     string // on this machine
	ReadOnly bool   // the Files page can't change it either (a shared folder)
	Shared   string // the shared folder's name, when it is one
}

// FileMounts are the app's shared folders, for its Files page. Its own folders are in its data folder
// already (under folders/), and temporary ones aren't shown.
func (m *Manager) FileMounts(a *App) []FileMount {
	var out []FileMount
	for _, mt := range a.Settings.Mounts {
		if mt.Root == "" || mt.Kind == "temp" {
			continue
		}
		real, err := m.st.Resolve(mt.Root, mt.Path)
		if err != nil || !m.st.RootConnected(mt.Root) {
			continue
		}
		out = append(out, FileMount{Name: mt.Label, Path: real, ReadOnly: mt.ReadOnly, Shared: mt.Shared})
	}
	return out
}
