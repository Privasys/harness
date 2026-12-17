// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"encoding/binary"
	"errors"
)

// vfs_cap_data (linux/capability.h): the security.capability xattr a file
// capability lives in.
const (
	vfsCapRevisionMask = 0xFF000000
	vfsCapRevision1    = 0x01000000
	vfsCapRevision2    = 0x02000000
	vfsCapRevision3    = 0x03000000
	vfsCapFlagsEffect  = 0x000001
)

// parseFileCaps returns the permitted set of a security.capability value,
// and refuses one without the effective flag: a launcher must hold its
// capabilities in effect at execve, not merely permit them.
func parseFileCaps(raw []byte) (uint64, error) {
	if len(raw) < 4 {
		return 0, errors.New("no file capabilities")
	}
	magic := binary.LittleEndian.Uint32(raw[0:4])
	if magic&vfsCapFlagsEffect == 0 {
		return 0, errors.New("the file capabilities are not effective")
	}
	switch magic & vfsCapRevisionMask {
	case vfsCapRevision1:
		if len(raw) < 12 {
			return 0, errors.New("a short revision 1 capability")
		}
		return uint64(binary.LittleEndian.Uint32(raw[4:8])), nil
	case vfsCapRevision2, vfsCapRevision3:
		if len(raw) < 20 {
			return 0, errors.New("a short revision 2/3 capability")
		}
		lo := binary.LittleEndian.Uint32(raw[4:8])
		hi := binary.LittleEndian.Uint32(raw[12:16])
		return uint64(lo) | uint64(hi)<<32, nil
	}
	return 0, errors.New("an unknown file capability revision")
}
