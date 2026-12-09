// gmadmin-agent: runs gmAdmin's apps on a machine (Docker Compose), its NAS shares, playit.gg and the home network.
// gmAdmin (the panel) talks to it over its API; it started as ZeroOS.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/MightyX3N/gmAdmin/agent/internal/apps"
	"github.com/MightyX3N/gmAdmin/agent/internal/auth"
	"github.com/MightyX3N/gmAdmin/agent/internal/core"
	"github.com/MightyX3N/gmAdmin/agent/internal/playit"
	"github.com/MightyX3N/gmAdmin/agent/internal/server"
	"github.com/MightyX3N/gmAdmin/agent/internal/storage"
)

const usage = `gmadmin-agent %s

Runs gmAdmin's apps on this machine. gmAdmin starts it; use the gmadmin command instead.

Usage: gmadmin-agent <command>

  serve                     Run the agent (the system service does this)
  status                    Apps, NAS shares and playit
  apps                      List apps
  apps start|stop|restart <app>
  apps logs <app>           Show an app's latest output
  doctor                    Check Docker, NAS shares, playit and disk space
  revert                    Go back to an earlier agent version or earlier app settings
  reset                     Remove all apps and settings (keeps app data and the NAS)
  keep-version              Keep this program, so an update can be undone
  version                   Print the version
`

func main() {
	cfg := core.DefaultConfig()
	args := os.Args[1:]
	if len(args) == 0 {
		fmt.Printf(usage, core.Version)
		return
	}
	var err error
	switch args[0] {
	case "serve":
		err = serve(cfg)
	case "status":
		if len(args) > 1 && args[1] == "--json" {
			var st *statusData
			if st, err = getStatus(cfg); err == nil {
				b, _ := json.Marshal(st)
				fmt.Println(string(b))
			}
			break
		}
		err = status(cfg)
	case "apps":
		err = appsCmd(cfg, args[1:])
	case "doctor":
		doctor(cfg)
	case "revert":
		err = revert(cfg, args[1:])
	case "reset":
		err = resetCmd(cfg, args[1:])
	case "keep-version":
		err = keepCurrentVersion(cfg)
	case "verify":
		err = verify(cfg, args[1:])
	case "verify-merge":
		err = verifyMerge(args[1:])
	case "mount-nas":
		err = mountNAS(cfg)
	case "_portmap": // asks the router to forward ports; run by the agent from inside an app's network
		apps.PortMapMain(args[1:])
	case "version", "--version", "-v":
		fmt.Println(core.Version)
	case "help", "--help", "-h":
		fmt.Printf(usage, core.Version)
	default:
		fmt.Printf(usage, core.Version)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "✗", err)
		os.Exit(1)
	}
}

func serve(cfg core.Config) error {
	c, err := core.Open(cfg)
	if err != nil {
		return err
	}
	a, err := auth.New(c)
	if err != nil {
		return err
	}
	st := storage.New(c)
	cat := apps.NewCatalog(c)
	mgr := apps.NewManager(c, cat, st)
	p := playit.New(c)
	installNASUnit()
	srv := server.New(c, a, cat, mgr, st, p)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	return srv.Run(ctx)
}

type statusData struct {
	Version   string   `json:"version"`
	Addresses []string `json:"addresses"`
	SetupDone bool     `json:"setupDone"`
	Tunnels   int      `json:"tunnels"`
	Apps      []struct {
		ID, Name, State, Problem string
	} `json:"apps"`
	Shares []struct {
		Name      string `json:"name"`
		Host      string `json:"host"`
		Share     string `json:"share"`
		Connected bool   `json:"connected"`
		Problem   string `json:"problem"`
	} `json:"shares"`
	Playit struct {
		Linked       bool   `json:"linked"`
		AgentRunning bool   `json:"agentRunning"`
		Problem      string `json:"problem"`
	} `json:"playit"`
	System struct {
		CPU      float64 `json:"cpu"`
		MemTotal uint64  `json:"memTotal"`
		MemUsed  uint64  `json:"memUsed"`
		SSD      struct {
			Total, Free uint64
		} `json:"ssd"`
	} `json:"system"`
}

