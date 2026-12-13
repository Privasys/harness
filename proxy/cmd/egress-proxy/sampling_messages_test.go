// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// messagesBody is the shape dsh's Messages serializer sends: a top-level
// system prompt, block-list content, and the time reading merged into the
// last user message as its own <system-reminder> text block.
func messagesBody(t *testing.T, withTime bool) []byte {
	t.Helper()
	user := []any{map[string]any{"type": "text", "text": "what is the weather in London?"}}
	if withTime {
		user = append(user, map[string]any{"type": "text", "text": timeContextWrapped(timeText)})
	}
	body := map[string]any{
		"model":      "qwen4-35b-a3b-fp8",
		"system":     "persona",
		"max_tokens": 8192,
		"stream":     true,
		"messages":   []any{map[string]any{"role": "user", "content": user}},
		"tools":      []any{map[string]any{"name": "web_search", "input_schema": map[string]any{"type": "object"}}},
	}
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func messagesRequest(t *testing.T, session string, raw []byte) *http.Request {
	t.Helper()
	r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:9411"+modelPath, bytes.NewReader(raw))
	r.ContentLength = int64(len(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set(sessionHeader, session)
	return r
}

// The regression: from the move to the Messages route, pinned sessions ran
// unpinned and on the shared KV cache, so no turn was replayable.
func TestPrepareModelCall_MessagesRouteAppliesPins(t *testing.T) {
	book := newSamplingBook()
	book.merge("alice", "session-1", &samplingPins{Seed: i64(123456)}, true, nil, false)
	r := prepareModelCall(messagesRequest(t, "session-1", messagesBody(t, true)), book, "alice")
	got := bodyOf(t, r)
	if got["seed"] != float64(123456) {
		t.Fatalf("seed not applied on the Messages route: %v", got["seed"])
	}
	if r.Header.Get("X-Privasys-Reproducibility") != "strict" {
		t.Fatal("a pinned Messages call must ask for strict KV-cache mode")
	}
	call := modelCallOf(r)
	if call == nil || call.Pins == nil || *call.Pins.Seed != 123456 {
		t.Fatal("call record does not carry the applied pins")
	}
	if call.TimeContext != timeText+"\n</system-reminder>" {
		t.Fatalf("time context not recorded from the trailing block: %q", call.TimeContext)
	}
	if call.MessagesCount != 1 || call.ToolsCount != 1 {
		t.Fatalf("shape = %d/%d", call.MessagesCount, call.ToolsCount)
	}
}

func TestPrepareModelCall_MessagesUnpinnedStaysDefault(t *testing.T) {
	book := newSamplingBook()
	r := prepareModelCall(messagesRequest(t, "session-1", messagesBody(t, false)), book, "alice")
	if _, ok := bodyOf(t, r)["seed"]; ok {
		t.Fatal("no pins were set, yet seed was injected")
	}
	if r.Header.Get("X-Privasys-Reproducibility") != "" {
		t.Fatal("an unpinned call must keep the shared cache")
	}
}

func TestPromptDigest_CoversSystemPrompt(t *testing.T) {
	var a, b map[string]any
	_ = json.Unmarshal(messagesBody(t, false), &a)
	_ = json.Unmarshal(messagesBody(t, false), &b)
	b["system"] = "another persona"
	if promptDigest(a) == promptDigest(b) {
		t.Fatal("the Messages system prompt conditions the model and must change the digest")
	}
}

func TestNormaliseTimeContext_MessagesBlocks(t *testing.T) {
	recorded := "Time sampled while preparing turn 3, step 1: 2026-09-08T10:05:00Z\nElapsed since the preceding model-visible message: 1s.\n</system-reminder>"
	lastUser := func(body map[string]any) map[string]any {
		msgs := body["messages"].([]any)
		return msgs[len(msgs)-1].(map[string]any)
	}

	// Replaced in place, the wrapper kept.
	var body map[string]any
	_ = json.Unmarshal(messagesBody(t, true), &body)
	normaliseTimeContext(body, recorded)
	if got := trailingTimeContext(body); got != recorded {
		t.Fatalf("replace: %q", got)
	}
	if n := len(lastUser(body)["content"].([]any)); n != 2 {
		t.Fatalf("replace: %d blocks", n)
	}

	// Appended as a block, never as a second user message in a row.
	_ = json.Unmarshal(messagesBody(t, false), &body)
	normaliseTimeContext(body, recorded)
	if n := len(body["messages"].([]any)); n != 1 {
		t.Fatalf("append: %d messages", n)
	}
	if got := trailingTimeContext(body); got != recorded {
		t.Fatalf("append: %q", got)
	}
	blocks := lastUser(body)["content"].([]any)
	if text := blocks[1].(map[string]any)["text"].(string); text != "<system-reminder>\n"+recorded {
		t.Fatalf("append wrapper: %q", text)
	}

	// Removed: the block goes, the user's own text stays.
	_ = json.Unmarshal(messagesBody(t, true), &body)
	normaliseTimeContext(body, "")
	if got := trailingTimeContext(body); got != "" {
		t.Fatalf("remove: %q", got)
	}
	blocks = lastUser(body)["content"].([]any)
	if len(blocks) != 1 || blocks[0].(map[string]any)["text"] != "what is the weather in London?" {
		t.Fatalf("remove: %v", blocks)
	}
}
