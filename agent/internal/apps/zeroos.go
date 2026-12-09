package apps

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/MightyX3N/gmAdmin/agent/internal/core"
)

// Taking apps over from ZeroOS, in place. ZeroOS ran the same engine, so an app
// moves by moving its folder: its data, its recipe and its settings are used as
// they are. Its Docker Compose project keeps ZeroOS's name (zeroos-<id>), so its
// named volumes and its home-network address stay the same.

// ZeroOSDir is where ZeroOS keeps its things.
var ZeroOSDir = "/var/lib/zeroos"

// ZeroOSApp is an app found in ZeroOS.
type ZeroOSApp struct {
	ID       string   `json:"id"`
	StoreID  string   `json:"storeId"`
	Catalog  string   `json:"catalog"`
	Name     string   `json:"name"`
	Version  string   `json:"version"`
	Size     int64    `json:"size"`
	Folders  []string `json:"folders"` // on the NAS: "Media / Films"
	Net      string   `json:"net"`
	LAN      string   `json:"lan"`
	Tunnels  int      `json:"tunnels"`
	TakenBy  string   `json:"takenOver,omitempty"` // its id in gmAdmin, once taken over
	Problem  string   `json:"problem,omitempty"`
	NASShare []int64  `json:"-"`
}

// ZeroOSInfo is what is found of ZeroOS on this machine.
type ZeroOSInfo struct {
	Found   bool        `json:"found"`
	Running bool        `json:"running"` // ZeroOS's service still runs
	Apps    []ZeroOSApp `json:"apps"`
	Playit  bool        `json:"playit"`  // ZeroOS is linked to playit.gg
	Backups string      `json:"backups"` // where ZeroOS made its backups ("Backups (NAS) / ZeroOS backups")
	Shares  []string    `json:"shares"`  // its NAS shares
	Problem string      `json:"problem,omitempty"`
}

// OpenZeroOS opens ZeroOS's database (nil when ZeroOS isn't on this machine).
func OpenZeroOS() (*core.Core, error) {
	if _, err := os.Stat(filepath.Join(ZeroOSDir, "zeroos.db")); err != nil {
		return nil, nil
	}
	return core.OpenOther(ZeroOSDir, "zeroos.db")
}

func zeroosRunning() bool {
	return exec.Command("systemctl", "is-active", "--quiet", "zeroos").Run() == nil
}

// zeroosShares are ZeroOS's NAS shares by id.
type zshare struct {
	ID                         int64
	Name, Host, Share, User, P string
}

func zeroosShares(z *core.Core) map[int64]zshare {
	out := map[int64]zshare{}
	rows, err := z.DB.Query(`SELECT id,name,host,share,username,password_enc FROM nas_shares`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var s zshare
		var enc string
		if rows.Scan(&s.ID, &s.Name, &s.Host, &s.Share, &s.User, &enc) == nil {
			s.P, _ = z.Decrypt(enc)
			out[s.ID] = s
		}
	}
	return out
}

func zeroosSetting(z *core.Core, key string) string {
	var v string
	_ = z.DB.QueryRow(`SELECT value FROM settings WHERE key=?`, key).Scan(&v)
	return v
}

