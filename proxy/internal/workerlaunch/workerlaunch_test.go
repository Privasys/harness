// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package workerlaunch

import (
	"bufio"
	"slices"
	"strings"
	"testing"
)

const (
	tok1 = "0123456789abcdef0123456789abcdef0123456789abcdef"
	tok2 = "fedcba9876543210fedcba9876543210fedcba9876543210"
)

func goodDsh() Request {
	return Request{Op: OpStart, Kind: KindDsh, UID: 10001, Key: "0123456789abcdef", Bearer: tok1, Ingress: tok2}
}

func TestValidateStart(t *testing.T) {
	if err := ValidateStart(goodDsh()); err != nil {
		t.Fatalf("good dsh start refused: %v", err)
	}
	pre := Request{Op: OpStart, Kind: KindPreflight, UID: 10000, Key: "system", Confined: true}
	if err := ValidateStart(pre); err != nil {
		t.Fatalf("good preflight refused: %v", err)
	}
	holder := goodDsh()
	holder.Holder = "8cf2ba3ef96c1bc94d009901f279358d"
	if err := ValidateStart(holder); err != nil {
		t.Fatalf("good holder start refused: %v", err)
	}
	bad := map[string]func(*Request){
		"op stop first":       func(r *Request) { r.Op = OpStop },
		"unknown kind":        func(r *Request) { r.Kind = "shell" },
		"uid 0":               func(r *Request) { r.UID = 0 },
		"uid 9400":            func(r *Request) { r.UID = ProxyUID },
		"uid 9999":            func(r *Request) { r.UID = 9999 },
		"uid 11000":           func(r *Request) { r.UID = 11000 },
		"key with a slash":    func(r *Request) { r.Key = "../../etc" },
		"key upper case":      func(r *Request) { r.Key = "0123456789ABCDEF" },
		"key too short":       func(r *Request) { r.Key = "0123" },
		"holder not hex":      func(r *Request) { r.Holder = "8cf2ba3ef96c1bc94d009901f279358g" },
		"holder with a path":  func(r *Request) { r.Holder = "../8cf2ba3ef96c1bc94d009901f27935" },
		"dsh without bearer":  func(r *Request) { r.Bearer = "" },
		"bearer with newline": func(r *Request) { r.Bearer = tok1[:47] + "\n" },
		"confined on dsh":     func(r *Request) { r.Confined = true },
	}
	for name, mut := range bad {
		r := goodDsh()
		mut(&r)
		if err := ValidateStart(r); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	pre.Bearer = tok1
	if err := ValidateStart(pre); err == nil {
		t.Error("a preflight carrying a token was accepted")
	}
}

func TestReadRequest(t *testing.T) {
	r := bufio.NewReader(strings.NewReader(`{"op":"start","kind":"dsh","uid":10001,"key":"system"}` + "\n"))
	if req, err := ReadRequest(r); err != nil || req.UID != 10001 {
		t.Fatalf("good line: %+v %v", req, err)
	}
	for name, line := range map[string]string{
		"unknown field": `{"op":"start","argv":["/bin/sh"]}`,
		"two values":    `{"op":"start"} {"op":"stop"}`,
		"not json":      `start dsh`,
		"too long":      `{"op":"` + strings.Repeat("a", MaxRequest) + `"}`,
	} {
		if _, err := ReadRequest(bufio.NewReader(strings.NewReader(line + "\n"))); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestLayoutFor(t *testing.T) {
	env := func(string) string { return "" }
	l := LayoutFor(env, "0123456789abcdef", "")
	want := Layout{"/var/tmp/privasys-users/0123456789abcdef", "/var/tmp/privasys-users/0123456789abcdef/workspace",
		"/var/tmp/privasys-users/0123456789abcdef/dsh-home", "/dev/shm/privasys-users/0123456789abcdef/sessions",
		"/dev/shm/privasys-users/0123456789abcdef/skills"}
	if l != want {
		t.Fatalf("scratch layout: %+v", l)
	}
	h := LayoutFor(env, "0123456789abcdef", "8cf2ba3ef96c1bc94d009901f279358d")
	if h.Dir != "/data/holders/8cf2ba3ef96c1bc94d009901f279358d" || h.Sessions != h.Dir+"/sessions" || h.Skills != h.Dir+"/skills" {
		t.Fatalf("holder layout: %+v", h)
	}
}

func TestConfineAndProgram(t *testing.T) {
	env := func(k string) string {
		if k == "HARNESS_PUBLIC_HOST" {
			return "harness.apps.privasys.org"
		}
		return ""
	}
	req := goodDsh()
	l := LayoutFor(env, req.Key, "")
	argv := Confine("/usr/bin/setpriv", req.UID, "/ll", Writable(l, []string{"/dev/null"}), Program(env, req, l))
	want := []string{"/usr/bin/setpriv", "--reuid=10001", "--regid=10001", "--clear-groups", "--no-new-privs",
		"--inh-caps=-all", "--bounding-set=-all", "--", "/ll", "--ro", "/",
		"--rw", l.Dir, "--rw", l.Workspace, "--rw", l.Home, "--rw", l.Sessions, "--rw", l.Skills, "--rw", "/tmp", "--rw", "/dev/null",
		"--", "node", "/dsh/apps/cli/lib/bin.js", "--profile", "web", "--patch", "/app/profile.cordis.yml",
		"--patch", l.Dir + "/worker.cordis.yml", "--", "--no-open", "--trusted-host", "harness.apps.privasys.org"}
	if !slices.Equal(argv, want) {
		t.Fatalf("argv:\n got %q\nwant %q", argv, want)
	}
	pre := Program(env, Request{Kind: KindPreflight, Confined: true}, l)
	if pre[0] != "sh" || pre[2] != PreflightScript || pre[len(pre)-1] != "1" {
		t.Fatalf("preflight: %q", pre)
	}
}

func TestEnvWithholdsCredentials(t *testing.T) {
	env := func(k string) string {
		return map[string]string{"EGRESS_FORWARD_LISTEN": "127.0.0.1:9412"}[k]
	}
	environ := []string{"PATH=/usr/bin", "PRIVASYS_CONTAINER_TOKEN=secret", "PRIVASYS_MANAGER_URL=http://m",
		"HARNESS_SMOKE_TOKEN=s", "SOME_API_KEY=k", "GH_PASSWORD=p", "HARNESS_TOOL_HOSTS=a=b", "HOME=/root",
		"FOO_SEED=x", "VAULT_PASSPHRASE=y", "SIGNING_KEY=z", "DSH_TELEMETRY_DISABLED=1", "TZ=UTC"}
	req := goodDsh()
	out := Env(env, environ, req, LayoutFor(env, req.Key, ""))
	got := map[string]string{}
	for _, kv := range out {
		k, v, _ := strings.Cut(kv, "=")
		got[k] = v
	}
	// Only allowlisted names come through, whatever the others are called.
	for _, k := range []string{"PRIVASYS_CONTAINER_TOKEN", "PRIVASYS_MANAGER_URL", "HARNESS_SMOKE_TOKEN", "SOME_API_KEY",
		"GH_PASSWORD", "HARNESS_TOOL_HOSTS", "FOO_SEED", "VAULT_PASSPHRASE", "SIGNING_KEY"} {
		if _, ok := got[k]; ok {
			t.Errorf("%s reached the worker", k)
		}
	}
	if got["PATH"] != "/usr/bin" || got["TZ"] != "UTC" || got["DSH_TELEMETRY_DISABLED"] != "1" {
		t.Errorf("an allowlisted name was dropped: %v", got)
	}
	setHere := map[string]bool{"HOME": true, "DSH_HOME": true, "USER": true, "SHELL": true, "PRIVASYS_SKILL_DIRS": true,
		"PRIVASYS_BEARER": true, "DEEPSEEK_API_KEY": true, "DSH_INGRESS_TOKEN": true, "DEEPSEEK_BASE_URL": true,
		"HTTP_PROXY": true, "HTTPS_PROXY": true, "http_proxy": true, "https_proxy": true, "NO_PROXY": true, "no_proxy": true}
	for k := range got {
		if !Passed[k] && !setHere[k] {
			t.Errorf("%s is neither allowlisted nor set by the launcher", k)
		}
	}
	if got["PRIVASYS_BEARER"] != tok1 || got["DEEPSEEK_API_KEY"] != tok1 || got["DSH_INGRESS_TOKEN"] != tok2 {
		t.Error("the worker's own tokens are missing")
	}
	if got["HOME"] != "/var/tmp/privasys-users/0123456789abcdef/workspace" || got["HTTPS_PROXY"] != "http://127.0.0.1:9412" {
		t.Errorf("coordinates: HOME=%q HTTPS_PROXY=%q", got["HOME"], got["HTTPS_PROXY"])
	}
	pre := Env(env, environ, Request{Kind: KindPreflight, Key: "system"}, LayoutFor(env, "system", ""))
	for _, kv := range pre {
		if strings.HasPrefix(kv, "PRIVASYS_BEARER=") || strings.HasPrefix(kv, "DSH_INGRESS_TOKEN=") {
			t.Errorf("a preflight got a token: %s", kv)
		}
	}
}
