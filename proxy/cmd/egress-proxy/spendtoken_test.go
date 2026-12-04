// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"enclave-os-mini/clients/go/spend"
)

// withIssuer arms the signer against an identity provider that answers every
// token request with status.
func withIssuer(t *testing.T, status int) {
	t.Helper()
	idp := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"spend_token": "tok", "expires_in": 3600})
	}))
	t.Cleanup(idp.Close)
	s, err := spend.NewSigner("be129fce28d740bf85d044a94a78ed43", idp.URL, spend.WithHTTPClient(idp.Client()))
	if err != nil {
		t.Fatal(err)
	}
	spendSigner, spendRequired = s, true
	t.Cleanup(func() { spendSigner, spendRequired = nil, false; spendNoConsent.Clear() })
}

func TestDecorateSpendSaysWhoPaysOrWhyNot(t *testing.T) {
	req := func() *http.Request { return httptest.NewRequest("POST", "https://model.example/v1/messages", nil) }

	withIssuer(t, http.StatusOK)
	r := req()
	if err := decorateSpend(r, "user"); err != nil || r.Header.Get(spend.HeaderToken) == "" || r.Header.Get(spend.HeaderProof) == "" {
		t.Fatalf("consent: err=%v headers=%v", err, r.Header)
	}
	withIssuer(t, http.StatusForbidden)
	r = req()
	if err := decorateSpend(r, "user"); !errors.Is(err, spend.ErrNoConsent) || r.Header.Get(spend.HeaderToken) != "" {
		t.Fatalf("no consent: err=%v headers=%v", err, r.Header)
	}
	withIssuer(t, http.StatusBadGateway)
	if err := decorateSpend(req(), "user"); !errors.Is(err, errPayerUnknown) {
		t.Fatalf("identity provider down: err=%v", err)
	}
	// On the platform without a signer nobody can be named.
	spendSigner = nil
	if err := decorateSpend(req(), "user"); !errors.Is(err, errPayerUnknown) {
		t.Fatalf("no signer on the platform: err=%v", err)
	}
	// A caller nobody knows is nobody's bill.
	withIssuer(t, http.StatusOK)
	if err := decorateSpend(req(), ""); !errors.Is(err, errPayerUnknown) {
		t.Fatalf("no subject on the platform: %v", err)
	}
	spendSigner, spendRequired = nil, false
	if err := decorateSpend(req(), "user"); err != nil {
		t.Fatalf("off platform: %v", err)
	}
}

func TestRefuseUnpaidModelLeg(t *testing.T) {
	paused := ""
	modelPaymentRefused = func(sub, _ string) { paused = sub }
	defer func() { modelPaymentRefused = nil }()

	rec := httptest.NewRecorder()
	refuseUnpaidModelLeg(rec, httptest.NewRequest("POST", "/model/v1/messages", nil), "user", spend.ErrNoConsent)
	if rec.Code != http.StatusPaymentRequired || !strings.Contains(rec.Body.String(), "was not sent") ||
		!strings.Contains(rec.Body.String(), "sign in again") || paused != "user" {
		t.Fatalf("no consent: %d %s paused=%q", rec.Code, rec.Body, paused)
	}
	paused = ""
	rec = httptest.NewRecorder()
	refuseUnpaidModelLeg(rec, httptest.NewRequest("POST", "/model/v1/messages", nil), "user", errPayerUnknown)
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "Try again") || paused != "" {
		t.Fatalf("payer unknown: %d %s paused=%q", rec.Code, rec.Body, paused)
	}
}

// A priced tool is never called without a payer; a free call still is.
func TestPricedToolNeedsAPayer(t *testing.T) {
	calls := 0
	tool := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++ }))
	defer tool.Close()
	host := strings.TrimPrefix(tool.URL, "https://")
	in := httptest.NewRequest("POST", "/mcp/web_search", nil)

	withIssuer(t, http.StatusForbidden)
	_, _, _, err := callTool(in, tool.Client(), host, "search", []byte(`{}`), "5 credits", "user")
	var unpaid unpaidToolError
	if !errors.As(err, &unpaid) || calls != 0 || !strings.Contains(unpaidToolMessage(unpaid.error), "sign in again") {
		t.Fatalf("priced, no consent: err=%v calls=%d", err, calls)
	}
	if _, _, _, err := callTool(in, tool.Client(), host, "search", []byte(`{}`), "", "user"); err != nil || calls != 1 {
		t.Fatalf("free: err=%v calls=%d", err, calls)
	}
	withIssuer(t, http.StatusOK)
	if _, _, _, err := callTool(in, tool.Client(), host, "search", []byte(`{}`), "5 credits", "user"); err != nil || calls != 2 {
		t.Fatalf("priced with consent: err=%v calls=%d", err, calls)
	}
	if _, _, _, err := callTool(in, tool.Client(), host, "search", []byte(`{}`), "5 credits", ""); !errors.As(err, &unpaid) || calls != 2 {
		t.Fatalf("priced, no subject: err=%v calls=%d", err, calls)
	}
}
