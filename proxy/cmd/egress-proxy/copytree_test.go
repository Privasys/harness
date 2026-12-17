// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build unix

package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCopyTreeKeepsModesLinksAndTimes(t *testing.T) {
	src, dst := t.TempDir(), t.TempDir()
	stamp := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := os.MkdirAll(filepath.Join(src, "web", "lib"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "web", "package.json"), []byte(`{"name":"web"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "web", "lib", "run.sh"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../web/package.json", filepath.Join(src, "web", "lib", "pkg")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(filepath.Join(src, "web", "package.json"), stamp, stamp); err != nil {
		t.Fatal(err)
	}
	// A read-only directory must still be filled.
	if err := os.Chmod(filepath.Join(src, "web", "lib"), 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = os.Chmod(filepath.Join(src, "web", "lib"), 0o755)
		_ = os.Chmod(filepath.Join(dst, "web", "lib"), 0o755)
	})
	if err := os.Chtimes(filepath.Join(src, "web"), stamp, stamp); err != nil {
		t.Fatal(err)
	}

	if err := copyTree(src, dst); err != nil {
		t.Fatalf("copyTree: %v", err)
	}
	if raw, err := os.ReadFile(filepath.Join(dst, "web", "package.json")); err != nil || string(raw) != `{"name":"web"}` {
		t.Fatalf("package.json = %q, %v", raw, err)
	}
	for rel, want := range map[string]os.FileMode{"web/package.json": 0o644, "web/lib/run.sh": 0o755, "web/lib": 0o555, "web": 0o755} {
		fi, err := os.Lstat(filepath.Join(dst, rel))
		if err != nil {
			t.Fatal(err)
		}
		if fi.Mode().Perm() != want {
			t.Errorf("%s mode = %v, want %v", rel, fi.Mode().Perm(), want)
		}
	}
	if target, err := os.Readlink(filepath.Join(dst, "web", "lib", "pkg")); err != nil || target != "../web/package.json" {
		t.Errorf("link = %q, %v; want the link copied as a link", target, err)
	}
	for _, rel := range []string{"web/package.json", "web"} {
		fi, err := os.Stat(filepath.Join(dst, rel))
		if err != nil {
			t.Fatal(err)
		}
		if !fi.ModTime().Equal(stamp) {
			t.Errorf("%s mtime = %v, want %v", rel, fi.ModTime(), stamp)
		}
	}
}

// A link planted inside the destination (the worker owns the home above it)
// must not carry a write out of it.
func TestCopyTreeRefusesAPlantedLink(t *testing.T) {
	src, dst, outside := t.TempDir(), t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(src, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "web", "package.json"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dst, "web")); err != nil {
		t.Fatal(err)
	}
	if err := copyTree(src, dst); err == nil {
		t.Fatal("copyTree wrote through a planted link")
	}
	if entries, _ := os.ReadDir(outside); len(entries) != 0 {
		t.Fatalf("a file escaped the destination: %d entries outside", len(entries))
	}
}
