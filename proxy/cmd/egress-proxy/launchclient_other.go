// Copyright (c) Privasys. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0.

//go:build !unix

package main

import (
	"errors"
	"io"

	"github.com/Privasys/attested-harness/proxy/internal/workerlaunch"
)

type launched struct{ pid int }

func launchWorker(string, workerlaunch.Request, io.Writer) (*launched, error) {
	return nil, errors.New("the worker launcher runs on Linux only")
}

func (l *launched) Wait() error { return nil }
func (l *launched) Stop()       {}
