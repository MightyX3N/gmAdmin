package apps

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Apps reached at a web address of your own, with HTTPS: Caddy (Apache-2.0,
// the official image) runs on this machine's ports 80 and 443, gets each
// address its certificate from Let's Encrypt, and passes visitors on to the
// app. The router forwards 80 and 443 to this machine (asked by UPnP or
// NAT-PMP when it can; else the app's page says what to set up).

const (
	NetDomain      = "domain"
	proxyContainer = "gmadmin-proxy"
	ProxyImage     = "caddy:2"
)

var domainRe = regexp.MustCompile(`^(?i)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)

// CleanDomain checks a web address someone typed ("https://jelly.example.com/" -> "jelly.example.com").
func CleanDomain(d string) (string, error) {
	d = strings.ToLower(strings.TrimSpace(d))
	d = strings.TrimPrefix(strings.TrimPrefix(d, "https://"), "http://")
	d = strings.TrimSuffix(d, "/")
	if !domainRe.MatchString(d) || net.ParseIP(d) != nil {
		return "", errors.New("Type a web address like jellyfin.example.com.")
	}
	return d, nil
}

var proxyMu sync.Mutex

func (m *Manager) proxyDir() string { return filepath.Join(m.c.Cfg.DataDir, "proxy") }

// proxyTarget is where Caddy reaches the app's page from this machine.
func (m *Manager) proxyTarget(a *App) (string, bool) {
	n := m.Network(a)
	for _, p := range n.Ports {
		if p.Page && p.Host > 0 && !p.Off {
			return fmt.Sprintf("127.0.0.1:%d", p.Host), true
		}
	}
	for _, p := range n.Ports {
		if p.Page && p.Home != "" {
			return p.Home, true
		}
	}
	return "", false
}

// SyncProxy writes Caddy's settings from the apps reached at their own web address, and
// starts, reloads or removes Caddy to match.
func (m *Manager) SyncProxy() error {
	proxyMu.Lock()
	defer proxyMu.Unlock()
	list, err := m.List()
	if err != nil {
		return err
	}
	var blocks []string
	for _, a := range list {
		if a.NetOf() != NetDomain || a.Settings.Domain == "" {
			continue
		}
		target, ok := m.proxyTarget(a)
		if !ok {
			continue
		}
		up := "reverse_proxy " + target
		if a.Scheme() == "https" {
			up = "reverse_proxy https://" + target + " {\n\t\ttransport http {\n\t\t\ttls_insecure_skip_verify\n\t\t}\n\t}"
		}
		blocks = append(blocks, fmt.Sprintf("%s {\n\t%s\n}\n", a.Settings.Domain, up))
	}
	sort.Strings(blocks)
	// the main website: the machine's own address (its IP, on port 80) goes to it, with no port to type
	for _, a := range list {
		if !a.Settings.Main {
			continue
		}
		if target, ok := m.proxyTarget(a); ok {
			up := "reverse_proxy " + target
			if a.Scheme() == "https" {
				up = "reverse_proxy https://" + target + " {\n\t\ttransport http {\n\t\t\ttls_insecure_skip_verify\n\t\t}\n\t}"
			}
			blocks = append(blocks, fmt.Sprintf("# the main website (%s)\nhttp:// {\n\t%s\n}\n", a.Name, up))
		}
		break
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if len(blocks) == 0 {
		_ = exec.CommandContext(ctx, "docker", "rm", "-f", proxyContainer).Run()
		_ = m.RemoveHostForward(80, "tcp")
		_ = m.RemoveHostForward(443, "tcp")
		return nil
	}
	dir := m.proxyDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o700); err != nil {
		return err
	}
	conf := "# Written by gmAdmin from the apps reached at a web address of their own.\n" + strings.Join(blocks, "\n")
	if old, _ := os.ReadFile(filepath.Join(dir, "Caddyfile")); string(old) == conf && proxyRunning() {
		return nil
	}
	if err := os.WriteFile(filepath.Join(dir, "Caddyfile"), []byte(conf), 0o644); err != nil {
		return err
	}
	if proxyRunning() {
		if out, err := exec.CommandContext(ctx, "docker", "exec", proxyContainer, "caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile").CombinedOutput(); err != nil {
			return fmt.Errorf("The web address settings couldn't be loaded: %s", strings.TrimSpace(string(out)))
		}
	} else {
		_ = exec.CommandContext(ctx, "docker", "rm", "-f", proxyContainer).Run()
		out, err := exec.CommandContext(ctx, "docker", "run", "-d", "--name", proxyContainer, "--restart", "unless-stopped", "--net=host",
			"--label", "gmadmin.system=proxy", "-v", filepath.Join(dir, "Caddyfile")+":/etc/caddy/Caddyfile:ro",
			"-v", filepath.Join(dir, "data")+":/data", ProxyImage).CombinedOutput()
		if err != nil {
			return fmt.Errorf("The web address service couldn't start (ports 80 and 443 must be free on this machine): %s", strings.TrimSpace(string(out)))
		}
	}
	// the router forwards 80 and 443 here (Let's Encrypt and visitors come in on them)
	go func() {
		have := map[int]bool{}
		for _, f := range m.HostForwards() {
			have[f.Port] = true
		}
		for _, p := range []int{80, 443} {
			if !have[p] {
				if _, err := m.AddHostForward(fmt.Sprintf("Web addresses (%d)", p), p, "tcp"); err != nil {
					log.Printf("proxy: %v", err)
				}
			}
		}
	}()
	return nil
}

func proxyRunning() bool {
	out, err := exec.Command("docker", "inspect", "-f", "{{.State.Running}}", proxyContainer).Output()
	return err == nil && strings.TrimSpace(string(out)) == "true"
}

// SetDomain makes the app reached at a web address of its own, with HTTPS.
func (m *Manager) SetDomain(id, domain string) error {
	d, err := CleanDomain(domain)
	if err != nil {
		return err
	}
	list, _ := m.List()
	for _, o := range list {
		if o.ID != id && o.NetOf() == NetDomain && o.Settings.Domain == d {
			return fmt.Errorf("%s already has that web address.", o.Name)
		}
	}
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	a.Settings.Domain = d
	m.saveSettings(a)
	if a.NetOf() == NetDomain {
		// only the address changed
		if err := m.writeCompose(id, false); err != nil {
			return err
		}
		if a.Settings.Desired == "running" {
			out := &Job{}
			if err := m.compose(id, out, "up", "-d", "--remove-orphans"); err != nil {
				return errors.New(startProblem(a.Name, out.Lines))
			}
		}
		return m.SyncProxy()
	}
	return m.SetNet(id, NetDomain)
}

// SetMain makes the app the main website (the machine's address on port 80 goes to it), or stops it being that.
// Only one app is the main website.
func (m *Manager) SetMain(id string, on bool) error {
	list, err := m.List()
	if err != nil {
		return err
	}
	found := false
	for _, a := range list {
		want := on && a.ID == id
		if a.ID == id {
			found = true
		}
		if a.Settings.Main != want {
			a.Settings.Main = want
			m.saveSettings(a)
		}
	}
	if !found {
		return errors.New("That app isn't there.")
	}
	return m.SyncProxy()
}

// MainWebsite is the app that is the main website ("" when none).
func (m *Manager) MainWebsite() string {
	list, _ := m.List()
	for _, a := range list {
		if a.Settings.Main {
			return a.ID
		}
	}
	return ""
}
