// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

// Files between the holder's Drive and their working files, through Drive's
// own picker (the shell opens it; the holder chooses there):
//
//	GET  /privasys/drive/pick/config   where the picker lives, for the shell
//	POST /privasys/drive/pick/open     copy picked files into the workspace
//	POST /privasys/drive/pick/save     save one workspace file into the picked folder
//
// On the INGRESS mux only, for the signed-in holder over the sealed session:
// the relay asserts X-Privasys-Sub, and ingressGuard strips it from anything
// that connects from inside this container, so neither a worker nor a command
// the agent runs can call these routes for anyone. The pick's grant ids come
// from the shell, go to Drive, and go nowhere else: they are not logged, not
// echoed in a response, and never reach dsh or the agent.
//
// Every file operation goes through an os.Root opened on the worker's
// workspace, so a name or a path cannot leave it, whatever symlinks the agent
// has planted, and a file is created only where none exists.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"github.com/Privasys/attested-harness/proxy/internal/capability"
)

const (
	// pickMaxBytes and pickMaxItems match the limits Drive enforces itself.
	pickMaxBytes = 100 << 20
	pickMaxItems = 20
	// pickInbox is the folder, inside the session's workspace, that picked
	// files are copied into.
	pickInbox = "From Drive"
)

// drivePicker carries what the routes need; the functions are seams for tests.
type drivePicker struct {
	client    *http.Client
	driveHost string
	appID     string
	signer    capability.Signer
	// enabled is HARNESS_DRIVE_PICK=1: on only once Drive serves its picker.
	enabled bool
	// holderToken mints the holder's own capability token for X-Drive-Holder-Grant.
	holderToken func(sub string) (string, error)
	// worker is the holder's running worker, nil when none.
	worker func(sub string) *Worker
	now    func() time.Time
}

// pickAppID is the app id as Drive's picker takes it: 32 lowercase hex.
func pickAppID(id string) string {
	return strings.ToLower(strings.ReplaceAll(id, "-", ""))
}

func registerDrivePickAPI(mux *http.ServeMux, p *drivePicker) {
	mux.HandleFunc("GET /privasys/drive/pick/config", func(w http.ResponseWriter, r *http.Request) {
		if pickSubject(w, r) == "" {
			return
		}
		// HARNESS_DRIVE_PICK=1 turns the feature on once Drive serves its
		// picker; until then the shell draws no button.
		ok := p.enabled && p.driveHost != "" && p.appID != "" && p.signer != nil
		out := map[string]any{"available": ok}
		if ok {
			out["drive_origin"] = "https://" + p.driveHost
			out["app_id"] = pickAppID(p.appID)
		}
		writeJSON(w, http.StatusOK, out)
	})

	mux.HandleFunc("POST /privasys/drive/pick/open", func(w http.ResponseWriter, r *http.Request) {
		sub := pickSubject(w, r)
		if sub == "" {
			return
		}
		var in struct {
			SessionID string                `json:"session_id"`
			Items     []capability.PickItem `json:"items"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&in); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the pick could not be read"})
			return
		}
		if len(in.Items) == 0 || len(in.Items) > pickMaxItems {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("pick between 1 and %d files", pickMaxItems)})
			return
		}
		wk, root, rel, msg := p.workspace(sub, in.SessionID)
		if msg != "" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": msg})
			return
		}
		defer root.Close()
		dir := filepath.Join(rel, pickInbox)
		if err := root.MkdirAll(dir, 0o755); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the folder for picked files could not be made"})
			return
		}
		chownUp(root, rel, dir, wk.UID)
		type saved struct {
			Name string `json:"name"`
			Path string `json:"path"`
			Size int64  `json:"size"`
		}
		type failed struct {
			Name  string `json:"name"`
			Error string `json:"error"`
		}
		var done []saved
		var errs []failed
		for _, item := range in.Items {
			name, ok := safeFileName(item.Name)
			if !ok {
				errs = append(errs, failed{Name: item.Name, Error: "the file name is not allowed"})
				continue
			}
			got, size, err := p.fetchInto(r, sub, root, dir, name, item, wk.UID)
			if err != nil {
				errs = append(errs, failed{Name: name, Error: err.Error()})
				continue
			}
			done = append(done, saved{Name: filepath.Base(got), Path: filepath.ToSlash(filepath.Join(wk.Workspace, got)), Size: size})
		}
		log.Printf("[drive-pick] open: %d file(s) copied, %d refused", len(done), len(errs))
		writeJSON(w, http.StatusOK, map[string]any{"saved": done, "errors": errs})
	})

	mux.HandleFunc("POST /privasys/drive/pick/save", func(w http.ResponseWriter, r *http.Request) {
		sub := pickSubject(w, r)
		if sub == "" {
			return
		}
		var in struct {
			Path string              `json:"path"`
			Item capability.PickItem `json:"item"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&in); err != nil || !in.Item.Valid() {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the pick could not be read"})
			return
		}
		wk, root, _, msg := p.workspace(sub, "")
		if msg != "" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": msg})
			return
		}
		defer root.Close()
		rel, ok := relInside(wk.Workspace, in.Path)
		if !ok {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "only a file in your working files can be saved to Drive"})
			return
		}
		name, size, code, err := p.saveFrom(r, sub, root, rel, in.Item, wk.UID)
		if err != nil {
			writeJSON(w, code, map[string]string{"error": err.Error()})
			return
		}
		log.Printf("[drive-pick] save: one file stored (%d bytes)", size)
		writeJSON(w, http.StatusCreated, map[string]any{"name": name, "size": size})
	})
}

