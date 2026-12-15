// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
)

// Where a replayed prompt left the recorded one.
//
// A replay step whose prompt digest differs from the record says only that
// something differs. To find what, the proxy keeps, for the prompts it saw
// recently, a digest per part (model, system, tools, the other request keys,
// and each message), and on a mismatch it names the first part that differs
// and the block types of that message on both sides, with the first block
// that differs. The digests stay in memory and are compared there: the log
// names parts, roles, block types and key names only, never a digest or any
// content, since a digest of one short part could be confirmed by guessing. The record lives in memory, so it serves
// replays made while this process runs, which is when they are made.

const promptPartsMax = 512

type promptPartsCache struct {
	mu    sync.Mutex
	parts map[string][]promptPart
	order []string
}

type promptPart struct {
	Name   string
	Digest string
	Shape  string   // role and block types, for a message
	Blocks []string // a digest per content block, for a message
	// Keys holds, per content block, a digest per key, so a difference can
	// be named down to the key.
	Keys []map[string]string
}

var promptParts = &promptPartsCache{parts: map[string][]promptPart{}}

func digestOf(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])[:12]
}

// messageShape lists a message's role and block types, with a tool block's
// name or id kind, never its content.
func messageShape(m any) string {
	mm, ok := m.(map[string]any)
	if !ok {
		return "?"
	}
	role, _ := mm["role"].(string)
	switch c := mm["content"].(type) {
	case string:
		return role + ":string"
	case []any:
		types := make([]string, 0, len(c))
		for _, p := range c {
			pm, _ := p.(map[string]any)
			t, _ := pm["type"].(string)
			keys := make([]string, 0, len(pm))
			for k := range pm {
				if k != "type" {
					keys = append(keys, k)
				}
			}
			types = append(types, t+"("+strings.Join(sortedStrings(keys), ",")+")")
		}
		return role + ":[" + strings.Join(types, " ") + "]"
	}
	return role + ":?"
}

func sortedStrings(s []string) []string {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
	return s
}

// splitPrompt digests the parts promptDigest covers, in a fixed order.
func splitPrompt(body map[string]any) []promptPart {
	var out []promptPart
	for _, k := range []string{"model", "system", "tools", "tool_choice", "thinking", "reasoning_effort", "response_format"} {
		if v, ok := body[k]; ok {
			out = append(out, promptPart{Name: k, Digest: digestOf(v)})
		}
	}
	if msgs, ok := body["messages"].([]any); ok {
		for i, m := range msgs {
			p := promptPart{Name: fmt.Sprintf("messages[%d]", i), Digest: digestOf(m), Shape: messageShape(m)}
			if mm, ok := m.(map[string]any); ok {
				if c, ok := mm["content"].([]any); ok {
					for _, b := range c {
						p.Blocks = append(p.Blocks, digestOf(b))
						keys := map[string]string{}
						if bm, ok := b.(map[string]any); ok {
							for k, v := range bm {
								keys[k] = digestOf(v)
							}
						}
						p.Keys = append(p.Keys, keys)
					}
				}
			}
			out = append(out, p)
		}
	}
	return out
}

func (c *promptPartsCache) remember(digest string, parts []promptPart) {
	if digest == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.parts[digest]; ok {
		return
	}
	c.parts[digest] = parts
	c.order = append(c.order, digest)
	if len(c.order) > promptPartsMax {
		delete(c.parts, c.order[0])
		c.order = c.order[1:]
	}
}

// explain names the first part where `got` leaves the recorded prompt.
func (c *promptPartsCache) explain(recorded string, got []promptPart) string {
	c.mu.Lock()
	want, ok := c.parts[recorded]
	c.mu.Unlock()
	if !ok {
		return "the recorded prompt is not in this process's memory"
	}
	byName := map[string]promptPart{}
	for _, p := range want {
		byName[p.Name] = p
	}
	for _, p := range got {
		w, ok := byName[p.Name]
		if !ok {
			return fmt.Sprintf("%s is new (%s)", p.Name, p.Shape)
		}
		if w.Digest != p.Digest {
			if p.Shape != "" || w.Shape != "" {
				where := ""
				for j := 0; j < len(p.Blocks) && j < len(w.Blocks); j++ {
					if p.Blocks[j] != w.Blocks[j] {
						where = fmt.Sprintf(", first at block %d", j)
						if j < len(p.Keys) && j < len(w.Keys) {
							if k := firstDifferingKey(w.Keys[j], p.Keys[j]); k != "" {
								where += ", key " + k
							}
						}
						break
					}
				}
				if where == "" && len(p.Blocks) != len(w.Blocks) {
					where = fmt.Sprintf(", block count %d now %d", len(w.Blocks), len(p.Blocks))
				}
				return fmt.Sprintf("%s differs%s: recorded %s, now %s", p.Name, where, w.Shape, p.Shape)
			}
			return p.Name + " differs"
		}
		delete(byName, p.Name)
	}
	for name := range byName {
		return name + " is missing"
	}
	return "every part matches, so the difference is in a key the digest covers but the parts do not"
}

// firstDifferingKey names, in key order, the first key whose value differs
// between two blocks, or that only one of them has.
func firstDifferingKey(a, b map[string]string) string {
	keys := make([]string, 0, len(a)+len(b))
	seen := map[string]bool{}
	for k := range a {
		keys, seen[k] = append(keys, k), true
	}
	for k := range b {
		if !seen[k] {
			keys = append(keys, k)
		}
	}
	for _, k := range sortedStrings(keys) {
		if a[k] != b[k] {
			return k
		}
	}
	return ""
}
