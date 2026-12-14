// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"strings"
	"testing"
)

const offeredPatch = `
- id: provider-deepseek-official
  config:
    models:
      - id: qwen4-35b-a3b-fp8
        name: Qwen4 35B (Privasys attested)
- id: agent-default-model
  config:
    model: qwen4-35b-a3b-fp8
`

func TestOfferedModels(t *testing.T) {
	got := offeredModels([]byte(offeredPatch))
	if len(got) != 1 || !got["qwen4-35b-a3b-fp8"] {
		t.Fatalf("offered = %v", got)
	}
	if offeredModels([]byte("- id: x\n  config: {}\n")) != nil {
		t.Fatal("a patch without models must give nil")
	}
}

func TestDropRetiredDefaultModel(t *testing.T) {
	offered := offeredModels([]byte(offeredPatch))
	layer := []byte("- id: agent-default-model\n  config:\n    model: qwen36-35b-a3b-fp8\n- id: permission\n  config:\n    defaultPreset: workspace-write\n")
	kept, dropped := dropRetiredDefaultModel(layer, offered)
	if !dropped || strings.Contains(string(kept), "qwen36") || !strings.Contains(string(kept), "workspace-write") {
		t.Fatalf("retired model kept or other entries lost: dropped=%v kept=%q", dropped, kept)
	}

	only := []byte("- id: agent-default-model\n  config:\n    model: qwen36-35b-a3b-fp8\n")
	if kept, dropped := dropRetiredDefaultModel(only, offered); !dropped || kept != nil {
		t.Fatalf("a layer left empty must be nil: %v %q", dropped, kept)
	}

	current := []byte("- id: agent-default-model\n  config:\n    model: qwen4-35b-a3b-fp8\n")
	if kept, dropped := dropRetiredDefaultModel(current, offered); dropped || string(kept) != string(current) {
		t.Fatalf("an offered model must be kept as is: %v %q", dropped, kept)
	}

	if kept, dropped := dropRetiredDefaultModel(layer, nil); dropped || string(kept) != string(layer) {
		t.Fatal("without an offered list nothing is dropped")
	}
}
