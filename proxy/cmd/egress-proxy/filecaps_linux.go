// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build linux

package main

import "syscall"

// readFileCaps is the permitted file-capability set of path.
func readFileCaps(path string) (uint64, error) {
	buf := make([]byte, 64)
	n, err := syscall.Getxattr(path, "security.capability", buf)
	if err != nil {
		return 0, err
	}
	return parseFileCaps(buf[:n])
}
