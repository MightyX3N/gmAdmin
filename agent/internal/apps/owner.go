package apps

import (
	"context"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Who listens on a port that isn't a published container port: read from the kernel's socket tables (/proc/net)
// and the programs' open files, so a taken port is named ("Wings, which runs gmAdmin's game servers") instead of
// "another program".

// listener finds the program that listens on a port: its pid and name, or 0 when none is found.
func listener(port int, proto string) (int, string) {
	files := []string{"/proc/net/tcp", "/proc/net/tcp6"}
	if proto == "udp" {
		files = []string{"/proc/net/udp", "/proc/net/udp6"}
	}
	inodes := map[string]bool{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n")[1:] {
			fs := strings.Fields(line)
			if len(fs) < 10 {
				continue
			}
			_, portHex, ok := strings.Cut(fs[1], ":")
			if !ok {
				continue
			}
			p, err := strconv.ParseInt(portHex, 16, 32)
			if err != nil || int(p) != port {
				continue
			}
			// TCP: only listening sockets (0A); UDP: bound ones (07)
			if proto != "udp" && fs[3] != "0A" {
				continue
			}
			if fs[9] != "0" {
				inodes["socket:["+fs[9]+"]"] = true
			}
		}
	}
	if len(inodes) == 0 {
		return 0, ""
	}
	procs, _ := filepath.Glob("/proc/[0-9]*/fd/*")
	for _, fd := range procs {
		target, err := os.Readlink(fd)
		if err != nil || !inodes[target] {
			continue
		}
		pidDir := filepath.Dir(filepath.Dir(fd))
		pid, _ := strconv.Atoi(filepath.Base(pidDir))
		comm, _ := os.ReadFile(filepath.Join(pidDir, "comm"))
		return pid, strings.TrimSpace(string(comm))
	}
	return 0, ""
}

// programName says what a program is, in words: gmAdmin's own parts by name, else the program's name.
func programName(pid int, comm string) string {
	cmd, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	line := strings.ReplaceAll(string(cmd), "\x00", " ")
	switch {
	case comm == "wings" || strings.Contains(line, "/wings "):
		return "Wings (runs gmAdmin's game servers)"
	case comm == "gmadmin-agent" || strings.Contains(line, "gmadmin-agent"):
		return "gmAdmin's agent"
	case strings.EqualFold(comm, "gmadmin") || strings.Contains(line, "/opt/gmadmin") || strings.Contains(line, "gmadmin/core"):
		return "gmAdmin"
	case comm == "docker-proxy":
		return "a Docker container"
	case comm != "":
		return fmt.Sprintf("the program %q", comm)
	}
	return "another program on this machine"
}

// inProject tells whether a program runs in one of a compose project's containers.
func inProject(pid int, proj string) bool {
	cg, err := os.ReadFile(fmt.Sprintf("/proc/%d/cgroup", pid))
	if err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, "docker", "ps", "--no-trunc", "-q", "--filter", "label=com.docker.compose.project="+proj).Output()
	if err != nil {
		return false
	}
	for _, id := range strings.Fields(string(b)) {
		if _, err := hex.DecodeString(id); err == nil && strings.Contains(string(cg), id) {
			return true
		}
	}
	return false
}
