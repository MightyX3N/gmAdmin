package apps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"
	"time"
)

// Ports forwarded by the router to this machine itself: game servers set to port
// forwarding, or any port shared by hand. Asked for again every 20 minutes, since
// routers forget them (an hour for UPnP, two for NAT-PMP).

type HostForward struct {
	Name  string `json:"name"`
	Port  int    `json:"port"`
	Proto string `json:"proto"` // tcp, udp or both
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type RouterInfo struct {
	Way      string `json:"way"` // upnp, natpmp, or manual (the router doesn't take requests)
	Gateway  string `json:"gateway"`
	External string `json:"external"`
	Error    string `json:"error,omitempty"`
	Checked  int64  `json:"checked"`
}

var (
	fwdMu      sync.Mutex
	routerMu   sync.Mutex
	routerSeen *RouterInfo
)

func (m *Manager) hostForwards() []HostForward {
	var list []HostForward
	_ = json.Unmarshal([]byte(m.c.Setting("router.forwards")), &list)
	return list
}

func (m *Manager) saveHostForwards(list []HostForward) {
	b, _ := json.Marshal(list)
	_ = m.c.SetSetting("router.forwards", string(b))
}

func (f HostForward) wants() []portWant {
	var out []portWant
	for _, p := range []string{"tcp", "udp"} {
		if f.Proto == p || f.Proto == "both" {
			out = append(out, portWant{p, f.Port, f.Port})
		}
	}
	return out
}

func okAll(b []bool) bool {
	for _, x := range b {
		if !x {
			return false
		}
	}
	return len(b) > 0
}

// HostForwards are the ports forwarded to this machine.
func (m *Manager) HostForwards() []HostForward {
	fwdMu.Lock()
	defer fwdMu.Unlock()
	list := m.hostForwards()
	if list == nil {
		list = []HostForward{}
	}
	return list
}

// AddHostForward asks the router to forward a port of this machine.
func (m *Manager) AddHostForward(name string, port int, proto string) (HostForward, error) {
	name = strings.TrimSpace(name)
	if name == "" || port < 1 || port > 65535 {
		return HostForward{}, errors.New("Give it a name and a port between 1 and 65535.")
	}
	if proto != "tcp" && proto != "udp" {
		proto = "both"
	}
	fwdMu.Lock()
	defer fwdMu.Unlock()
	list := m.hostForwards()
	for _, f := range list {
		if f.Port == port && (f.Proto == proto || f.Proto == "both" || proto == "both") {
			return HostForward{}, fmt.Errorf("Port %d is already forwarded, for %s.", port, f.Name)
		}
	}
	f := HostForward{Name: name, Port: port, Proto: proto}
	r := portMap(false, "gmAdmin - "+name, f.wants(), nil, nil)
	f.OK, f.Error = okAll(r.OK), r.Error
	if r.Way == "manual" {
		f.Error = "Your router doesn't take requests to forward ports (UPnP and NAT-PMP are off, or it has neither). Forward the port in your router's settings to " + HostIP() + "."
	}
	m.saveHostForwards(append(list, f))
	m.forgetRouter()
	return f, nil
}

// RemoveHostForward stops forwarding a port.
func (m *Manager) RemoveHostForward(port int, proto string) error {
	fwdMu.Lock()
	defer fwdMu.Unlock()
	list := m.hostForwards()
	kept := list[:0]
	found := false
	for _, f := range list {
		if f.Port == port && (proto == "" || f.Proto == proto) {
			found = true
			portMap(true, "", f.wants(), nil, nil)
			continue
		}
		kept = append(kept, f)
	}
	if !found {
		return errors.New("That port isn't forwarded.")
	}
	m.saveHostForwards(kept)
	return nil
}

// RenewHostForwards asks the router again for every port, every 20 minutes.
func (m *Manager) RenewHostForwards(ctx context.Context) {
	go m.probeRouter() // known before a page asks
	t := time.NewTicker(20 * time.Minute)
	defer t.Stop()
	for {
		fwdMu.Lock()
		list := m.hostForwards()
		for i, f := range list {
			r := portMap(false, "gmAdmin - "+f.Name, f.wants(), nil, nil)
			list[i].OK, list[i].Error = okAll(r.OK), r.Error
		}
		if len(list) > 0 {
			m.saveHostForwards(list)
		}
		fwdMu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (m *Manager) forgetRouter() { go m.probeRouter() }

// Router says whether the home router takes requests to forward ports. Asking takes a few seconds, so a known
// answer comes at once and is asked again in the background when it is over 10 minutes old.
func (m *Manager) Router(fresh bool) RouterInfo {
	routerMu.Lock()
	seen := routerSeen
	routerMu.Unlock()
	if seen != nil && !fresh {
		if time.Since(time.Unix(seen.Checked, 0)) > 10*time.Minute {
			go m.probeRouter()
		}
		return *seen
	}
	return m.probeRouter()
}

var routerAsking sync.Mutex

func (m *Manager) probeRouter() RouterInfo {
	routerAsking.Lock()
	defer routerAsking.Unlock()
	info := RouterInfo{Way: "manual", Checked: time.Now().Unix()}
	gw, _ := defaultGateway()
	if gw != nil {
		info.Gateway = gw.String()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	if dev, err := findIGD(ctx); err == nil {
		info.Way = "upnp"
		info.External, _ = dev.GetExternalIPAddressCtx(ctx)
	} else if gw != nil {
		if ip, err := natpmpExternal(gw); err == nil {
			info.Way, info.External = "natpmp", ip
		} else {
			info.Error = "Your router doesn't answer UPnP or NAT-PMP."
		}
	} else {
		info.Error = "This machine has no router."
	}
	routerMu.Lock()
	routerSeen = &info
	routerMu.Unlock()
	return info
}

func natpmpExternal(gw net.IP) (string, error) {
	c := newNATPMP(gw)
	ext, err := c.GetExternalAddress()
	if err != nil {
		return "", err
	}
	return net.IP(ext.ExternalIPAddress[:]).String(), nil
}
