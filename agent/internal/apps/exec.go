package apps

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// ExecInput is a command gmAdmin runs inside one of an app's parts, for its own first-time setup of the app
// (a recipe's setup steps: WordPress's wp-cli, Paymenter's artisan).
type ExecInput struct {
	Service string            `json:"service"` // the part (compose service); empty: the app's main part
	User    string            `json:"user"`    // who it runs as inside; empty: the image's own user
	Env     map[string]string `json:"env"`
	Cmd     []string          `json:"cmd"`
	Stdin   string            `json:"stdin"`
	// StdinBase64 is for a file (like a downloaded tool) given to the command on its input
	StdinBase64 string `json:"stdinBase64"`
	Timeout     int    `json:"timeout"` // seconds, at most 30 minutes
	// Run: in a new container of that part that is removed afterwards (docker compose run --rm), for a part that
	// only runs now and then, like a tool that builds an app's files
	Run bool `json:"run"`
}

// ExecResult is what the command printed (the last 64 KB) and its exit code.
type ExecResult struct {
	Code int    `json:"code"`
	Out  string `json:"out"`
}

var execNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
var execUserRe = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$`)
var execEnvRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)

// Exec runs a command in a running app (docker compose exec, no terminal). A command that runs but fails is
// not an error: its exit code and output come back.
func (m *Manager) Exec(id string, in ExecInput) (*ExecResult, error) {
	a, err := m.Get(id)
	if err != nil {
		return nil, err
	}
	if len(in.Cmd) == 0 {
		return nil, errors.New("No command.")
	}
	service := in.Service
	if service == "" {
		service = m.mainService(a)
	}
	if !execNameRe.MatchString(service) {
		return nil, errors.New("That isn't one of the app's parts.")
	}
	args := append(m.composeArgs(id), "exec", "-T")
	if in.Run {
		args = append(m.composeArgs(id), "run", "--rm", "-T", "--no-deps")
	}
	if in.User != "" {
		if !execUserRe.MatchString(in.User) {
			return nil, errors.New("That user name isn't allowed.")
		}
		args = append(args, "-u", in.User)
	}
	for k, v := range in.Env {
		if !execEnvRe.MatchString(k) {
			return nil, errors.New("That setting name isn't allowed: " + k)
		}
		args = append(args, "-e", k+"="+v)
	}
	args = append(append(args, service), in.Cmd...)
	limit := time.Duration(in.Timeout) * time.Second
	if limit <= 0 || limit > 30*time.Minute {
		limit = 5 * time.Minute
	}
	if in.Run && in.Timeout <= 0 {
		limit = 20 * time.Minute
	}
	if limit > 30*time.Minute {
		limit = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	cmd := composeCmd(ctx, args...)
	if in.StdinBase64 != "" {
		raw, err := base64.StdEncoding.DecodeString(in.StdinBase64)
		if err != nil {
			return nil, errors.New("The input isn't base64.")
		}
		cmd.Stdin = bytes.NewReader(raw)
	} else if in.Stdin != "" {
		cmd.Stdin = strings.NewReader(in.Stdin)
	}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err = cmd.Run()
	text := out.String()
	if len(text) > 64*1024 {
		text = text[len(text)-64*1024:]
	}
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) && ctx.Err() == nil {
			return &ExecResult{Code: ee.ExitCode(), Out: text}, nil
		}
		if ctx.Err() != nil {
			return nil, errors.New("It took too long.")
		}
		return nil, err
	}
	return &ExecResult{Code: 0, Out: text}, nil
}

// mainService is the compose service of the app's page (the one its port belongs to), else its first.
func (m *Manager) mainService(a *App) string {
	cmd := composeCmd(context.Background(), append(m.composeArgs(a.ID), "config", "--services")...)
	b, err := cmd.Output()
	if err != nil {
		return ""
	}
	names := strings.Fields(string(b))
	for _, n := range names {
		if n == a.StoreID || n == project(a.ID) {
			return n
		}
	}
	if len(names) > 0 {
		return names[0]
	}
	return ""
}
