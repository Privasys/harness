// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build !linux

package main

import "errors"

// readFileCaps cannot read file capabilities here, so a check that needs
// them fails closed. The harness runs on Linux.
func readFileCaps(string) (uint64, error) {
	return 0, errors.New("file capabilities are Linux only")
}
