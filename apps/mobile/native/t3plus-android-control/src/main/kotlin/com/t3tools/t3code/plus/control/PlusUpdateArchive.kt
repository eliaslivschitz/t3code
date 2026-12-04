package com.t3tools.t3code.plus.control

import android.content.Context
import android.os.Bundle
import com.t3tools.updates.UpdateArchiveImporter
import com.t3tools.updates.UpdatePeer

object PlusUpdateArchive {
    fun importRelease(context: Context, target: String, url: String, sha256: String, size: Long): String {
        if (target == "plus") return UpdateArchiveImporter.importRelease(context, url, sha256, size)
        require(target == "lite") { "Unknown update target" }
        val pm = context.packageManager
        val provider = pm.resolveContentProvider(UpdatePeer.AUTHORITY, 0)
            ?: error("Install the updated T3 Lite APK to import signed updates")
        check(provider.packageName == LitePairGate.PACKAGE &&
            provider.name == "com.t3tools.updates.LiteUpdateProvider" &&
            UpdatePeer.signedBy(pm, LitePairGate.PACKAGE, LitePairGate.CERT_SHA256)) {
            "Untrusted Lite update provider"
        }
        val client = context.contentResolver.acquireUnstableContentProviderClient(UpdatePeer.AUTHORITY)
            ?: error("Install the updated T3 Lite APK to import signed updates")
        client.use {
            val offer = Bundle().apply {
                putString("url", url)
                putString("sha256", sha256)
                putLong("size", size)
            }
            return it.call(UpdatePeer.METHOD, null, offer)?.getString("status")
                ?: error("Lite returned no update status")
        }
    }
}
