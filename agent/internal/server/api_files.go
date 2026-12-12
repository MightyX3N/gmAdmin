package server

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// An app's files, for gmAdmin's file manager. The API is the same as Wings' file
// API for game servers (gmAdmin's file manager speaks both): paths are relative
// to the app's own folder, and the folders picked on the NAS show as folders at
// the top ("Network - Films") when the host turned that on.

const nasPrefix = "Network - "

// fileRoot is where one app's files are.
type fileRoot struct {
	own string            // the app's own data folder
	nas map[string]string // top-level name -> a picked folder on the NAS, or a shared folder from a recipe
	ro  map[string]bool   // those that are read-only (a shared folder the host shares read-only)
}

func (s *Server) filesOf(id string) (*fileRoot, error) {
	a, err := s.Apps.Get(id)
	if err != nil {
		return nil, errors.New("No such app.")
	}
	fr := &fileRoot{own: filepath.Join(s.C.Cfg.AppsDir(), a.ID, "data"), nas: map[string]string{}, ro: map[string]bool{}}
	if err := os.MkdirAll(fr.own, 0o755); err != nil {
		return nil, err
	}
	if s.C.Setting("files.nas") != "off" {
		for key, p := range a.Folders {
			if !strings.HasPrefix(p.Root, "nas:") || !s.Store.RootConnected(p.Root) {
				continue
			}
			real, err := s.Store.Resolve(p.Root, p.Path)
			if err != nil {
				continue
			}
			label := filepath.Base(strings.TrimRight(p.Path, "/"))
			if label == "" || label == "." || label == "/" {
				label = filepath.Base(key)
			}
			name := nasPrefix + label
			for i := 2; fr.nas[name] != ""; i++ {
				name = fmt.Sprintf("%s%s (%d)", nasPrefix, label, i)
			}
			fr.nas[name] = real
		}
	}
	// its logs folder (one file a day of what its console printed): read-only, kept by the agent
	if err := os.MkdirAll(s.Apps.LogsDir(a.ID), 0o755); err == nil {
		fr.nas["logs"] = s.Apps.LogsDir(a.ID)
		fr.ro["logs"] = true
	}
	// shared folders a recipe gave it: always shown, read-only ones can't be changed here either
	for _, mt := range s.Apps.FileMounts(a) {
		name := mt.Name
		for i := 2; fr.nas[name] != ""; i++ {
			name = fmt.Sprintf("%s (%d)", mt.Name, i)
		}
		fr.nas[name] = mt.Path
		if mt.ReadOnly {
			fr.ro[name] = true
		}
	}
	return fr, nil
}

var errReadOnly = errors.New("That folder is shared by the host as read-only: nothing in it can be changed here.")

// resolveW is resolve for a change: refused in a read-only shared folder, and for a shared or NAS folder itself.
func (fr *fileRoot) resolveW(rel string, linkItself bool) (abs, base string, err error) {
	clean := strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(rel, "\\", "/")), "/")
	if clean != "" {
		parts := strings.SplitN(clean, "/", 2)
		if _, ok := fr.nas[parts[0]]; ok {
			if fr.ro[parts[0]] {
				return "", "", errReadOnly
			}
			if len(parts) == 1 && linkItself {
				return "", "", errors.New("That folder isn't the app's own: it can't be renamed or deleted here.")
			}
		}
	}
	return fr.resolve(rel, linkItself)
}

var errOutside = errors.New("That path is outside the app's folder.")

