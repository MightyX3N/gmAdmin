package apps

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// Ports a compose file publishes on the machine that something else already uses get another number here,
// before the app is installed: the person sees each taken port with what uses it and a free one filled in.
// Only that number changes in the file ("8091:8090"); everything else stays as written.

// PortKey names a published port: "8090/tcp".
func PortKey(published string, proto string) string {
	if proto == "" {
		proto = "tcp"
	}
	return published + "/" + proto
}

// RemapPorts changes the published ports of a compose file: changes maps "8090/tcp" to the new number.
func RemapPorts(compose string, changes map[string]int) (string, error) {
	return remapPorts(compose, changes, true)
}

// remapPorts: strict says a port the file doesn't publish is an error (else it was changed already)
func remapPorts(compose string, changes map[string]int, strict bool) (string, error) {
	if len(changes) == 0 {
		return compose, nil
	}
	for k, p := range changes {
		if p < 1 || p > 65535 {
			return "", fmt.Errorf("Port %d for %s isn't a port number.", p, k)
		}
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(compose), &doc); err != nil {
		return "", err
	}
	if len(doc.Content) == 0 {
		return compose, nil
	}
	services := mapValue(doc.Content[0], "services")
	if services == nil || services.Kind != yaml.MappingNode {
		return compose, nil
	}
	done := map[string]bool{}
	for i := 1; i < len(services.Content); i += 2 {
		ports := mapValue(services.Content[i], "ports")
		if ports == nil || ports.Kind != yaml.SequenceNode {
			continue
		}
		for _, p := range ports.Content {
			switch p.Kind {
			case yaml.ScalarNode:
				spec, suffix := p.Value, ""
				proto := "tcp"
				if j := strings.Index(spec, "/"); j >= 0 {
					proto, suffix, spec = spec[j+1:], spec[j:], spec[:j]
				}
				parts := strings.Split(spec, ":")
				if len(parts) < 2 {
					continue
				}
				key := PortKey(parts[len(parts)-2], proto)
				if n, ok := changes[key]; ok {
					parts[len(parts)-2] = strconv.Itoa(n)
					p.Value = strings.Join(parts, ":") + suffix
					p.Tag = "!!str"
					p.Style = yaml.DoubleQuotedStyle
					done[key] = true
				}
			case yaml.MappingNode:
				pub := mapValue(p, "published")
				if pub == nil {
					continue
				}
				proto := "tcp"
				if pr := mapValue(p, "protocol"); pr != nil && pr.Value != "" {
					proto = pr.Value
				}
				key := PortKey(pub.Value, proto)
				if n, ok := changes[key]; ok {
					pub.Value = strconv.Itoa(n)
					pub.Tag = "!!int"
					pub.Style = 0
					done[key] = true
				}
			}
		}
	}
	for k := range changes {
		if strict && !done[k] {
			return "", fmt.Errorf("The compose file doesn't publish port %s.", strings.TrimSuffix(k, "/tcp"))
		}
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		return "", err
	}
	return buf.String(), nil
}

// publishesAppPort: the app's compose file publishes its page on ${APP_PORT} (the number gmAdmin gives it)
func (m *Manager) publishesAppPort(id string) bool {
	b, err := os.ReadFile(filepath.Join(m.recipeDir(id), "docker-compose.yml"))
	return err == nil && appPortVar.Match(b)
}

func mapValue(n *yaml.Node, key string) *yaml.Node {
	if n == nil || n.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			return n.Content[i+1]
		}
	}
	return nil
}

// errPortTaken: a port of the file is still taken when it is installed.
func (m *Manager) checkNoClash(compose, self string) error {
	chk, _, err := CheckCompose(compose)
	if err != nil {
		return err
	}
	if c := m.Clashes(chk.Ports, self); len(c) > 0 {
		return errors.New(fmt.Sprintf("Port %d (%s) is used by %s. Pick another port for it.", c[0].Port, strings.ToUpper(c[0].Proto), c[0].By))
	}
	return nil
}

