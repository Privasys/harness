// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build unix

package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
)

// A worker must not get a file it cannot read uploaded by hard-linking it
// into its workspace: save refuses a file that is not the worker's own or
// that has another name.
func TestSaveRefusesForeignOrLinkedFiles(t *testing.T) {
	dir := t.TempDir()
	ws := filepath.Join(dir, "workspace")
	if err := os.MkdirAll(ws, 0o755); err != nil {
		t.Fatal(err)
	}
	// The "secret": a file outside the workspace, 0600.
	secret := filepath.Join(dir, "secret")
	if err := os.WriteFile(secret, []byte("not yours"), 0o600); err != nil {
		t.Fatal(err)
	}
	owner := os.Getuid()
	if owner == 0 {
		// As root (CI), give the files a worker-like owner so the check runs.
		owner = 4242
		if err := os.Chown(secret, owner, owner); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(secret, filepath.Join(ws, "linked.txt")); err != nil {
		t.Skipf("hard links unavailable here: %v", err)
	}
	plain := filepath.Join(ws, "plain.txt")
	if err := os.WriteFile(plain, []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	if os.Getuid() == 0 {
		if err := os.Chown(plain, owner, owner); err != nil {
			t.Fatal(err)
		}
	}
	root, err := os.OpenRoot(ws)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	p := &drivePicker{}
	r := httptest.NewRequest(http.MethodPost, "/privasys/drive/pick/save", nil)

	// A second name for a file: refused even though the owner matches.
	if _, _, code, err := p.saveFrom(r, "alice", root, "linked.txt", testPickItem(), owner); err == nil || code != http.StatusForbidden {
		t.Fatalf("hard-linked file: code %d err %v, want 403", code, err)
	}
	// A file owned by someone other than the worker: refused.
	if _, _, code, err := p.saveFrom(r, "alice", root, "plain.txt", testPickItem(), owner+1); err == nil || code != http.StatusForbidden {
		t.Fatalf("foreign file: code %d err %v, want 403", code, err)
	}
}

func testPickItem() capability.PickItem {
	return capability.PickItem{GrantID: "g1", TenantID: "tenant-1", NodeID: "node-g1", Name: "x", ExpiresUnix: time.Now().Add(time.Minute).Unix()}
}
