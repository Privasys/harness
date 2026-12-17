// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build !unix

package main

import "os"

// fileOwnerLinks cannot read an owner here, so a check that needs one fails
// closed. The harness runs on Linux; this keeps other builds compiling.
func fileOwnerLinks(os.FileInfo) (uid int, links uint64, ok bool) { return 0, 0, false }