// FreePortNear: the first free port from n up (for the number filled in next to a taken one).
func (m *Manager) FreePortNear(n int, proto string) int {
	used := hostPorts()
	for p := n + 1; p < 65535 && p < n+2000; p++ {
		if used[fmt.Sprintf("%d/%s", p, proto)] == "" && portFree(p, proto) && !m.portTaken(p, "") {
			return p
		}
	}
	return 0
}

// AddPort is a port added to an app: a part of it (service) and its port inside, on a port of the machine.
type AddPort struct {
	Service   string `json:"service"`
	Container int    `json:"container"`
	Host      int    `json:"host"`
	Proto     string `json:"proto"`
}

// applyStorePorts: the port numbers chosen for the app (when it was installed, or on its Address page), and the
// ports added or taken off there, each time its recipe is copied from the store (installing, updating)
func (m *Manager) applyStorePorts(a *App) error {
	// an app from a compose file of your own: its file is changed itself (SetPorts)
	if a.Catalog == "custom" {
		return nil
	}
	dir := m.recipeDir(a.ID)
	name := "docker-compose.yml"
	if fileExists(filepath.Join(dir, "docker-compose.json")) {
		name = "docker-compose.json"
	}
	f := filepath.Join(dir, name)
	// the recipe as the store has it is kept next to it, so the changes always start from it
	orig := f + ".orig"
	b, err := os.ReadFile(orig)
	if err != nil {
		if b, err = os.ReadFile(f); err != nil {
			return nil
		}
		if len(a.Settings.Ports) == 0 && len(a.Settings.AddPorts) == 0 && len(a.Settings.DropPorts) == 0 {
			return nil
		}
		if err := os.WriteFile(orig, b, 0o644); err != nil {
			return err
		}
	}
	var out string
	if name == "docker-compose.json" {
		out, err = editRuntipiPorts(string(b), a.Settings)
	} else if out, err = remapPorts(string(b), a.Settings.Ports, false); err == nil {
		out, err = addDropPorts(out, a.Settings.AddPorts, a.Settings.DropPorts)
	}
	if err != nil {
		return err
	}
	return os.WriteFile(f, []byte(out), 0o644)
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// addDropPorts adds ports to a compose file's services, and takes the dropped ones off
func addDropPorts(compose string, add []AddPort, drop []string) (string, error) {
	if len(add) == 0 && len(drop) == 0 {
		return compose, nil
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(compose), &doc); err != nil {
		return "", err
	}
	if len(doc.Content) == 0 {
		return compose, nil
	}
	services := mapValue(doc.Content[0], "services")
	if services == nil || services.Kind != yaml.MappingNode {
		return compose, nil
	}
	dropped := map[string]bool{}
	for _, d := range drop {
		dropped[d] = true
	}
	for i := 0; i+1 < len(services.Content); i += 2 {
		name, svc := services.Content[i].Value, services.Content[i+1]
		ports := mapValue(svc, "ports")
		if ports != nil && ports.Kind == yaml.SequenceNode && len(dropped) > 0 {
			kept := ports.Content[:0]
			for _, p := range ports.Content {
				pub, proto := "", "tcp"
				switch p.Kind {
				case yaml.ScalarNode:
					spec := p.Value
					if j := strings.Index(spec, "/"); j >= 0 {
						proto, spec = spec[j+1:], spec[:j]
					}
					if parts := strings.Split(spec, ":"); len(parts) >= 2 {
						pub = parts[len(parts)-2]
					}
				case yaml.MappingNode:
					if v := mapValue(p, "published"); v != nil {
						pub = v.Value
					}
					if v := mapValue(p, "protocol"); v != nil && v.Value != "" {
						proto = v.Value
					}
				}
				if pub != "" && dropped[PortKey(pub, proto)] {
					continue
				}
				kept = append(kept, p)
			}
			ports.Content = kept
		}
		for _, ap := range add {
			if ap.Service != name {
				continue
			}
			if ports == nil {
				svc.Content = append(svc.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: "ports"}, &yaml.Node{Kind: yaml.SequenceNode})
				ports = svc.Content[len(svc.Content)-1]
			}
			ports.Content = append(ports.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Style: yaml.DoubleQuotedStyle, Value: fmt.Sprintf("%d:%d/%s", ap.Host, ap.Container, ap.Proto)})
		}
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		return "", err
	}
	return buf.String(), nil
}