// resolve turns a path from gmAdmin into a real path, inside the app's folder or a NAS folder.
// With linkItself, a symlink at the end is the thing itself (to delete or rename it).
func (fr *fileRoot) resolve(rel string, linkItself bool) (abs, base string, err error) {
	if strings.ContainsRune(rel, 0) {
		return "", "", errors.New("Invalid path.")
	}
	clean := strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(rel, "\\", "/")), "/")
	base = fr.own
	if clean != "" {
		first := strings.SplitN(clean, "/", 2)[0]
		if real, ok := fr.nas[first]; ok {
			base = real
			clean = strings.TrimPrefix(strings.TrimPrefix(clean, first), "/")
		}
	}
	abs = filepath.Join(base, filepath.FromSlash(clean))
	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		return "", "", err
	}
	probe := abs
	if linkItself {
		probe = filepath.Dir(abs)
	}
	for {
		if real, err := filepath.EvalSymlinks(probe); err == nil {
			if real != realBase && !strings.HasPrefix(real, realBase+string(filepath.Separator)) {
				return "", "", errOutside
			}
			break
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			break
		}
		probe = parent
	}
	return abs, base, nil
}

type wingsStat struct {
	Name      string `json:"name"`
	Directory bool   `json:"directory"`
	File      bool   `json:"file"`
	Symlink   bool   `json:"symlink"`
	Size      int64  `json:"size"`
	Modified  string `json:"modified"`
	ModeBits  string `json:"mode_bits"`
	ReadOnly  bool   `json:"read_only,omitempty"` // a shared folder that can't be changed
	Shared    bool   `json:"shared,omitempty"`    // a folder that isn't the app's own (shared or on the NAS)
}

func statOf(name, abs string) wingsStat {
	ws := wingsStat{Name: name}
	if li, err := os.Lstat(abs); err == nil && li.Mode()&os.ModeSymlink != 0 {
		ws.Symlink = true
	}
	st, err := os.Stat(abs)
	if err != nil {
		return ws
	}
	ws.Directory, ws.File = st.IsDir(), st.Mode().IsRegular()
	if !st.IsDir() {
		ws.Size = st.Size()
	}
	ws.Modified = st.ModTime().UTC().Format(time.RFC3339)
	ws.ModeBits = fmt.Sprintf("%o", st.Mode().Perm())
	return ws
}

func filesFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		fail(w, 404, "File or folder not found.")
	case errors.Is(err, fs.ErrExist):
		fail(w, 400, "Something with that name already exists.")
	case errors.Is(err, fs.ErrPermission):
		fail(w, 400, "No permission to access that on the disk.")
	default:
		failErr(w, err)
	}
}

func (s *Server) filesList(w http.ResponseWriter, r *http.Request) {
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	dir, _, err := fr.resolve(r.URL.Query().Get("directory"), false)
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
	if dir == fr.own {
		names := make([]string, 0, len(fr.nas))
		for n := range fr.nas {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			st := statOf(n, fr.nas[n])
			st.Name = n
			st.ReadOnly = fr.ro[n]
			st.Shared = true
			out = append(out, st)
		}
	}
	for _, e := range entries {
		out = append(out, statOf(e.Name(), filepath.Join(dir, e.Name())))
	}
	ok(w, out)
}

func (s *Server) filesContents(w http.ResponseWriter, r *http.Request) {
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	abs, _, err := fr.resolve(r.URL.Query().Get("file"), false)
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
		fail(w, 400, "That is a folder.")
		return
	} else {
		w.Header().Set("Content-Length", fmt.Sprint(st.Size()))
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = io.Copy(w, f)
}

