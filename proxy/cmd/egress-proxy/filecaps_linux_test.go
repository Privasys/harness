// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build linux

package main

import (
	"os"
	"testing"
)

// A live check of readFileCaps against a real file-capable binary, as the
// image's worker launcher is built. Set HARNESS_FILECAPS_PATH to a copy of
// setpriv after setcap 'cap_setuid,cap_setgid,cap_setpcap=ep'.
func TestReadFileCapsLive(t *testing.T) {
	path := os.Getenv("HARNESS_FILECAPS_PATH")
	if path == "" {
		t.Skip("HARNESS_FILECAPS_PATH not set")
	}
	got, err := readFileCaps(path)
	if err != nil {
		t.Fatal(err)
	}
	if missing := missingCaps(got, launchCaps); len(missing) > 0 {
		t.Fatalf("%s: caps %x lack %v", path, got, missing)
	}
	if _, err := readFileCaps("/bin/sh"); err == nil {
		t.Error("a binary without file capabilities must be an error")
	}
}
