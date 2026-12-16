// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package capability

// Drive picks: the one-off grants Drive makes when the holder chooses files
// (open) or a folder (save) in Drive's own picker. A pick names one file or
// one folder, is used once, and expires within minutes; Drive binds it to the
// binding key of the holder's existing capability for this app, so the token
// below is signed by the same runtime-held key as every other AppGrant token.
//
// On every pick call the holder's own capability token travels beside the
// pick's (X-Drive-Holder-Grant): Drive refuses the pick unless both are signed
// by the same bound key and both were made by the same person, so a pick made
// in Drive by one account can never be redeemed for another account's harness.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"
)

// PickItem is one grant from Drive's picker result, as the shell hands it to
// this process. The grant id is a bearer-like secret until used: it is never
// logged, echoed, or shown to the agent.
type PickItem struct {
	GrantID     string `json:"grant_id"`
	TenantID    string `json:"tenant_id"`
	NodeID      string `json:"node_id"`
	Name        string `json:"name"`
	Size        int64  `json:"size,omitempty"`
	ExpiresUnix int64  `json:"expires_unix"`
}

// Valid reports whether the item carries what a token needs.
func (p PickItem) Valid() bool {
	return pickID(p.GrantID) && pickID(p.TenantID) && pickID(p.NodeID) && p.ExpiresUnix > 0
}

// pickID accepts the identifier shapes Drive issues (uuids, hex, base64url),
// so nothing else can be spliced into a URL path or a token.
func pickID(s string) bool {
	if s == "" || len(s) > 128 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// PickScopeOpen and PickScopeSave are the scopes a pick token asks for. Drive
// checks them against the pick grant's own mode.
var (
	PickScopeOpen = []string{"read"}
	PickScopeSave = []string{"create"}
)

// PickToken mints the AppGrant credential for one pick: jti is the pick's
// grant id, sub its tenant, node its file (open) or folder (save), and the
// expiry never outlives the pick.
func PickToken(signer Signer, item PickItem, scope []string, now time.Time) (string, error) {
	if !item.Valid() {
		return "", errors.New("capability: the pick is incomplete")
	}
	if signer == nil {
		return "", errors.New("capability: no signer for the binding key")
	}
	pk := signer.PublicKeyB64()
	if pk == "" {
		return "", errors.New("capability: the binding key's public half is not available from the runtime")
	}
	now = now.UTC()
	exp := now.Add(tokenTTL).Unix()
	if item.ExpiresUnix < exp {
		exp = item.ExpiresUnix
	}
	if exp <= now.Unix() {
		return "", errors.New("capability: the pick has expired")
	}
	body, err := json.Marshal(envelope{
		Iss:   grantIssuer,
		Aud:   grantAudience,
		Sub:   item.TenantID,
		Node:  item.NodeID,
		Scope: scope,
		JTI:   item.GrantID,
		Iat:   now.Unix(),
		Exp:   exp,
		PK:    pk,
	})
	if err != nil {
		return "", err
	}
	sig, err := signer.Sign(body)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(body) + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

// HolderGrantToken mints the holder's own storage capability token, sent
// beside a pick token so Drive can match the two.
func (d *DriveStore) HolderGrantToken() (string, error) { return d.token([]string{"read"}) }