func (s *Server) filesWrite(w http.ResponseWriter, r *http.Request) {
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	abs, _, err := fr.resolveW(r.URL.Query().Get("file"), false)
	if err != nil || abs == fr.own {
		filesFail(w, errors.Join(err, errors.New("Invalid file name.")))
		return
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		filesFail(w, err)
		return
	}
	mode := os.FileMode(0o644)
	if st, err := os.Stat(abs); err == nil {
		if st.IsDir() {
			fail(w, 400, "A folder with that name already exists.")
			return
		}
		mode = st.Mode().Perm()
	}
	tmp := filepath.Join(filepath.Dir(abs), "."+filepath.Base(abs)+".gmwrite")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		filesFail(w, err)
		return
	}
	_, err = io.Copy(f, r.Body)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, abs)
	}
	if err != nil {
		_ = os.Remove(tmp)
		filesFail(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *Server) filesMkdir(w http.ResponseWriter, r *http.Request) {
	var in struct{ Name, Path string }
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	abs, _, err := fr.resolveW(path.Join(in.Path, in.Name), false)
	if err == nil {
		err = os.MkdirAll(abs, 0o755)
	}
	if err != nil {
		filesFail(w, err)
		return
	}
	w.WriteHeader(204)
}

type filesBatch struct {
	Root  string  `json:"root"`
	Files []json1 `json:"files"`
}

// json1 is a file in a batch: a name, or {from, to} for renames.
type json1 struct {
	Name string
	From string `json:"from"`
	To   string `json:"to"`
}

func (j *json1) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		return json.Unmarshal(b, &j.Name)
	}
	type plain json1
	return json.Unmarshal(b, (*plain)(j))
}

func (s *Server) filesRename(w http.ResponseWriter, r *http.Request) {
	var in filesBatch
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	for _, f := range in.Files {
		from, _, err := fr.resolveW(path.Join(in.Root, f.From), true)
		if err != nil {
			filesFail(w, err)
			return
		}
		to, _, err := fr.resolveW(path.Join(in.Root, f.To), false)
		if err != nil {
			filesFail(w, err)
			return
		}
		if from == fr.own || to == fr.own || isNASTop(fr, from) {
			fail(w, 400, "You can't do that to this folder.")
			return
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			filesFail(w, err)
			return
		}
		if err := os.Rename(from, to); err != nil {
			filesFail(w, err)
			return
		}
	}
	w.WriteHeader(204)
}

func isNASTop(fr *fileRoot, abs string) bool {
	for _, real := range fr.nas {
		if abs == real {
			return true
		}
	}
	return false
}

func (s *Server) filesDelete(w http.ResponseWriter, r *http.Request) {
	var in filesBatch
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	for _, f := range in.Files {
		abs, _, err := fr.resolveW(path.Join(in.Root, f.Name), true)
		if err != nil {
			filesFail(w, err)
			return
		}
		if abs == fr.own || isNASTop(fr, abs) {
			fail(w, 400, "You can't delete this folder.")
			return
		}
		if err := os.RemoveAll(abs); err != nil {
			filesFail(w, err)
			return
		}
	}
	w.WriteHeader(204)
}

func (s *Server) filesCompress(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Root      string   `json:"root"`
		Files     []string `json:"files"`
		Name      string   `json:"name"`
		Extension string   `json:"extension"`
	}
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	dir, base, err := fr.resolveW(in.Root, false)
	if err != nil {
		filesFail(w, err)
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = "archive-" + time.Now().Format("2006-01-02-150405")
	}
	name = filepath.Base(name) + ".zip"
	out := filepath.Join(dir, name)
	for i := 2; ; i++ {
		if _, err := os.Stat(out); err != nil {
			break
		}
		out = filepath.Join(dir, fmt.Sprintf("%s (%d).zip", strings.TrimSuffix(name, ".zip"), i))
	}
	f, err := os.Create(out)
	if err != nil {
		filesFail(w, err)
		return
	}
	zw := zip.NewWriter(f)
	realBase, _ := filepath.EvalSymlinks(base)
	for _, n := range in.Files {
		src := filepath.Join(dir, filepath.Base(n))
		_ = filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			if real, err := filepath.EvalSymlinks(p); err != nil || (real != realBase && !strings.HasPrefix(real, realBase+string(filepath.Separator))) {
				return nil
			}
			rel, _ := filepath.Rel(dir, p)
			if d.IsDir() {
				_, err := zw.Create(filepath.ToSlash(rel) + "/")
				return err
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			hdr, _ := zip.FileInfoHeader(info)
			hdr.Name, hdr.Method = filepath.ToSlash(rel), zip.Deflate
			wr, err := zw.CreateHeader(hdr)
			if err != nil {
				return err
			}
			src, err := os.Open(p)
			if err != nil {
				return nil
			}
			defer src.Close()
			_, err = io.Copy(wr, src)
			return err
		})
	}
	err = zw.Close()
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(out)
		filesFail(w, err)
		return
	}
	ok(w, statOf(filepath.Base(out), out))
}

