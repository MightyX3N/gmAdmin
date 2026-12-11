package apps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
)

// An app's database, opened in Adminer (adminer.org, Apache-2.0 or GPL-2.0, the official Docker image): the
// Database button on the app's page. Adminer runs only while it is used, in its own container on the database's
// network (no port on the machine), and gmAdmin's agent passes the browser on to it through gmAdmin. The agent
// signs in itself, with what the database container was started with, so the password never reaches the browser.

const (
	AdminerImage   = "adminer:5"
	adminerPrefix  = "gmadmin-adminer-"
	adminerIdle    = 30 * time.Minute
	adminerSession = "adminer_sid"
)

// DatabaseInfo is an app's database, as the Database button needs it (without its password).
type DatabaseInfo struct {
	Kind    string `json:"kind"`    // MariaDB, MySQL or PostgreSQL
	Service string `json:"service"` // its part
	DB      string `json:"db"`      // the database the app uses
	User    string `json:"user"`    // who Adminer signs in as
}

type dbLogin struct {
	DatabaseInfo
	driver    string // Adminer's: server (MySQL, MariaDB) or pgsql
	container string // the database's container
	network   string
	password  string
}

var dbImageRe = regexp.MustCompile(`(?i)(^|/)(mariadb|mysql|percona|postgres|postgis|timescaledb)(-server)?[:@]?`)

// dbOf finds the app's database part and how to sign in to it.
func (m *Manager) dbOf(id string) (*dbLogin, error) {
	if _, err := m.Get(id); err != nil {
		return nil, err
	}
	for _, c := range liveStates()[id] {
		if !dbImageRe.MatchString(c.Image) {
			continue
		}
		name := strings.Split(c.Name, ",")[0]
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		b, err := exec.CommandContext(ctx, "docker", "inspect", name).Output()
		cancel()
		if err != nil {
			continue
		}
		var info []struct {
			Config struct {
				Env    []string          `json:"Env"`
				Labels map[string]string `json:"Labels"`
			} `json:"Config"`
			State           struct{ Running bool } `json:"State"`
			NetworkSettings struct {
				Networks map[string]json.RawMessage `json:"Networks"`
			} `json:"NetworkSettings"`
		}
		if json.Unmarshal(b, &info) != nil || len(info) == 0 {
			continue
		}
		env := map[string]string{}
		for _, kv := range info[0].Config.Env {
			k, v, _ := strings.Cut(kv, "=")
			env[k] = v
		}
		l := &dbLogin{container: name}
		l.Service = info[0].Config.Labels["com.docker.compose.service"]
		for n := range info[0].NetworkSettings.Networks {
			if n != "host" && n != "none" {
				l.network = n
				break
			}
		}
		if l.network == "" {
			return nil, errors.New("Its database isn't on a network Adminer can join.")
		}
		// a setting can also be given as a file (FOO_FILE, Docker secrets): read it in the container
		get := func(keys ...string) string {
			for _, k := range keys {
				if v := env[k]; v != "" {
					return v
				}
				if f := env[k+"_FILE"]; f != "" && info[0].State.Running {
					ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
					out, err := exec.CommandContext(ctx, "docker", "exec", name, "cat", f).Output()
					cancel()
					if err == nil && strings.TrimSpace(string(out)) != "" {
						return strings.TrimSpace(string(out))
					}
				}
			}
			return ""
		}
		img := strings.ToLower(c.Image)
		switch {
		case strings.Contains(img, "postgres") || strings.Contains(img, "postgis") || strings.Contains(img, "timescale"):
			l.Kind, l.driver = "PostgreSQL", "pgsql"
			l.User = get("POSTGRES_USER")
			if l.User == "" {
				l.User = "postgres"
			}
			l.password = get("POSTGRES_PASSWORD")
			l.DB = get("POSTGRES_DB")
			if l.DB == "" {
				l.DB = l.User
			}
		default:
			l.Kind, l.driver = "MySQL", "server"
			if strings.Contains(img, "mariadb") {
				l.Kind = "MariaDB"
			}
			l.DB = get("MARIADB_DATABASE", "MYSQL_DATABASE")
			// the root account when its password is known (it sees every database), else the app's own
			if pw := get("MARIADB_ROOT_PASSWORD", "MYSQL_ROOT_PASSWORD"); pw != "" {
				l.User, l.password = "root", pw
			} else {
				l.User, l.password = get("MARIADB_USER", "MYSQL_USER"), get("MARIADB_PASSWORD", "MYSQL_PASSWORD")
			}
		}
		if l.User == "" || l.password == "" {
			return nil, fmt.Errorf("gmAdmin couldn't find the password of its %s database in how it was started.", l.Kind)
		}
		if !info[0].State.Running {
			return nil, fmt.Errorf("Its %s database isn't running. Start the app first.", l.Kind)
		}
		return l, nil
	}
	return nil, nil
}

