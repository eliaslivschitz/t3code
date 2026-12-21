package com.t3tools.t3code.plus.control;

import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Enumeration;

final class AndroidLinks {
    private static String address(InetAddress ip, int bits) {
        String text = ip.getHostAddress();
        int zone = text.indexOf('%');
        return (zone < 0 ? text : text.substring(0, zone)) + "/" + bits;
    }

    static String snapshot(ConnectivityManager manager, Network network) throws JSONException {
        LinkProperties active = network == null ? null : manager.getLinkProperties(network);
        String route = active == null ? null : active.getInterfaceName();
        JSONArray links = new JSONArray();
        boolean found = false;
        try {
            Enumeration<NetworkInterface> devices = NetworkInterface.getNetworkInterfaces();
            while (devices != null && devices.hasMoreElements()) {
                NetworkInterface dev = devices.nextElement();
                try {
                    JSONArray addresses = new JSONArray();
                    for (InterfaceAddress item : dev.getInterfaceAddresses()) {
                        if (item.getAddress() != null && item.getNetworkPrefixLength() >= 0) {
                            addresses.put(address(item.getAddress(), item.getNetworkPrefixLength()));
                        }
                    }
                    if (dev.getName().equals(route) && addresses.length() == 0) continue;
                    links.put(new JSONObject().put("Name", dev.getName()).put("Index", dev.getIndex())
                            .put("Up", dev.isUp()).put("MTU", dev.getMTU())
                            .put("Multicast", dev.supportsMulticast()).put("Loopback", dev.isLoopback())
                            .put("PointToPoint", dev.isPointToPoint()).put("Addresses", addresses));
                    if (dev.getName().equals(route)) found = true;
                } catch (SocketException ignored) {
                    // An interface can disappear between enumeration and reading its flags.
                }
            }
        } catch (SocketException | SecurityException | NullPointerException ignored) {
            // Some Android versions restrict enumeration or fail on virtual devices.
        }
        if (!found && route != null) {
            JSONArray addresses = new JSONArray();
            for (LinkAddress item : active.getLinkAddresses()) {
                addresses.put(address(item.getAddress(), item.getPrefixLength()));
            }
            links.put(new JSONObject().put("Name", route).put("Up", true)
                    .put("MTU", active.getMtu()).put("Addresses", addresses));
        }
        return new JSONObject().put("DefaultRoute", route).put("Links", links).toString();
    }
}