func (s *Server) filesDecompress(w http.ResponseWriter, r *http.Request) {
	var in struct{ Root, File string }
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	fr, err := s.filesOf(r.PathValue("id"))
	if err != nil {
		filesFail(w, err)
		return
	}
	dir, _, err := fr.resolveW(in.Root, false)
	if err != nil {
		filesFail(w, err)
		return
	}
	archive := filepath.Join(dir, filepath.Base(in.File))
	inside := func(name string) (string, error) {
		t := filepath.Join(dir, filepath.FromSlash(name))
		if t != dir && !strings.HasPrefix(t, dir+string(filepath.Separator)) {
			return "", fmt.Errorf("The archive has an unsafe path: %s", name)
		}
		return t, nil
	}
	lower := strings.ToLower(archive)
	switch {
	case strings.HasSuffix(lower, ".zip"):
		zr, err := zip.OpenReader(archive)
		if err != nil {
			filesFail(w, err)
			return
		}
		defer zr.Close()
		for _, f := range zr.File {
			if _, err := inside(f.Name); err != nil {
				failErr(w, err)
				return
			}
		}
		for _, f := range zr.File {
			t, _ := inside(f.Name)
			if f.FileInfo().IsDir() {
				_ = os.MkdirAll(t, 0o755)
				continue
			}
			if f.Mode()&fs.ModeSymlink != 0 {
				continue
			}
			_ = os.MkdirAll(filepath.Dir(t), 0o755)
			rc, err := f.Open()
			if err != nil {
				filesFail(w, err)
				return
			}
			out, err := os.OpenFile(t, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
			if err == nil {
				_, err = io.Copy(out, rc)
				out.Close()
			}
			rc.Close()
			if err != nil {
				filesFail(w, err)
				return
			}
		}
	case strings.HasSuffix(lower, ".tar"), strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		f, err := os.Open(archive)
		if err != nil {
			filesFail(w, err)
			return
		}
		defer f.Close()
		var rd io.Reader = f
		if !strings.HasSuffix(lower, ".tar") {
			gz, err := gzip.NewReader(f)
			if err != nil {
				filesFail(w, err)
				return
			}
			rd = gz
		}
		tr := tar.NewReader(rd)
		for {
			h, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				filesFail(w, err)
				return
			}
			t, err := inside(h.Name)
			if err != nil {
				continue
			}
			switch h.Typeflag {
			case tar.TypeDir:
				_ = os.MkdirAll(t, 0o755)
			case tar.TypeReg:
				_ = os.MkdirAll(filepath.Dir(t), 0o755)
				out, err := os.OpenFile(t, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, os.FileMode(h.Mode).Perm()|0o600)
				if err == nil {
					_, err = io.Copy(out, tr)
					out.Close()
				}
				if err != nil {
					filesFail(w, err)
					return
				}
			}
		}
	default:
		fail(w, 400, "Only .zip, .tar, .tar.gz and .tgz files can be extracted.")
		return
	}
	w.WriteHeader(204)
}

// filesNAS turns showing NAS folders on apps' Files pages on or off.
func (s *Server) filesNAS(w http.ResponseWriter, r *http.Request) {
	var in struct {
		On bool `json:"on"`
	}
	if err := readJSON(r, &in); err != nil {
		failErr(w, err)
		return
	}
	v := "on"
	if !in.On {
		v = "off"
	}
	_ = s.C.SetSetting("files.nas", v)
	ok(w, map[string]bool{"on": in.On})
}