// Database is the app's database for its page (nil: it has none gmAdmin knows).
func (m *Manager) Database(id string) (*DatabaseInfo, error) {
	l, err := m.dbOf(id)
	if err != nil || l == nil {
		return nil, err
	}
	return &l.DatabaseInfo, nil
}

var (
	adminerMu   sync.Mutex
	adminerUsed = map[string]time.Time{} // app id -> last use
)

func adminerName(id string) string { return adminerPrefix + id }

// adminerAddr starts the app's Adminer when it isn't running (on the database's network) and gives its address.
func adminerAddr(id string, l *dbLogin) (string, error) {
	adminerMu.Lock()
	defer adminerMu.Unlock()
	adminerUsed[id] = time.Now()
	name := adminerName(id)
	ip := func() string {
		out, err := exec.Command("docker", "inspect", "-f", `{{if .State.Running}}{{(index .NetworkSettings.Networks "`+l.network+`").IPAddress}}{{end}}`, name).Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	if addr := ip(); addr != "" {
		return addr + ":8080", nil
	}
	_ = exec.Command("docker", "rm", "-f", name).Run()
	// php's own server on IPv4 (the image's [::] fails on machines without IPv6)
	out, err := exec.Command("docker", "run", "-d", "--rm", "--name", name, "--network", l.network,
		"--label", "gmadmin.helper=adminer", "--label", "gmadmin.adminer="+id,
		AdminerImage, "php", "-S", "0.0.0.0:8080", "-t", "/var/www/html").CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("Adminer couldn't start: %s", strings.TrimSpace(lastLines(string(out), 3)))
	}
	for i := 0; i < 40; i++ {
		if addr := ip(); addr != "" {
			c := http.Client{Timeout: 2 * time.Second}
			if resp, err := c.Get("http://" + addr + ":8080/"); err == nil {
				resp.Body.Close()
				return addr + ":8080", nil
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	return "", errors.New("Adminer didn't start in time.")
}

func lastLines(s string, n int) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, " ")
}

// StopIdleAdminers stops Adminers nobody used for a while (called every few minutes), and any left from before
// the agent started.
func StopIdleAdminers() {
	out, err := exec.Command("docker", "ps", "--filter", "label=gmadmin.helper=adminer", "--format", `{{.Label "gmadmin.adminer"}}`).Output()
	if err != nil {
		return
	}
	adminerMu.Lock()
	defer adminerMu.Unlock()
	for _, id := range strings.Fields(string(out)) {
		if t, ok := adminerUsed[id]; !ok || time.Since(t) > adminerIdle {
			_ = exec.Command("docker", "rm", "-f", adminerName(id)).Run()
			delete(adminerUsed, id)
		}
	}
}

// StopAdminer stops the app's Adminer (Close on the page, or the app is removed or stopped).
func StopAdminer(id string) {
	adminerMu.Lock()
	defer adminerMu.Unlock()
	_ = exec.Command("docker", "rm", "-f", adminerName(id)).Run()
	delete(adminerUsed, id)
}

// ServeDatabase passes a request on to the app's Adminer. rest is the path under the Database address ("/" or
// more); prefix is where the browser sees it (gmAdmin's address for it), for its cookies and redirects. A visit
// without Adminer's session is signed in first, by the agent.
func (m *Manager) ServeDatabase(w http.ResponseWriter, r *http.Request, id, rest, prefix string) {
	l, err := m.dbOf(id)
	if err != nil || l == nil {
		msg := "This app has no database gmAdmin can open."
		if err != nil {
			msg = err.Error()
		}
		http.Error(w, msg, http.StatusNotFound)
		return
	}
	addr, err := adminerAddr(id, l)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	if !strings.HasPrefix(prefix, "/") || !strings.HasSuffix(prefix, "/") {
		prefix = "/"
	}
	fixCookie := func(c string) string {
		c = regexp.MustCompile(`(?i);\s*path=[^;]*`).ReplaceAllString(c, "")
		return c + "; Path=" + prefix + "; SameSite=Lax"
	}
	// the Database button (the address with nothing after it) always signs in again, as does a visit without
	// Adminer's session: Adminer's own login form is never needed
	_, noSession := r.Cookie(adminerSession)
	if r.Method == http.MethodGet && (noSession != nil || (rest == "/" && r.URL.RawQuery == "")) {
		form := url.Values{}
		form.Set("auth[driver]", l.driver)
		form.Set("auth[server]", l.container)
		form.Set("auth[username]", l.User)
		form.Set("auth[password]", l.password)
		form.Set("auth[db]", l.DB)
		c := http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		resp, err := c.PostForm("http://"+addr+"/", form)
		if err != nil {
			http.Error(w, "Adminer didn't answer: "+err.Error(), http.StatusBadGateway)
			return
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		cookies := resp.Header.Values("Set-Cookie")
		if resp.StatusCode != http.StatusFound || len(cookies) == 0 {
			http.Error(w, fmt.Sprintf("Adminer couldn't sign in to the %s database as %s.", l.Kind, l.User), http.StatusBadGateway)
			return
		}
		for _, ck := range cookies {
			w.Header().Add("Set-Cookie", fixCookie(ck))
		}
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, prefix+"?"+url.Values{l.driverParam(): {l.container}, "username": {l.User}, "db": {l.DB}}.Encode(), http.StatusFound)
		return
	}
	target := &url.URL{Scheme: "http", Host: addr}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.URL.Path = rest
			pr.Out.URL.RawPath = ""
			pr.Out.Host = addr
			// only Adminer's own cookies go to it
			var keep []string
			for _, ck := range pr.In.Cookies() {
				if strings.HasPrefix(ck.Name, "adminer_") {
					keep = append(keep, ck.Name+"="+ck.Value)
				}
			}
			pr.Out.Header.Del("Cookie")
			if len(keep) > 0 {
				pr.Out.Header.Set("Cookie", strings.Join(keep, "; "))
			}
			pr.Out.Header.Del("Authorization")
		},
		ModifyResponse: func(resp *http.Response) error {
			cookies := resp.Header.Values("Set-Cookie")
			resp.Header.Del("Set-Cookie")
			for _, ck := range cookies {
				resp.Header.Add("Set-Cookie", fixCookie(ck))
			}
			if loc := resp.Header.Get("Location"); strings.HasPrefix(loc, "/") && !strings.HasPrefix(loc, "//") {
				resp.Header.Set("Location", prefix+strings.TrimPrefix(loc, "/"))
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "Adminer didn't answer: "+err.Error(), http.StatusBadGateway)
		},
	}
	proxy.ServeHTTP(w, r)
}

// driverParam is the name Adminer gives the server in its addresses (server=… for MySQL, pgsql=… for PostgreSQL).
func (l *dbLogin) driverParam() string {
	if l.driver == "pgsql" {
		return "pgsql"
	}
	return "server"
}
