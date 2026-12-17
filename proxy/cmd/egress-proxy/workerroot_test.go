// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build unix

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A worker that turned its own dsh-home into a link to another user's home
// in the same parent: every tree operation through the parent refuses it,
// and nothing is written into the other user's tree.
func TestWorkerPathRefusesALinkInsideTheParent(t *testing.T) {
	users := t.TempDir()
	t.Setenv("HARNESS_USERS_DIR", users)
	victim := filepath.Join(users, "fedcba9876543210", "dsh-home")
	if err := os.MkdirAll(victim, 0o700); err != nil {
		t.Fatal(err)
	}
	mine := filepath.Join(users, "0123456789abcdef")
	if err := os.MkdirAll(mine, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../fedcba9876543210/dsh-home", filepath.Join(mine, "dsh-home")); err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(mine, "dsh-home")
	if err := mkdirWorker(filepath.Join(home, "profiles"), 0o700); err == nil {
		t.Error("mkdir through a link was accepted")
	}
	if err := writeWorkerFile(filepath.Join(home, "x"), []byte("x"), 0o600, 0); err == nil {
		t.Error("a write through a link was accepted")
	}
	if err := chownTree(home, os.Getuid()); err == nil || !strings.Contains(err.Error(), "is a link") {
		t.Errorf("chown through a link: %v", err)
	}
	if err := refreshProfiles(t.TempDir(), filepath.Join(home, "profiles")); err == nil {
		t.Error("a profile refresh through a link was accepted")
	}
	if entries, _ := os.ReadDir(victim); len(entries) != 0 {
		t.Fatalf("%d entries landed in the other user's home", len(entries))
	}
	// The link itself, at the end of the path, is removed as a link.
	if err := removeAllWorker(home); err != nil {
		t.Fatalf("removing the link: %v", err)
	}
	if _, err := os.Stat(victim); err != nil {
		t.Fatalf("the other user's home went with the link: %v", err)
	}
	// A path under none of the parents is refused.
	if err := mkdirWorker(filepath.Join(t.TempDir(), "elsewhere"), 0o700); err == nil {
		t.Error("a path outside the worker parents was accepted")
	}
	if _, err := openWorkerPath(filepath.Join(users, "..", "escape"), false); err == nil {
		t.Error("a path climbing out of the parent was accepted")
	}
}
