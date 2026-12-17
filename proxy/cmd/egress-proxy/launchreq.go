// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"fmt"
	"os"
	"path"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

// launchRequest is what the root launcher is asked for a worker: its key,
// its uid, the holder folder's id when its roots are there, and its tokens.
// The launcher derives the roots itself (workerlaunch.LayoutFor); a worker
// whose roots this process laid out elsewhere is refused here, so the two
// never disagree about which paths a worker may write.
func (m *WorkerManager) launchRequest(w *Worker, kind string) (workerlaunch.Request, error) {
	req := workerlaunch.Request{Op: workerlaunch.OpStart, Kind: kind, UID: w.UID, Key: w.Key}
	if w.holder {
		if path.Dir(w.Dir) != workerlaunch.HoldersDir {
			return req, fmt.Errorf("the holder folder %s is not under %s; the launcher would not grant it", w.Dir, workerlaunch.HoldersDir)
		}
		req.Holder = path.Base(w.Dir)
	}
	want := workerlaunch.LayoutFor(os.Getenv, w.Key, req.Holder)
	got := workerlaunch.Layout{Dir: w.Dir, Workspace: w.Workspace, Home: w.Home, Sessions: w.Sessions, Skills: w.Skills}
	if got != want {
		return req, fmt.Errorf("the worker's roots %+v are not the launcher's %+v", got, want)
	}
	if kind == workerlaunch.KindDsh {
		req.Bearer, req.Ingress = w.Token, w.Ingress
	}
	if err := workerlaunch.ValidateStart(req); err != nil {
		return req, err
	}
	return req, nil
}
