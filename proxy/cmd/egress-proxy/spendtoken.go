// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

// Spend tokens (acting-subject plan v2): naming the user who pays.
//
// Every attested leg the harness makes for a signed-in user (the model, the
// tools) is paid by that user, and the callee learns who from a SPEND TOKEN
// the identity provider issued to this harness for that user, bound to a
// key this process generated at boot, plus a per-request proof signed with
// that key for the callee's host. The callee's runtime verifies both and
// asserts the payer to the callee app; the token never reaches an app and
// a leaked proof is worth one call to one host for one minute.
//
// The user consented once, in the wallet, to "Privasys Harness may spend
// my credits, up to N a month". Without that consent, or while the identity
// provider cannot say, a paid leg is not sent at all: a leg that names nobody
// is billed to the harness app, that is to its owner. Free tool calls still
// go out and name the user as before.

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"enclave-os-mini/clients/go/spend"
)

var (
	spendSigner *spend.Signer
	// spendNoConsent throttles the "no consent" log per subject so a user
	// who never allowed spending does not flood the log every turn.
	spendNoConsent sync.Map // sub → time.Time
	// spendRequired is set on the platform, where a paid leg must name its
	// payer. Off platform nothing is billed.
	spendRequired bool
)

// errPayerUnknown is returned when a paid leg cannot name who pays for a
// reason other than a missing consent (spend.ErrNoConsent).
var errPayerUnknown = errors.New("the harness cannot confirm who pays right now")

// initSpendSigner arms the signer on platform. The app id comes from the
// runtime (PRIVASYS_APP_ID, the same value stamped at OID 3.6) and the
// issuer from PRIVASYS_ISSUER, which the runtime injects too.
func initSpendSigner(onPlatform bool) {
	if !onPlatform {
		return
	}
	spendRequired = true
	appID := os.Getenv("PRIVASYS_APP_ID")
	if appID == "" {
		appID = os.Getenv("HARNESS_APP_ID")
	}
	if appID == "" {
		log.Printf("[spend] no app id in the environment: paid legs are refused")
		return
	}
	// Reaching the identity provider is a plain HTTPS egress, never the
	// attested client (the IdP is not an enclave) and never the agent's
	// governed forward proxy (this is the proxy's own control-plane call).
	s, err := spend.NewSigner(appID, spend.IssuerFromEnv(os.Getenv),
		spend.WithHTTPClient(&http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{Proxy: nil}}))
	if err != nil {
		log.Printf("[spend] signer disabled: %v", err)
		return
	}
	spendSigner = s
	log.Printf("[spend] signer armed for app %s (key %s), publishing %s", s.AppID(), s.Kid(), spend.WellKnownPath)
}

// decorateSpend attaches the spend token + proof for sub to an outbound
// attested request. An error means the request names nobody: a paid leg must
// not be sent then, a free one may. The error is spend.ErrNoConsent when the
// user has not allowed this harness to spend, errPayerUnknown otherwise.
func decorateSpend(req *http.Request, sub string) error {
	if sub == "" {
		return nil // the harness's own call (the boot smoke): it pays as itself
	}
	if spendSigner == nil {
		if spendRequired {
			return errPayerUnknown
		}
		return nil
	}
	ctx, cancel := context.WithTimeout(req.Context(), 10*time.Second)
	defer cancel()
	err := spendSigner.Decorate(ctx, req, sub)
	if err == nil {
		spendNoConsent.Delete(sub)
		return nil
	}
	if errors.Is(err, spend.ErrNoConsent) {
		last, ok := spendNoConsent.Load(sub)
		spendNoConsent.Store(sub, time.Now())
		if !ok || time.Since(last.(time.Time)) > 10*time.Minute {
			log.Printf("[spend] user %.8s… has not allowed the harness to spend their credits; paid legs are refused", sub)
		}
		return spend.ErrNoConsent
	}
	log.Printf("[spend] token for %.8s… unavailable: %v", sub, err)
	return errPayerUnknown
}

// refuseUnpaidModelLeg answers a model call that cannot name its payer, in
// the shape dsh shows the person. Nothing of the turn has left the harness.
func refuseUnpaidModelLeg(w http.ResponseWriter, r *http.Request, sub string, err error) {
	status, body := http.StatusServiceUnavailable, payerUnknownBody()
	if errors.Is(err, spend.ErrNoConsent) {
		status, body = http.StatusPaymentRequired, spendConsentBody()
		if modelPaymentRefused != nil {
			// As for a 402 from the model: an agent's unattended run must
			// not go on asking (routines.go).
			modelPaymentRefused(sub, strings.TrimSpace(r.Header.Get(sessionHeader)))
		}
	}
	log.Printf("[egress-proxy] model leg: not sent, %v", err)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// unpaidToolMessage is what the model is told, and can relay, when a priced
// tool was not called because nobody could be named to pay for it.
func unpaidToolMessage(err error) string {
	if errors.Is(err, spend.ErrNoConsent) {
		return "This assistant is not yet allowed to spend the user's Privasys credits, so the paid tool was not called. " + allowSpendingHint
	}
	return "The harness cannot confirm who pays right now, so the paid tool was not called. Try again in a moment."
}

// spendConsentMissing reports whether the last leg for this subject went out
// unnamed because they have not allowed this harness to spend their credits.
// A callee's 402 that follows is then that, not a missing account, and is
// worded so (modelerror.go).
func spendConsentMissing(sub string) bool {
	last, ok := spendNoConsent.Load(sub)
	return ok && time.Since(last.(time.Time)) < 10*time.Minute
}

// spendStatus is the panel's view: whether this harness can name a payer,
// and the cap the acting user's token carries.
func spendStatus(sub string) map[string]any {
	if spendSigner == nil {
		return map[string]any{"armed": false}
	}
	out := map[string]any{"armed": true, "app_id": spendSigner.AppID(), "kid": spendSigner.Kid()}
	if sub != "" {
		out["cap"] = spendSigner.Cap(sub)
	}
	return out
}
