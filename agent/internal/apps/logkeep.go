package apps

import (
	"bufio"
	"bytes"
	"context"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Every app gets a logs folder: what its console printed, one file a day (logs/2026-12-11.log), kept for some days
// (14 unless the app's owner or the host set another number). It sits beside the app's data, so the app itself
// never sees it, and Files shows it read-only.

const defaultLogDays = 14
const maxLogDays = 30

// LogsDir is the folder of an app's daily log files.
func (m *Manager) LogsDir(id string) string { return filepath.Join(m.appDir(id), "logs") }

// LogDays is how many days of logs an app keeps.
func (m *Manager) LogDays(id string) int {
	b, err := os.ReadFile(filepath.Join(m.LogsDir(id), ".keep"))
	if err != nil {
		return defaultLogDays
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || n < 1 {
		return defaultLogDays
	}
	return min(n, maxLogDays)
}

// SetLogDays changes how many days of logs an app keeps (1 to 30).
func (m *Manager) SetLogDays(id string, days int) error {
	if _, err := m.Get(id); err != nil {
		return err
	}
	days = max(1, min(days, maxLogDays))
	if err := os.MkdirAll(m.LogsDir(id), 0o755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(m.LogsDir(id), ".keep"), []byte(strconv.Itoa(days)), 0o644)
}

// KeepLogs copies what every app printed into its logs folder, once a minute, and deletes days past what it keeps.
func (m *Manager) KeepLogs(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		if list, err := m.List(); err == nil {
			for _, a := range list {
				m.keepLogsOf(a.ID)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (m *Manager) keepLogsOf(id string) {
	dir := m.LogsDir(id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	lastFile := filepath.Join(dir, ".last")
	since := time.Now().Add(-time.Hour)
	if b, err := os.ReadFile(lastFile); err == nil {
		if t, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(b))); err == nil {
			since = t
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	args := append(m.composeArgs(id), "logs", "--no-color", "--timestamps", "--since", since.UTC().Format(time.RFC3339Nano))
	out, err := composeCmd(ctx, args...).Output()
	if err != nil && len(out) == 0 {
		return
	}
	newest := since
	byDay := map[string]*bytes.Buffer{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		// "part-1  | 2026-12-11T10:02:14.123456789Z the text"
		part, rest, found := strings.Cut(line, "|")
		if !found {
			rest, part = line, ""
		}
		rest = strings.TrimLeft(rest, " ")
		stamp, text, _ := strings.Cut(rest, " ")
		t, err := time.Parse(time.RFC3339Nano, stamp)
		if err != nil || !t.After(since) {
			continue
		}
		if t.After(newest) {
			newest = t
		}
		local := t.Local()
		day := local.Format("2006-01-02")
		if byDay[day] == nil {
			byDay[day] = &bytes.Buffer{}
		}
		name := strings.TrimSpace(part)
		if name != "" {
			name = "[" + shortPart(name, id) + "] "
		}
		byDay[day].WriteString("[" + local.Format("15:04:05") + "] " + name + text + "\n")
	}
	for day, buf := range byDay {
		f, err := os.OpenFile(filepath.Join(dir, day+".log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		if err != nil {
			continue
		}
		_, _ = f.Write(buf.Bytes())
		_ = f.Close()
	}
	if newest.After(since) {
		_ = os.WriteFile(lastFile, []byte(newest.UTC().Format(time.RFC3339Nano)), 0o644)
	}
	m.dropOldLogs(id)
}

// dropOldLogs deletes daily files older than the days an app keeps.
func (m *Manager) dropOldLogs(id string) {
	dir := m.LogsDir(id)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	cut := time.Now().AddDate(0, 0, -m.LogDays(id)).Format("2006-01-02")
	names := []string{}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".log") && len(e.Name()) == len("2006-01-02.log") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for _, n := range names {
		if strings.TrimSuffix(n, ".log") < cut {
			_ = os.Remove(filepath.Join(dir, n))
		}
	}
}

// shortPart: "gmadmin-abc123-jellyfin-1" → "jellyfin"
func shortPart(name, id string) string {
	n := strings.TrimPrefix(name, project(id)+"-")
	if i := strings.LastIndex(n, "-"); i > 0 {
		if _, err := strconv.Atoi(n[i+1:]); err == nil {
			n = n[:i]
		}
	}
	return n
}
