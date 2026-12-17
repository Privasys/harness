// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

// Worker trees are reached through an os.Root at their PARENT, never by
// path: the per-user scratch root and the sessions tmpfs (both this
// process's, execute-only to the workers) and the runtime's holder folders.
// A worker owns what is below its own directory and could plant a link
// there; os.Root keeps every operation inside the parent, and each component
// of the worker's path is refused if it is a link, so a write made with this
// process's capabilities cannot be steered into another user's tree inside
// the same parent either. No process of the worker's uid runs while this
// happens: the root launcher ends every one before it reports a worker gone.

// workerParents are the directories a worker's roots may be under.
func workerParents() []string {
	return []string{
		filepath.Clean(envOr("HARNESS_USERS_DIR", "/var/tmp/privasys-users")),
		filepath.Clean(envOr("HARNESS_SESSIONS_TMPFS", "/dev/shm/privasys-users")),
		workerlaunch.HoldersDir,
	}
}

// workerPath is a worker path opened at its parent.
type workerPath struct {
	root *os.Root
	rel  string // slash-separated, relative to root
}

func (p workerPath) Close() { p.root.Close() }

// openWorkerPath opens abs at the parent it is under, refusing a path under
// none of them, one that climbs out, and one with a link in any existing
// component (the last included unless finalLinkOK).
func openWorkerPath(abs string, finalLinkOK bool) (workerPath, error) {
	abs = filepath.Clean(abs)
	for _, parent := range workerParents() {
		rel, err := filepath.Rel(parent, abs)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			continue
		}
		r, err := os.OpenRoot(parent)
		if err != nil {
			return workerPath{}, err
		}
		p := workerPath{root: r, rel: filepath.ToSlash(rel)}
		parts := strings.Split(p.rel, "/")
		for i := range parts {
			if i == len(parts)-1 && finalLinkOK {
				break
			}
			fi, err := r.Lstat(strings.Join(parts[:i+1], "/"))
			if errors.Is(err, fs.ErrNotExist) {
				break
			}
			if err != nil {
				r.Close()
				return workerPath{}, err
			}
			if fi.Mode()&fs.ModeSymlink != 0 {
				r.Close()
				return workerPath{}, fmt.Errorf("%s: %s is a link; a worker's roots are never followed through one", abs, strings.Join(parts[:i+1], "/"))
			}
		}
		return p, nil
	}
	return workerPath{}, fmt.Errorf("%s is under none of the worker parents", abs)
}

// mkdirWorker makes abs (and what is missing above it) through its parent.
func mkdirWorker(abs string, perm fs.FileMode) error {
	p, err := openWorkerPath(abs, false)
	if err != nil {
		return err
	}
	defer p.Close()
	return p.root.MkdirAll(p.rel, perm)
}

// removeAllWorker removes abs through its parent. A link at abs itself is
// removed as a link, never followed.
func removeAllWorker(abs string) error {
	p, err := openWorkerPath(abs, true)
	if err != nil {
		return err
	}
	defer p.Close()
	return p.root.RemoveAll(p.rel)
}

// removeWorkerFile removes one entry at abs through its parent (a link as a
// link), reporting whether there was one.
func removeWorkerFile(abs string) (bool, error) {
	p, err := openWorkerPath(abs, true)
	if err != nil {
		return false, err
	}
	defer p.Close()
	if _, err := p.root.Lstat(p.rel); err != nil {
		return false, nil
	}
	return true, p.root.Remove(p.rel)
}

// writeWorkerFile writes a regular file at abs through its parent.
func writeWorkerFile(abs string, data []byte, perm fs.FileMode, uid int) error {
	p, err := openWorkerPath(abs, false)
	if err != nil {
		return err
	}
	defer p.Close()
	if err := p.root.WriteFile(p.rel, data, perm); err != nil {
		return err
	}
	if uid != 0 {
		return p.root.Lchown(p.rel, uid, uid)
	}
	return nil
}

// readWorkerFile reads abs through its parent, only if it is a regular file.
func readWorkerFile(abs string) ([]byte, error) {
	p, err := openWorkerPath(abs, false)
	if err != nil {
		return nil, err
	}
	defer p.Close()
	fi, err := p.root.Lstat(p.rel)
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", abs)
	}
	return p.root.ReadFile(p.rel)
}

// chownTree hands a tree to the worker's uid, through its parent, never
// following a link. The first failure is returned rather than swallowed: a
// chown the runtime refuses is a layout problem the operator must see, not
// something dsh should discover as EACCES.
func chownTree(abs string, uid int) error {
	p, err := openWorkerPath(abs, false)
	if err != nil {
		return err
	}
	defer p.Close()
	var first error
	_ = fs.WalkDir(p.root.FS(), p.rel, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if err := p.root.Lchown(path, uid, uid); err != nil && first == nil {
			first = fmt.Errorf("chown %s to %d: %w", path, uid, err)
		}
		return nil
	})
	return first
}