func getStatus(cfg core.Config) (*statusData, error) {
	var st statusData
	if err := server.SocketCall(cfg.Socket, "GET", "/status", &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func gb(n uint64) string { return fmt.Sprintf("%.1f GB", float64(n)/1e9) }

func status(cfg core.Config) error {
	st, err := getStatus(cfg)
	if err != nil {
		return err
	}
	fmt.Printf("gmadmin-agent %s is running\n\n", st.Version)
	fmt.Printf("This machine: CPU %.0f%%, memory %s of %s, SSD %s free\n", st.System.CPU, gb(st.System.MemUsed), gb(st.System.MemTotal), gb(st.System.SSD.Free))
	fmt.Println("\nNAS shares:")
	if len(st.Shares) == 0 {
		fmt.Println("  none")
	}
	for _, s := range st.Shares {
		state := "connected"
		if !s.Connected {
			state = "NOT connected " + s.Problem
		}
		fmt.Printf("  %-16s //%s/%s  %s\n", s.Name, s.Host, s.Share, state)
	}
	fmt.Println("\nApps:")
	if len(st.Apps) == 0 {
		fmt.Println("  none")
	}
	for _, a := range st.Apps {
		fmt.Printf("  %-20s %-10s %s\n", a.ID, a.State, a.Problem)
	}
	fmt.Print("\nplayit: ")
	switch {
	case !st.Playit.Linked:
		fmt.Println("not linked")
	case st.Playit.AgentRunning:
		fmt.Println("linked, agent running")
	default:
		fmt.Println("linked, agent NOT running " + st.Playit.Problem)
	}
	return nil
}

func appsCmd(cfg core.Config, args []string) error {
	if len(args) == 0 {
		st, err := getStatus(cfg)
		if err != nil {
			return err
		}
		if len(st.Apps) == 0 {
			fmt.Println("No apps yet.")
		}
		for _, a := range st.Apps {
			fmt.Printf("%-20s %-10s %s\n", a.ID, a.State, a.Problem)
		}
		return nil
	}
	if len(args) < 2 {
		return errors.New("Which app? For example: gmadmin apps restart jellyfin")
	}
	switch args[0] {
	case "start", "stop", "restart":
		var out map[string]bool
		if err := server.SocketCall(cfg.Socket, "POST", "/apps/"+args[1]+"/"+args[0], &out); err != nil {
			return err
		}
		fmt.Println("✓ Done")
	case "logs":
		var out struct{ Log string }
		if err := server.SocketCall(cfg.Socket, "GET", "/apps/"+args[1]+"/logs", &out); err != nil {
			return err
		}
		fmt.Print(out.Log)
	default:
		return errors.New("Use start, stop, restart or logs.")
	}
	return nil
}

func doctor(cfg core.Config) {
	check := func(ok bool, good, bad string) {
		if ok {
			fmt.Println("✓", good)
		} else {
			fmt.Println("✗", bad)
		}
	}
	err := exec.Command("docker", "info").Run()
	check(err == nil, "Docker is running", "Docker isn't running. Try: sudo systemctl start docker")
	err = exec.Command("docker", "compose", "version").Run()
	check(err == nil, "Docker Compose is installed", "Docker Compose is missing. Run the gmAdmin installer again.")
	_, err = exec.LookPath("mount.cifs")
	check(err == nil, "SMB tools for NAS shares are installed", "SMB tools (cifs-utils) are missing: NAS shares can't connect. Run: sudo apt install cifs-utils")
	if u, err := storage.UsageOf(cfg.DataDir); err == nil {
		check(u.Free > 10e9, fmt.Sprintf("SSD has %s free", gb(u.Free)), fmt.Sprintf("SSD is almost full (%s free). Apps may stop working.", gb(u.Free)))
	}
	st, err := getStatus(cfg)
	check(err == nil, "The gmAdmin agent is running", "The gmAdmin agent isn't running. Try: sudo systemctl restart gmadmin-agent")
	if err != nil {
		return
	}
	for _, s := range st.Shares {
		check(s.Connected, "NAS share "+s.Name+" is connected", "NAS share "+s.Name+" isn't connected. "+s.Problem+" Check that the NAS is on.")
	}
	for _, a := range st.Apps {
		if a.State == "crashed" || a.State == "failed" {
			fmt.Printf("✗ App %s: %s. See: sudo gmadmin apps logs %s\n", a.ID, a.Problem, a.ID)
		}
	}
	if st.Playit.Linked {
		check(st.Playit.AgentRunning, "playit agent is running", "playit agent isn't running. "+st.Playit.Problem)
	}
}

func verify(cfg core.Config, args []string) error {
	out, only, shard, of, limit, prune := "verify-results.json", []string(nil), 0, 1, 0, false
	for i := 0; i < len(args); i++ {
		next := func() string {
			if i+1 < len(args) {
				i++
				return args[i]
			}
			return ""
		}
		switch args[i] {
		case "--out":
			out = next()
		case "--only":
			only = strings.Split(next(), ",")
		case "--shard":
			if _, err := fmt.Sscanf(next(), "%d/%d", &shard, &of); err != nil || of < 1 || shard < 0 || shard >= of {
				return errors.New("--shard wants something like 0/10")
			}
		case "--limit":
			fmt.Sscan(next(), &limit)
		case "--prune":
			prune = true
		default:
			return errors.New("unknown option " + args[i])
		}
	}
	if err := exec.Command("docker", "info").Run(); err != nil {
		return errors.New("Docker isn't running here, so nothing can be tested")
	}
	c, err := core.Open(cfg)
	if err != nil {
		return err
	}
	cat := apps.NewCatalog(c)
	if err := cat.Sync(); err != nil {
		return err
	}
	mgr := apps.NewManager(c, cat, storage.New(c))
	ids := cat.VerifyList(shard, of, only)
	if limit > 0 && len(ids) > limit {
		ids = ids[:limit]
	}
	fmt.Printf("Testing %d of %d store apps\n", len(ids), cat.Count())
	results := []apps.VerifyResult{}
	save := func() error {
		b, _ := json.MarshalIndent(map[string]any{"at": time.Now().Unix(), "agent": core.Version, "results": results}, "", "  ")
		return os.WriteFile(out, b, 0o644)
	}
	passed := 0
	for i, id := range ids {
		r := mgr.Verify(id)
		results = append(results, r)
		mark := "✗"
		if r.OK {
			mark = "✓"
			passed++
		} else if r.Skipped {
			mark = "–"
		}
		fmt.Printf("[%d/%d] %s %s (%ds) %s\n", i+1, len(ids), mark, r.ID, r.Seconds, r.Why)
		if err := save(); err != nil {
			return err
		}
		if prune { // a test machine's disk is small
			_ = exec.Command("docker", "system", "prune", "-af", "--volumes").Run()
		}
	}
	fmt.Printf("%d of %d passed\n", passed, len(ids))
	return save()
}

// verifyMerge folds result files into the published list.
//
//	gmadmin-agent verify-merge --prev verified.json --out verified.json --report report.md results-*.json
func verifyMerge(args []string) error {
	prevPath, out, report := "", "verified.json", ""
	var files []string
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--prev", "--out", "--report":
			if i+1 >= len(args) {
				return errors.New(args[i] + " wants a file")
			}
			switch args[i] {
			case "--prev":
				prevPath = args[i+1]
			case "--out":
				out = args[i+1]
			default:
				report = args[i+1]
			}
			i++
		default:
			files = append(files, args[i])
		}
	}
	var prev apps.VerifiedFile
	if b, err := os.ReadFile(prevPath); err == nil {
		_ = json.Unmarshal(b, &prev)
	}
	var all []apps.VerifyResult
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		var doc struct {
			Results []apps.VerifyResult `json:"results"`
		}
		if err := json.Unmarshal(b, &doc); err != nil {
			return fmt.Errorf("%s: %w", f, err)
		}
		all = append(all, doc.Results...)
	}
	if len(all) == 0 {
		return errors.New("no results to merge")
	}
	merged := apps.MergeVerified(prev, all, time.Now().Unix())
	b, _ := json.MarshalIndent(merged, "", " ")
	if err := os.WriteFile(out, b, 0o644); err != nil {
		return err
	}
	passed := 0
	var failed []string
	sort.Slice(all, func(i, j int) bool { return all[i].ID < all[j].ID })
	for _, r := range all {
		if r.OK {
			passed++
			continue
		}
		if r.Skipped {
			r.Catalog += ", not tested"
		}
		why := strings.ReplaceAll(r.Why, "|", "/")
		if len(why) > 300 {
			why = why[:300] + "…"
		}
		failed = append(failed, fmt.Sprintf("| %s | %s | %s | %s |", r.ID, r.Catalog, r.Version, strings.ReplaceAll(why, "\n", " ")))
	}
	fmt.Printf("%d tested, %d passed; %d apps are verified now\n", len(all), passed, len(merged.Apps))
	if report != "" {
		text := fmt.Sprintf("# Install test\n\n%s: %d apps tested, %d passed. %d apps are verified now.\n\n## Did not pass\n\n| App | Catalog | Version | Why |\n|---|---|---|---|\n%s\n",
			time.Now().UTC().Format("2 Jan 2006 15:04 UTC"), len(all), passed, len(merged.Apps), strings.Join(failed, "\n"))
		return os.WriteFile(report, []byte(text), 0o644)
	}
	return nil
}

