package main

/*
#include <stdlib.h>
*/
import "C"

import "tailscale.com/net/netmon"

func init() {
	netmon.RegisterInterfaceGetter(systemInterfaces)
}

//export T3Network
func T3Network(snapshot *C.char) C.int {
	route, list, err := parseNetwork(C.GoString(snapshot))
	if err != nil {
		return 0
	}
	interfaces.Store(&list)
	netmon.UpdateLastKnownDefaultRouteInterface(route)
	return 1
}

//export T3Start
func T3Start(dir, token *C.char) C.int {
	return C.int(start(C.GoString(dir), C.GoString(token)))
}

//export T3Stop
func T3Stop() { stop() }

//export T3Status
func T3Status(login C.int) *C.char { return C.CString(status(login != 0)) }
