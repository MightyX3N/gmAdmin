package apps

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// Limits caps what an app may use, all its parts together (set by gmAdmin from the app's plan).
type Limits struct {
	MemoryMB   int `json:"memoryMb,omitempty"`   // 0: no limit
	CPUPercent int `json:"cpuPercent,omitempty"` // 100 is one core; 0: no limit
}

func (l *Limits) none() bool { return l == nil || (l.MemoryMB <= 0 && l.CPUPercent <= 0) }

var (
	sliceOnce sync.Once
	sliceOK   bool
)

// slicesWork is true when Docker puts containers in systemd slices: then all of an
// app's parts share one slice, and the limit is for the app as a whole.
func slicesWork() bool {
	sliceOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, "docker", "info", "--format", "{{.CgroupDriver}}").Output()
		if err != nil || strings.TrimSpace(string(out)) != "systemd" {
			return
		}
		_, err = exec.LookPath("systemctl")
		sliceOK = err == nil
	})
	return sliceOK
}

// sliceName is the systemd slice an app's containers go in.
func sliceName(id string) string {
	return "gmadmin-app-" + strings.ReplaceAll(id, "-", "_") + ".slice"
}

// prepareSlice sets the app's slice limits before its containers start.
func prepareSlice(id string, l *Limits) error {
	if l.none() || !slicesWork() {
		return nil
	}
	props := []string{"set-property", "--runtime", sliceName(id)}
	if l.MemoryMB > 0 {
		props = append(props, fmt.Sprintf("MemoryMax=%dM", l.MemoryMB))
	}
	if l.CPUPercent > 0 {
		props = append(props, fmt.Sprintf("CPUQuota=%d%%", l.CPUPercent))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(ctx, "systemctl", props...).CombinedOutput(); err != nil {
		return fmt.Errorf("couldn't set the app's limits: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

// limitService adds the limits to one part of an app: its slice when Docker uses
// systemd's, otherwise the whole limit on each part.
func limitService(svc map[string]any, id string, l *Limits) {
	if l.none() {
		return
	}
	if slicesWork() {
		svc["cgroup_parent"] = sliceName(id)
		return
	}
	if l.MemoryMB > 0 {
		svc["mem_limit"] = fmt.Sprintf("%dm", l.MemoryMB)
	}
	if l.CPUPercent > 0 {
		svc["cpus"] = fmt.Sprintf("%.2f", float64(l.CPUPercent)/100)
	}
}

// SetLimits changes what the app may use (its plan changed); a running app is restarted with them.
func (m *Manager) SetLimits(id string, l *Limits) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	if l.none() {
		l = nil
	}
	a.Settings.Limits = l
	m.saveSettings(a)
	if a.Settings.Desired == "running" {
		return m.Start(id)
	}
	return m.writeCompose(id, false)
}
