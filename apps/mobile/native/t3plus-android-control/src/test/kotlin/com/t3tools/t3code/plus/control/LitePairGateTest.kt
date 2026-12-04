package com.t3tools.t3code.plus.control

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LitePairGateTest {
    @Test
    fun acceptsTheLiteReleaseCertificate() {
        assertTrue(LitePairGate.allowed(LitePairGate.PACKAGE, LitePairGate.CERT_SHA256))
        assertTrue(LitePairGate.allowed(LitePairGate.PACKAGE, LitePairGate.CERT_SHA256.uppercase()))
    }

    @Test
    fun rejectsAnythingElse() {
        assertFalse(LitePairGate.allowed("com.example.fake", LitePairGate.CERT_SHA256))
        assertFalse(LitePairGate.allowed(LitePairGate.PACKAGE, "ab"))
        assertFalse(LitePairGate.allowed(null, LitePairGate.CERT_SHA256))
        assertFalse(LitePairGate.allowed(LitePairGate.PACKAGE, null))
    }
}