// pickSubject is the signed-in holder, or "" after answering 401. A request
// from inside the container never carries one (ingressGuard).
func pickSubject(w http.ResponseWriter, r *http.Request) string {
	sub := r.Header.Get("X-Privasys-Sub")
	if sub == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "a signed-in session is required"})
	}
	return sub
}

// workspace opens the holder's workspace as a root and resolves the session's
// own workspace inside it ("" for the root itself when the session has none).
func (p *drivePicker) workspace(sub, sessionID string) (*Worker, *os.Root, string, string) {
	wk := p.worker(sub)
	if wk == nil || !wk.IsReady() || wk.Workspace == "" {
		return nil, nil, "", "your workspace is not running; open a session and try again"
	}
	root, err := os.OpenRoot(wk.Workspace)
	if err != nil {
		return nil, nil, "", "your workspace could not be opened"
	}
	rel := "."
	if sessionID != "" {
		dir := capability.WorkspaceOfSession(filepath.Join(wk.Home, "storages", "workspace.json"), wk.Sessions, sessionID)
		if r, ok := relInside(wk.Workspace, dir); ok && dir != "" {
			rel = r
		}
	}
	return wk, root, rel, ""
}

// relInside is path relative to base when it names something strictly inside
// it. The os.Root the result is used with enforces the same at open time.
func relInside(base, path string) (string, bool) {
	if base == "" || path == "" {
		return "", false
	}
	rel, err := filepath.Rel(filepath.Clean(base), filepath.Clean(filepath.FromSlash(path)))
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", false
	}
	return rel, true
}