// nasUnit connects the NAS shares at start-up before Docker starts the apps,
// so apps with folders on the NAS find them there from the start.
const nasUnit = `[Unit]
Description=gmAdmin: connect the NAS shares before Docker starts the apps
After=network-online.target
Wants=network-online.target
Before=docker.service

[Service]
Type=oneshot
ExecStart=%s mount-nas
TimeoutStartSec=100

[Install]
WantedBy=docker.service
`

// installNASUnit puts the unit in place (and keeps it pointing at this gmAdmin).
func installNASUnit() {
	if _, err := os.Stat("/run/systemd/system"); err != nil || os.Geteuid() != 0 {
		return
	}
	self, err := os.Executable()
	if err != nil {
		return
	}
	want := fmt.Sprintf(nasUnit, self)
	const path = "/etc/systemd/system/gmadmin-nas.service"
	if b, err := os.ReadFile(path); err == nil && string(b) == want {
		return
	}
	if os.WriteFile(path, []byte(want), 0o644) != nil {
		return
	}
	_ = exec.Command("systemctl", "daemon-reload").Run()
	_ = exec.Command("systemctl", "enable", "gmadmin-nas.service").Run()
}

// mountNAS connects every NAS share, waiting up to a minute and a half for the
// network and the NAS at start-up. It never fails: Docker starts afterwards anyway.
func mountNAS(cfg core.Config) error {
	c, err := core.Open(cfg)
	if err != nil {
		fmt.Println("! gmAdmin's settings couldn't be read:", err)
		return nil
	}
	st := storage.New(c)
	end := time.Now().Add(90 * time.Second)
	for {
		shares, err := st.Shares()
		if err != nil {
			return nil
		}
		left := 0
		for _, sh := range shares {
			if sh.Connected {
				continue
			}
			if err := st.Reconnect(sh.ID); err != nil {
				left++
				if time.Now().After(end) {
					fmt.Printf("! %s isn't reachable: %v\n", sh.Name, err)
				}
			} else {
				fmt.Println("✓ Connected", sh.Name)
			}
		}
		if left == 0 || time.Now().After(end) {
			return nil
		}
		time.Sleep(5 * time.Second)
	}
}
