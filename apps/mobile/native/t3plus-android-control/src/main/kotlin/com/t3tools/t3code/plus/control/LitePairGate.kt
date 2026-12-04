package com.t3tools.t3code.plus.control

internal object LitePairGate {
    const val PACKAGE = "local.t3.lite"

    /** Public SHA-256 of the T3 Lite release certificate. The package name can be reused after uninstall. */
    const val CERT_SHA256 = "261f055cec2525951add860d1f0b9cb87fdf77be75d4d5e7547e6ba8a1648a79"

    fun allowed(packageName: String?, certificateSha256: String?): Boolean =
        packageName == PACKAGE && certificateSha256?.equals(CERT_SHA256, ignoreCase = true) == true
}
