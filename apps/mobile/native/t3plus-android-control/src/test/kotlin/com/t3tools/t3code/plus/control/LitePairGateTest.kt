package com.t3tools.t3code.plus.control

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LitePairGateTest {
    private val lite = LitePairGate.PACKAGE

    @Test
    fun requiresTheSignedLitePackageAsTheSoleCallingUidOwner() {
        assertTrue(LitePairGate.allowed(lite, arrayOf(lite)) { true })
        assertFalse(LitePairGate.allowed(lite, arrayOf(lite)) { false })
        assertFalse(LitePairGate.allowed("fake", arrayOf(lite)) { true })
        assertFalse(LitePairGate.allowed(lite, arrayOf("fake")) { true })
        assertFalse(LitePairGate.allowed(lite, arrayOf(lite, "fake")) { true })
        assertFalse(LitePairGate.allowed(null, null) { true })
    }
}