// ZeroOS lists ZeroOS's apps and what is set up there.
func (m *Manager) ZeroOS() ZeroOSInfo {
	info := ZeroOSInfo{Apps: []ZeroOSApp{}, Shares: []string{}}
	z, err := OpenZeroOS()
	if err != nil {
		info.Problem = err.Error()
		return info
	}
	if z == nil {
		return info
	}
	defer z.Close()
	info.Found, info.Running = true, zeroosRunning()
	shares := zeroosShares(z)
	for _, s := range shares {
		info.Shares = append(info.Shares, s.Name)
	}
	info.Playit = zeroosSetting(z, "playit_secret") != ""
	if root, path := zeroosSetting(z, "backup.root"), zeroosSetting(z, "backup.path"); root != "" {
		info.Backups = rootLabel(root, shares) + " / " + strings.Trim(path, "/")
	}
	taken := map[string]string{}
	if mine, err := m.List(); err == nil {
		for _, a := range mine {
			if strings.HasPrefix(a.Settings.Project, "zeroos-") {
				taken[strings.TrimPrefix(a.Settings.Project, "zeroos-")] = a.ID
			}
		}
	}
	rows, err := z.DB.Query(`SELECT id,store_id,catalog,name,settings,folders FROM apps ORDER BY name`)
	if err != nil {
		info.Problem = "ZeroOS's apps couldn't be read: " + err.Error()
		return info
	}
	type zrow struct {
		za     ZeroOSApp
		st, fj string
	}
	var found []zrow
	for rows.Next() {
		var r zrow
		if rows.Scan(&r.za.ID, &r.za.StoreID, &r.za.Catalog, &r.za.Name, &r.st, &r.fj) == nil {
			found = append(found, r)
		}
	}
	rows.Close() // one connection: read the rest after
	for _, r := range found {
		za := r.za
		var set AppSettings
		_ = json.Unmarshal([]byte(r.st), &set)
		var folders map[string]Picked
		_ = json.Unmarshal([]byte(r.fj), &folders)
		za.Version, za.Net = set.Version, set.Net
		if za.Net == "" {
			za.Net = NetHome
		}
		if set.LAN != nil {
			za.LAN = set.LAN.IP
		}
		for _, p := range folders {
			if strings.HasPrefix(p.Root, "nas:") {
				za.Folders = append(za.Folders, strings.TrimSuffix(rootLabel(p.Root, shares), " (NAS)")+" / "+strings.Trim(p.Path, "/"))
			}
		}
		_ = z.DB.QueryRow(`SELECT COUNT(*) FROM tunnels WHERE app_id=?`, za.ID).Scan(&za.Tunnels)
		za.Size = dirSize(filepath.Join(ZeroOSDir, "apps", za.ID, "data"))
		za.TakenBy = taken[za.ID]
		info.Apps = append(info.Apps, za)
	}
	// apps taken over are gone from ZeroOS: show them too
	for zid, id := range taken {
		found := false
		for _, a := range info.Apps {
			found = found || a.ID == zid
		}
		if a, err := m.Get(id); err == nil && !found {
			info.Apps = append(info.Apps, ZeroOSApp{ID: zid, StoreID: a.StoreID, Catalog: a.Catalog, Name: a.Name, Version: a.Settings.Version, Net: a.NetOf(), TakenBy: id})
		}
	}
	return info
}

func rootLabel(root string, shares map[int64]zshare) string {
	if root == "local" {
		return "This machine"
	}
	var id int64
	fmt.Sscanf(root, "nas:%d", &id)
	if s, ok := shares[id]; ok {
		return s.Name + " (NAS)"
	}
	return root
}

// ZeroOSShareFor gives the NAS share of gmAdmin that is the same as one of ZeroOS's (adding it when missing).
type ShareAdder func(name, host, share, user, pass string) (int64, error)

