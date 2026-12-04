// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

package main

import (
	"bytes"
	"io"
	"regexp"
	"sync"
)

// urlToken matches the token dsh prints in its own address at start
// ("dsh web: http://127.0.0.1:3081/?token=…").
var urlToken = regexp.MustCompile(`([?&]token=)[^&\s"']+`)

// maxRedactLine bounds the buffered line: a longer one is written in pieces.
const maxRedactLine = 64 << 10

// tokenRedactor writes whole lines to out with tokens in URLs blanked. dsh's
// address is loopback only, but a credential does not belong in a log.
type tokenRedactor struct {
	out io.Writer
	mu  sync.Mutex
	buf []byte
}

// Flush writes what is left of a last line without a newline: a crash message
// may end there. Called once the process has ended.
func (t *tokenRedactor) Flush() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.buf) > 0 {
		_, _ = t.out.Write(append(urlToken.ReplaceAll(t.buf, []byte("${1}…")), '\n'))
		t.buf = t.buf[:0]
	}
}

func (t *tokenRedactor) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	for {
		n := bytes.IndexByte(t.buf, '\n') + 1
		if n == 0 {
			if len(t.buf) < maxRedactLine {
				return len(p), nil
			}
			n = len(t.buf)
		}
		line := urlToken.ReplaceAll(t.buf[:n], []byte("${1}…"))
		t.buf = append(t.buf[:0], t.buf[n:]...)
		if _, err := t.out.Write(line); err != nil {
			return len(p), err
		}
	}
}
