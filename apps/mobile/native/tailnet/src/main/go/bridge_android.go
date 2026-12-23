package main

/*
#include <stdlib.h>
*/
import "C"

import "tailscale.com/net/netmon"

var app *tailnet

func init() {
	netmon.RegisterInterfaceGetter(systemInterfaces)
}

// T3Network comes before T3Open, and again after every change of network.
//
//export T3Network
func T3Network(snapshot *C.char) {
	route, list, err := parseNetwork(C.GoString(snapshot))
	if err != nil {
		return
	}
	interfaces.Store(&list)
	netmon.UpdateLastKnownDefaultRouteInterface(route)
	if app != nil {
		app.networkChanged()
	}
}

//export T3Open
func T3Open(dir, name *C.char) C.int {
	opened, port, err := open(C.GoString(dir), C.GoString(name))
	if err != nil {
		return 0
	}
	app = opened
	return C.int(port)
}

//export T3Need
func T3Need(next C.int) { app.set(need(next)) }

//export T3Status
func T3Status(login C.int) *C.char { return C.CString(app.status(login != 0)) }