// editRuntipiPorts does the same for a Runtipi recipe (docker-compose.json: each service's addPorts)
func editRuntipiPorts(text string, st AppSettings) (string, error) {
	var doc map[string]any
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return "", err
	}
	services, _ := doc["services"].([]any)
	dropped := map[string]bool{}
	for _, d := range st.DropPorts {
		dropped[d] = true
	}
	for _, sv := range services {
		svc, _ := sv.(map[string]any)
		if svc == nil {
			continue
		}
		name := fmt.Sprint(svc["name"])
		list, _ := svc["addPorts"].([]any)
		kept := []any{}
		for _, x := range list {
			p, _ := x.(map[string]any)
			if p == nil {
				continue
			}
			host := fmt.Sprint(p["hostPort"])
			protos := []string{}
			if v, _ := p["udp"].(bool); v {
				protos = append(protos, "udp")
			}
			if v, ok := p["tcp"].(bool); !ok || v {
				protos = append(protos, "tcp")
			}
			drop := false
			for _, pr := range protos {
				if dropped[PortKey(host, pr)] {
					drop = true
				}
				if n, ok := st.Ports[PortKey(host, pr)]; ok {
					p["hostPort"] = json.Number(strconv.Itoa(n))
				}
			}
			if !drop {
				kept = append(kept, p)
			}
		}
		for _, ap := range st.AddPorts {
			if ap.Service != name {
				continue
			}
			kept = append(kept, map[string]any{"hostPort": json.Number(strconv.Itoa(ap.Host)), "containerPort": json.Number(strconv.Itoa(ap.Container)), "tcp": ap.Proto != "udp", "udp": ap.Proto == "udp"})
		}
		svc["addPorts"] = kept
	}
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// SetPorts changes an app's ports on its Address page: new numbers for its ports (by the number they have now),
// ports added (a part of it and its port inside) and ports taken off. The app is set up again, and started again
// when it runs.
func (m *Manager) SetPorts(id string, changes map[string]int, add []AddPort, remove []string) error {
	if !m.lock(id) {
		return ErrBusy
	}
	defer m.unlock(id)
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	used := hostPorts()
	free := func(n int, proto string) error {
		if n < 1024 || n > 65535 {
			return fmt.Errorf("%d isn't a port an app can have (1024 to 65535).", n)
		}
		if who := m.whoHas(n, proto, project(a.ID), used); who != "" {
			return fmt.Errorf("Port %d (%s) is used by %s.", n, strings.ToUpper(proto), who)
		}
		return nil
	}
	// the recipe's number of a port that has another one now
	original := func(key string) string {
		for k, v := range a.Settings.Ports {
			pub, proto, _ := strings.Cut(k, "/")
			_ = pub
			if PortKey(strconv.Itoa(v), proto) == key {
				return k
			}
		}
		return key
	}
	if a.Settings.Ports == nil {
		a.Settings.Ports = map[string]int{}
	}
	oldPort := a.Port
	for key, n := range changes {
		pub, proto, _ := strings.Cut(key, "/")
		cur, _ := strconv.Atoi(pub)
		if n == cur {
			continue
		}
		if err := free(n, proto); err != nil {
			return err
		}
		// an added port: its own number changes
		addedAt := -1
		for i, ap := range a.Settings.AddPorts {
			if ap.Host == cur && ap.Proto == proto {
				addedAt = i
			}
		}
		switch {
		case addedAt >= 0:
			a.Settings.AddPorts[addedAt].Host = n
		case a.Port == cur && proto == "tcp" && (!fileExists(filepath.Join(m.recipeDir(id), "docker-compose.yml")) || m.publishesAppPort(id)):
			// a Runtipi app's page, or one published on ${APP_PORT}: the number gmAdmin gave it
			a.Port = n
		default:
			orig := original(key)
			if op, _, _ := strings.Cut(orig, "/"); op == strconv.Itoa(n) {
				delete(a.Settings.Ports, orig)
			} else {
				a.Settings.Ports[orig] = n
			}
		}
	}
	for i := range add {
		ap := &add[i]
		ap.Proto = strings.ToLower(ap.Proto)
		if ap.Proto != "udp" {
			ap.Proto = "tcp"
		}
		if ap.Service == "" || ap.Container < 1 || ap.Container > 65535 {
			return errors.New("Pick the part of the app and its port inside.")
		}
		if err := free(ap.Host, ap.Proto); err != nil {
			return err
		}
		a.Settings.AddPorts = append(a.Settings.AddPorts, *ap)
	}
	for _, key := range remove {
		kept := a.Settings.AddPorts[:0]
		found := false
		for _, ap := range a.Settings.AddPorts {
			if PortKey(strconv.Itoa(ap.Host), ap.Proto) == key {
				found = true
				continue
			}
			kept = append(kept, ap)
		}
		a.Settings.AddPorts = kept
		if !found {
			a.Settings.DropPorts = append(a.Settings.DropPorts, original(key))
		}
	}
	if len(a.Settings.Ports) == 0 {
		a.Settings.Ports = nil
	}
	if a.Catalog == "custom" {
		// your own compose file: the numbers change in it (what Compose file shows), nothing is kept apart; its page
		// on ${APP_PORT} only changed the number gmAdmin gives it
		f := filepath.Join(m.recipeDir(id), "docker-compose.yml")
		b, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		inFile := map[string]int{}
		for k, n := range changes {
			if pub, proto, _ := strings.Cut(k, "/"); proto == "tcp" && pub == strconv.Itoa(oldPort) && oldPort != a.Port && m.publishesAppPort(id) {
				continue
			}
			inFile[k] = n
		}
		out, err := RemapPorts(string(b), inFile)
		if err != nil {
			return err
		}
		if out, err = addDropPorts(out, add, remove); err != nil {
			return err
		}
		if err := os.WriteFile(f, []byte(out), 0o644); err != nil {
			return err
		}
		a.Settings.Ports, a.Settings.AddPorts, a.Settings.DropPorts = nil, nil, nil
	}
	m.saveSettings(a)
	if a.Port != oldPort {
		_, _ = m.c.DB.Exec(`UPDATE apps SET port=? WHERE id=?`, a.Port, a.ID)
	}
	if err := m.writeCompose(id, false); err != nil {
		return err
	}
	if a.Settings.Desired == "running" {
		out := &Job{}
		if err := m.compose(id, out, "up", "-d", "--remove-orphans"); err != nil {
			return errors.New(startProblem(a.Name, out.Lines))
		}
	}
	return nil
}

// StoreClashes: the ports a store app run as written (CasaOS) needs that are taken here
func (m *Manager) StoreClashes(sa *StoreApp) []PortClash {
	if _, ok := readCustom(sa.dir); !ok {
		return []PortClash{}
	}
	b, err := os.ReadFile(filepath.Join(sa.dir, "docker-compose.yml"))
	if err != nil {
		return []PortClash{}
	}
	chk, _, err := CheckCompose(string(b))
	if err != nil {
		return []PortClash{}
	}
	return m.Clashes(chk.Ports, "")
}

// WhoHas names who uses a port on this machine ("" when it is free, or the app's own: appID may be "")
func (m *Manager) WhoHas(port int, proto, appID string) string {
	self := ""
	if appID != "" {
		self = project(appID)
	}
	return m.whoHas(port, proto, self, hostPorts())
}
