package com.t3tools.tailnet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class TailnetHostnameTest {
  @get:Rule val files = TemporaryFolder()

  @Test fun keepsNewNamesAfterRestartAndPreservesLegacyPlus() {
    val fresh = files.newFolder()
    val legacy = files.newFolder()
    val base = "t3plus-android"
    val expected = installationHostname(fresh, base, "SM-F971B")
    fresh.resolve("tailscaled.state").createNewFile()
    legacy.resolve("tailscaled.state").createNewFile()
    assertEquals("t3plus-android-sm-f971b", expected)
    assertEquals(expected, installationHostname(fresh, base, "SM-F971B"))
    assertEquals(base, installationHostname(legacy, base, "SM-F971B"))
    assertEquals("t3lite-android-sm-f971b", installationHostname(legacy, "t3lite-android", "SM-F971B"))
  }

  @Test fun appendsSanitizedDeviceModel() {
    assertEquals("t3lite-android-sm-f956b", deviceHostname("t3lite-android", "SM-F956B"))
    assertEquals("t3lite-android-sm-s928b-ultra", deviceHostname("t3lite-android", " SM S928B (Ultra)! "))
  }

  @Test fun fallsBackToBaseWhenModelIsBlank() {
    assertEquals("t3lite-android", deviceHostname("t3lite-android", ""))
    assertEquals("t3lite-android", deviceHostname("t3lite-android", null))
    assertEquals("t3lite-android", deviceHostname("t3lite-android", " --- "))
  }

  @Test fun respectsDnsLabelLengthLimit() {
    val long = deviceHostname("t3lite-android", "Very Long Android Device Model Name That Exceeds The Sixty Three Character DNS Limit")
    assertTrue(long.length <= 63)
    assertTrue(!long.endsWith("-"))
  }
}