// TakeOverZeroOS moves one app from ZeroOS to gmAdmin, in place: ZeroOS forgets it,
// its folder moves here, and it starts again with the same data, folders and address.
// It returns the tunnels it had, for the caller to keep with playit.
func (m *Manager) TakeOverZeroOS(zid string, userID int64, addShare ShareAdder) (*App, []ZeroOSTunnel, error) {
	if !appIDRe.MatchString(zid) {
		return nil, nil, errors.New("That app isn't in ZeroOS.")
	}
	z, err := OpenZeroOS()
	if err != nil || z == nil {
		return nil, nil, errors.New("ZeroOS isn't on this machine.")
	}
	defer z.Close()
	var storeID, catalog, name, st, fj string
	var port int
	var created int64
	if err := z.DB.QueryRow(`SELECT store_id,catalog,name,port,settings,folders,created FROM apps WHERE id=?`, zid).Scan(&storeID, &catalog, &name, &port, &st, &fj, &created); err != nil {
		return nil, nil, errors.New("That app isn't in ZeroOS (any more).")
	}
	var set AppSettings
	if err := json.Unmarshal([]byte(st), &set); err != nil {
		return nil, nil, errors.New("ZeroOS's settings of this app can't be read.")
	}
	var folders map[string]Picked
	_ = json.Unmarshal([]byte(fj), &folders)
	// its NAS shares: the same ones in gmAdmin, added when missing
	shares := zeroosShares(z)
	mapped := map[string]Picked{}
	for k, p := range folders {
		switch {
		case strings.HasPrefix(p.Root, "nas:"):
			var sid int64
			fmt.Sscanf(p.Root, "nas:%d", &sid)
			zs, ok := shares[sid]
			if !ok {
				return nil, nil, fmt.Errorf("%s uses a NAS share that ZeroOS doesn't have any more.", name)
			}
			id, err := addShare(zs.Name, zs.Host, zs.Share, zs.User, zs.P)
			if err != nil {
				return nil, nil, fmt.Errorf("The NAS share %s couldn't be added: %v", zs.Name, err)
			}
			mapped[k] = Picked{Root: fmt.Sprintf("nas:%d", id), Path: p.Path}
		default:
			mapped[k] = p
		}
	}
	// the same id when it is free (its home address is made from it)
	id := zid
	if _, err := m.Get(id); err == nil {
		for i := 2; ; i++ {
			if _, err := m.Get(fmt.Sprintf("%s-%d", zid, i)); err != nil {
				id = fmt.Sprintf("%s-%d", zid, i)
				break
			}
		}
	}
	src, dst := filepath.Join(ZeroOSDir, "apps", zid), m.appDir(id)
	if dirExists(dst) {
		return nil, nil, fmt.Errorf("gmAdmin already has a folder for %s; remove %s first.", name, dst)
	}
	var tunnels []ZeroOSTunnel
	if rows, err := z.DB.Query(`SELECT kind,name,local_port,proto,playit_id,address FROM tunnels WHERE app_id=?`, zid); err == nil {
		for rows.Next() {
			var t ZeroOSTunnel
			if rows.Scan(&t.Kind, &t.Name, &t.Port, &t.Proto, &t.PlayitID, &t.Address) == nil {
				tunnels = append(tunnels, t)
			}
		}
		rows.Close()
	}
	if !m.lock(id) {
		return nil, nil, ErrBusy
	}
	defer m.unlock(id)
	// 1. ZeroOS lets go of it (it reads its apps from its database each time)
	tx, err := z.DB.Begin()
	if err != nil {
		return nil, nil, err
	}
	_, _ = tx.Exec(`DELETE FROM tunnels WHERE app_id=?`, zid)
	_, _ = tx.Exec(`DELETE FROM app_perms WHERE app_id=?`, zid)
	if _, err := tx.Exec(`DELETE FROM apps WHERE id=?`, zid); err != nil {
		_ = tx.Rollback()
		return nil, nil, err
	}
	putBack := func() {
		// undo: ZeroOS gets it back as it was
		_, _ = z.DB.Exec(`INSERT INTO apps(id,store_id,catalog,name,port,state,settings,folders,created) VALUES(?,?,?,?,?,?,?,?,?)`, zid, storeID, catalog, name, port, "stopped", st, fj, created)
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	// 2. its containers stop (its named volumes stay); they come back from gmAdmin's compose file
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	proj := "zeroos-" + zid
	_ = exec.CommandContext(ctx, "docker", "compose", "-p", proj, "down", "--remove-orphans").Run()
	// 3. its folder moves here, and its own folders on ZeroOS's media folder too
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		putBack()
		return nil, nil, err
	}
	if err := os.Rename(src, dst); err != nil {
		putBack()
		return nil, nil, fmt.Errorf("The app's folder couldn't be moved: %v", err)
	}
	for k, p := range mapped {
		if p.Root != "local" {
			continue
		}
		from := filepath.Join(ZeroOSDir, "media", filepath.Clean("/"+p.Path))
		to := filepath.Join(m.c.Cfg.MediaDir(), filepath.Clean("/"+p.Path))
		if dirExists(from) && !dirExists(to) {
			_ = os.MkdirAll(filepath.Dir(to), 0o755)
			if err := os.Rename(from, to); err != nil {
				_ = os.Rename(dst, src)
				putBack()
				return nil, nil, fmt.Errorf("The folder %s couldn't be moved: %v", k, err)
			}
		}
	}
	// 4. gmAdmin has it, with ZeroOS's project name
	set.Project = proj
	// TunnelPorts stay: the same tunnels are used, with the same addresses
	set.Forward = nil
	set.Desired = "running"
	sj, _ := json.Marshal(set)
	mj, _ := json.Marshal(mapped)
	if _, err := m.c.DB.Exec(`INSERT INTO apps(id,store_id,catalog,name,port,state,settings,folders,installed_by,created) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		id, storeID, catalog, name, port, "stopped", string(sj), string(mj), userID, created); err != nil {
		_ = os.Rename(dst, src)
		putBack()
		return nil, nil, err
	}
	projects.Store(id, proj)
	a, err := m.Get(id)
	if err != nil {
		return nil, nil, err
	}
	m.c.Log("system", "took over from ZeroOS", name, id, true, "")
	return a, tunnels, nil
}

// ZeroOSTunnel is a playit tunnel an app had in ZeroOS.
type ZeroOSTunnel struct {
	Kind, Name, Proto, PlayitID, Address string
	Port                                 int
}

// ZeroOSPlayit is ZeroOS's playit key, and its certificates folder.
func ZeroOSPlayit() (secret, certs string) {
	z, err := OpenZeroOS()
	if err != nil || z == nil {
		return "", ""
	}
	defer z.Close()
	secret, _ = z.Decrypt(zeroosSetting(z, "playit_secret"))
	return secret, filepath.Join(ZeroOSDir, "playit")
}

// ZeroOSLetGoOfPlayit stops ZeroOS's playit agent for good: gmAdmin's agent, with the
// same key, serves the account's tunnels from now on (ZeroOS's own apps' too).
func ZeroOSLetGoOfPlayit() {
	z, err := OpenZeroOS()
	if err != nil || z == nil {
		return
	}
	defer z.Close()
	_, _ = z.DB.Exec(`UPDATE settings SET value='' WHERE key='playit_secret'`)
	_ = exec.Command("docker", "rm", "-f", "zeroos-playit").Run()
}

// ZeroOSBackupPlan is ZeroOS's backup schedule: where (its share's name and folder) and when.
func ZeroOSBackupPlan() (share zshare, path, when string, hour, keep int, ok bool) {
	z, err := OpenZeroOS()
	if err != nil || z == nil {
		return
	}
	defer z.Close()
	root := zeroosSetting(z, "backup.root")
	if root == "" {
		return
	}
	if root != "local" {
		var sid int64
		fmt.Sscanf(root, "nas:%d", &sid)
		s, found := zeroosShares(z)[sid]
		if !found {
			return
		}
		share = s
	}
	path, when = zeroosSetting(z, "backup.path"), zeroosSetting(z, "backup.when")
	fmt.Sscanf(zeroosSetting(z, "backup.hour"), "%d", &hour)
	fmt.Sscanf(zeroosSetting(z, "backup.keep"), "%d", &keep)
	if keep == 0 {
		keep = 7
	}
	if when == "" {
		when = "daily"
	}
	return share, path, when, hour, keep, true
}

// ShareInfo exposes a ZeroOS share's connection details to the server (for adding it here).
func (s zshare) Details() (name, host, share, user, pass string) {
	return s.Name, s.Host, s.Share, s.User, s.P
}

var _ = sql.ErrNoRows
