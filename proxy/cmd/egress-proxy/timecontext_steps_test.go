// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"strings"
	"testing"
)

// A later step of a Messages turn: the turn's user message (with its time
// reading), the model's tool call, and the tool's result.
func laterStep(reading string) map[string]any {
	return map[string]any{
		"model": "qwen4-35b-a3b-fp8",
		"messages": []any{
			map[string]any{"role": "user", "content": []any{
				map[string]any{"type": "text", "text": "what is the weather in London?"},
				map[string]any{"type": "text", "text": timeContextWrapped(reading)},
			}},
			map[string]any{"role": "assistant", "content": []any{
				map[string]any{"type": "tool_use", "id": "call_1", "name": "web_search", "input": map[string]any{"query": "London weather"}},
			}},
			map[string]any{"role": "user", "content": []any{
				map[string]any{"type": "tool_result", "tool_use_id": "call_1", "content": "sunny"},
			}},
		},
	}
}

func TestTimeContext_LaterStepReadsTheTurnMessage(t *testing.T) {
	if got := trailingTimeContext(laterStep(timeText)); !strings.HasPrefix(got, timeText) {
		t.Fatalf("a later step's reading was not found in the turn's message: %q", got)
	}
}

func TestTimeContext_ReplayPinsTheTurnMessageOnLaterSteps(t *testing.T) {
	recorded := laterStep(timeText)
	replay := laterStep("Time sampled while preparing turn 3, step 1: 2026-12-14T23:54:49Z\nElapsed since the preceding model-visible message: 1s.")
	normaliseTimeContext(replay, trailingTimeContext(recorded))
	if promptDigest(replay) != promptDigest(recorded) {
		t.Fatal("after normalising, a later step must carry the recorded reading in the turn's message")
	}
	if n := len(replay["messages"].([]any)); n != 3 {
		t.Fatalf("no message may be added or removed: %d", n)
	}
}

func TestTimeContext_LaterStepWithoutRecordedReadingIsLeftAlone(t *testing.T) {
	replay := laterStep(timeText)
	before := promptDigest(replay)
	normaliseTimeContext(replay, "")
	if promptDigest(replay) != before {
		t.Fatal("a record without a reading for a later step must not remove the turn's reading")
	}
}
