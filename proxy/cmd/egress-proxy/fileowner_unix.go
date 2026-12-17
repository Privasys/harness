// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build unix

package main

import (
	"os"
	"syscall"
)

// fileOwnerLinks reports an open file's owning uid and its hard-link count.
func fileOwnerLinks(st os.FileInfo) (uid int, links uint64, ok bool) {
	s, ok := st.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0, false
	}
	return int(s.Uid), uint64(s.Nlink), true
}
