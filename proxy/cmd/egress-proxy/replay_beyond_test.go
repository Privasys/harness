// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"strings"
	"testing"
)

// A call beyond the recorded turn keeps the recorded seed and strict mode.
func TestReplayBeyondKeepsRecordedPins(t *testing.T) {
	book := newSamplingBook()
	plan := &replayPlan{
		Of:    replayOf{Session: "src", Turn: 1},
		Steps: []replayStep{{samplingPins: samplingPins{Seed: i64(123456)}, MessagesCount: 1, ToolsCount: 1}},
	}
	book.merge("alice", "child", nil, false, plan, true)

	first := prepareModelCall(messagesRequest(t, "child", messagesBody(t, false)), book, "alice")
	if bodyOf(t, first)["seed"] != float64(123456) {
		t.Fatal("the recorded step's seed was not applied")
	}
	beyond := prepareModelCall(messagesRequest(t, "child", messagesBody(t, false)), book, "alice")
	if bodyOf(t, beyond)["seed"] != float64(123456) {
		t.Fatalf("a call beyond the record drew its own seed: %v", bodyOf(t, beyond)["seed"])
	}
	if beyond.Header.Get("X-Privasys-Reproducibility") != "strict" {
		t.Fatal("a call beyond the record must stay strict")
	}
	call := modelCallOf(beyond)
	if call == nil || call.ReplaySkipped != replaySkipBeyond || call.PromptMatch != nil {
		t.Fatal("a call beyond the record must be named as such, with no prompt verdict")
	}
}

func TestPromptPartsExplainNamesTheMessage(t *testing.T) {
	c := &promptPartsCache{parts: map[string][]promptPart{}}
	rec := map[string]any{"model": "m", "messages": []any{
		map[string]any{"role": "user", "content": "hi"},
		map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "thinking", "thinking": "a", "signature": "x"}}},
	}}
	c.remember("rec", splitPrompt(rec))
	now := map[string]any{"model": "m", "messages": []any{
		map[string]any{"role": "user", "content": "hi"},
		map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "thinking", "thinking": "a", "signature": "y"}}},
	}}
	got := c.explain("rec", splitPrompt(now))
	if !strings.Contains(got, "messages[1] differs, first at block 0") || !strings.Contains(got, "thinking(signature,thinking)") {
		t.Fatalf("explain = %q", got)
	}
	for _, p := range splitPrompt(rec) {
		if strings.Contains(got, p.Digest) {
			t.Fatal("a part digest must never be logged")
		}
	}
	if strings.Contains(got, "\"x\"") || strings.Contains(got, "\"y\"") {
		t.Fatal("content must never be logged")
	}
	c.remember("sys", splitPrompt(map[string]any{"model": "m", "system": "persona A"}))
	if got := c.explain("sys", splitPrompt(map[string]any{"model": "m", "system": "persona B"})); got != "system differs" {
		t.Fatalf("explain = %q", got)
	}
	if !strings.Contains(c.explain("unknown", splitPrompt(now)), "not in this process") {
		t.Fatal("an unknown record must say so")
	}
}

func TestPromptPartsExplainNamesTheKey(t *testing.T) {
	c := &promptPartsCache{parts: map[string][]promptPart{}}
	mk := func(input string) map[string]any {
		return map[string]any{"messages": []any{map[string]any{"role": "assistant", "content": []any{
			map[string]any{"type": "tool_use", "id": "call_1", "name": "search", "input": map[string]any{"q": input}},
		}}}}
	}
	c.remember("rec", splitPrompt(mk("a")))
	got := c.explain("rec", splitPrompt(mk("b")))
	if !strings.Contains(got, "first at block 0, key input") {
		t.Fatalf("explain = %q", got)
	}
}

// A thinking block's signature is random per block and never reaches the
// model: it must not move the digest.
func TestPromptView_IgnoresThinkingSignature(t *testing.T) {
	mk := func(sig string) map[string]any {
		return map[string]any{"model": "m", "messages": []any{
			map[string]any{"role": "user", "content": "hi"},
			map[string]any{"role": "assistant", "content": []any{
				map[string]any{"type": "thinking", "thinking": "same", "signature": sig},
			}},
		}}
	}
	a, b := mk("0f1e"), mk("9a8b")
	if promptDigest(promptView(a)) != promptDigest(promptView(b)) {
		t.Fatal("the signature moved the digest")
	}
	if a["messages"].([]any)[1].(map[string]any)["content"].([]any)[0].(map[string]any)["signature"] != "0f1e" {
		t.Fatal("the request itself must keep its signature")
	}
	c := mk("0f1e")
	c["messages"].([]any)[1].(map[string]any)["content"].([]any)[0].(map[string]any)["thinking"] = "other"
	if promptDigest(promptView(a)) == promptDigest(promptView(c)) {
		t.Fatal("the thinking text must still count")
	}
}
