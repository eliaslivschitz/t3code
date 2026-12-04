package com.t3tools.updates

import android.content.pm.PackageManager

internal object UpdatePeer {
    const val PLUS = "com.t3tools.t3code"
    const val PLUS_SIGNER = "40b512db3a17af8cca4e263a715e1694887ff0d99d09bd9776ec9421223da8fe"
    const val AUTHORITY = "local.t3.lite.signedupdates"
    const val METHOD = "importExpoUpdate"

    fun signedBy(pm: PackageManager, name: String, digest: String): Boolean =
        pm.hasSigningCertificate(name, digest.chunked(2).map { it.toInt(16).toByte() }.toByteArray(),
            PackageManager.CERT_INPUT_SHA256)

    fun requirePlusCaller(callingPackage: String?, uidPackages: Array<String>?, signed: () -> Boolean) {
        if (callingPackage != PLUS || uidPackages?.singleOrNull() != PLUS || !signed()) {
            throw SecurityException("Only the signed T3Code+ app can import a Lite update")
        }
    }
}