// safeFileName is a picked file's name as a single path element, or false.
func safeFileName(name string) (string, bool) {
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || len(name) > 200 ||
		strings.ContainsAny(name, `/\`) || strings.HasPrefix(name, ".") {
		return "", false
	}
	for _, c := range name {
		if c == 0 || unicode.IsControl(c) {
			return "", false
		}
	}
	return name, true
}

// pickRequest builds one call to Drive's pick route with both tokens.
func (p *drivePicker) pickRequest(r *http.Request, sub, method string, item capability.PickItem, scope []string, body io.Reader) (*http.Request, error) {
	tok, err := capability.PickToken(p.signer, item, scope, p.now())
	if err != nil {
		return nil, err
	}
	holder, err := p.holderToken(sub)
	if err != nil {
		return nil, errors.New("your Drive is not connected to this harness")
	}
	req, err := http.NewRequestWithContext(r.Context(), method,
		"https://"+p.driveHost+"/v1/pick/"+url.PathEscape(item.GrantID)+"/content", body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "AppGrant "+tok)
	req.Header.Set("X-Drive-Holder-Grant", "AppGrant "+holder)
	req.Host = p.driveHost
	return req, nil
}

// pickFailure is what the holder reads for Drive's answer. It never carries
// Drive's body, which could name the grant.
func pickFailure(code int) (int, error) {
	switch code {
	case http.StatusUnauthorized:
		return http.StatusBadGateway, errors.New("Drive did not accept this harness's credentials")
	case http.StatusForbidden:
		return http.StatusForbidden, errors.New("Drive refused: the file was picked in another account, or this harness no longer has access to your Drive")
	case http.StatusGone:
		return http.StatusGone, errors.New("this pick was already used or has expired; pick again")
	case http.StatusRequestEntityTooLarge:
		return http.StatusRequestEntityTooLarge, errors.New("the file is larger than Drive accepts (100 MB)")
	}
	return http.StatusBadGateway, fmt.Errorf("Drive answered HTTP %d", code)
}

// fetchInto downloads one pick into dir under root, never over an existing
// file: a taken name gets " (2)", " (3)" and so on. Returns the path relative
// to root and the size.
func (p *drivePicker) fetchInto(r *http.Request, sub string, root *os.Root, dir, name string, item capability.PickItem, uid int) (string, int64, error) {
	if !item.Valid() {
		return "", 0, errors.New("the pick is incomplete")
	}
	req, err := p.pickRequest(r, sub, http.MethodGet, item, capability.PickScopeOpen, nil)
	if err != nil {
		return "", 0, err
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return "", 0, errors.New("Drive could not be reached")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, e := pickFailure(resp.StatusCode)
		return "", 0, e
	}
	if resp.ContentLength > pickMaxBytes {
		return "", 0, errors.New("the file is larger than 100 MB")
	}
	f, rel, err := createUnique(root, dir, name)
	if err != nil {
		return "", 0, err
	}
	n, err := io.Copy(f, io.LimitReader(resp.Body, pickMaxBytes+1))
	if err == nil && uid > 0 {
		// The open file itself, not its path, goes to the worker's uid.
		err = f.Chown(uid, uid)
	}
	cerr := f.Close()
	if err == nil && n > pickMaxBytes {
		err = errors.New("the file is larger than 100 MB")
	}
	if err == nil {
		err = cerr
	}
	if err != nil {
		_ = root.Remove(rel)
		if err.Error() == "the file is larger than 100 MB" {
			return "", 0, err
		}
		return "", 0, errors.New("the file could not be copied")
	}
	return rel, n, nil
}

// createUnique creates dir/name, or dir/"name (k).ext", exclusively.
func createUnique(root *os.Root, dir, name string) (*os.File, string, error) {
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for k := 1; k <= 100; k++ {
		candidate := name
		if k > 1 {
			candidate = fmt.Sprintf("%s (%d)%s", stem, k, ext)
		}
		rel := filepath.Join(dir, candidate)
		f, err := root.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err == nil {
			return f, rel, nil
		}
		if !errors.Is(err, os.ErrExist) {
			return nil, "", errors.New("the file could not be created in your workspace")
		}
	}
	return nil, "", errors.New("too many files with that name already")
}

// saveFrom streams one workspace file to Drive. Returns Drive's name for it.
//
// This process is more privileged than the worker, and it opens the file in
// a directory the worker controls. os.Root stops a symlink out, but not a
// hard link: a worker could link a file it cannot read (a secret of this
// process, another holder's file) into its workspace and have it uploaded.
// So the open file must be the worker's own and have no other name: its
// owner is the worker's uid and its link count is 1. uid is 0 only off the
// platform, where there is no worker uid to check against.
func (p *drivePicker) saveFrom(r *http.Request, sub string, root *os.Root, rel string, item capability.PickItem, uid int) (string, int64, int, error) {
	f, err := root.Open(rel)
	if err != nil {
		return "", 0, http.StatusNotFound, errors.New("the file is not in your working files")
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return "", 0, http.StatusBadRequest, errors.New("only a regular file can be saved")
	}
	if uid > 0 {
		owner, links, ok := fileOwnerLinks(st)
		if !ok || owner != uid || links != 1 {
			return "", 0, http.StatusForbidden, errors.New("only a file of your own working files, with no other name, can be saved")
		}
	}
	if st.Size() > pickMaxBytes {
		return "", 0, http.StatusRequestEntityTooLarge, errors.New("the file is larger than Drive accepts (100 MB)")
	}
	req, err := p.pickRequest(r, sub, http.MethodPut, item, capability.PickScopeSave, io.LimitReader(f, st.Size()))
	if err != nil {
		return "", 0, http.StatusBadRequest, err
	}
	req.ContentLength = st.Size()
	req.Header.Set("Content-Type", "application/octet-stream")
	resp, err := p.client.Do(req)
	if err != nil {
		return "", 0, http.StatusBadGateway, errors.New("Drive could not be reached")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		code, e := pickFailure(resp.StatusCode)
		return "", 0, code, e
	}
	var out struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&out)
	if out.Name == "" {
		out.Name = filepath.Base(rel)
	}
	if out.Size == 0 {
		out.Size = st.Size()
	}
	return out.Name, out.Size, 0, nil
}

// chownUp hands the folders from base down to dir to the worker's uid, so the
// agent can use what was copied there.
func chownUp(root *os.Root, base, dir string, uid int) {
	if uid <= 0 {
		return
	}
	rel, err := filepath.Rel(base, dir)
	if err != nil {
		return
	}
	cur := base
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		if part == "" || part == "." {
			continue
		}
		cur = filepath.Join(cur, part)
		_ = root.Lchown(cur, uid, uid)
	}
}

// newDrivePicker wires the routes to the storage capability (or, without one,
// the files.ai grant) for the holder token, and to the worker manager.
func newDrivePicker(client *http.Client, driveHost string, storage *capability.Broker) *drivePicker {
	p := &drivePicker{
		client:    client,
		driveHost: driveHost,
		appID:     os.Getenv("HARNESS_APP_ID"),
		enabled:   os.Getenv("HARNESS_DRIVE_PICK") == "1",
		now:       time.Now,
		worker: func(sub string) *Worker {
			if workerMgr == nil {
				return nil
			}
			return workerMgr.Get(sub)
		},
	}
	if storage != nil && storage.Enabled() {
		p.signer = storage
	}
	p.holderToken = func(sub string) (string, error) {
		if storage != nil && storage.Enabled() {
			if g := storage.Granted(sub); g.Usable() {
				ds, err := capability.NewDriveStore(client, driveHost, storage, g)
				if err == nil {
					return ds.HolderGrantToken()
				}
			}
		}
		if aiBroker != nil {
			if g := aiBroker.Granted(sub); g.UsableAI() {
				return capability.AIGrantToken(aiBroker, g)
			}
		}
		return "", errors.New("no Drive capability")
	}
	return p
}

// drivePick is set in main and mounted on the ingress mux.
var drivePick *drivePicker
