package com.t3tools.tailnet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TailnetHostnameTest {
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
