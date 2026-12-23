//go:build !linux

package main

import "net"

// The apps run on Android. Elsewhere only the tests build this.
func fromThisProcess(*net.TCPConn) bool { return true }
