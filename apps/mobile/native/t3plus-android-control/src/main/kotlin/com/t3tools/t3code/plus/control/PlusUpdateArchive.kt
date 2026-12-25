package com.t3tools.t3code.plus.control

import android.content.Context
import android.os.Bundle
import android.os.ParcelFileDescriptor
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import com.t3tools.updates.UpdateArchiveImporter
import com.t3tools.updates.UpdatePeer
import java.io.File
import java.io.IOException

object PlusUpdateArchive {
    fun importRelease(context: Context, target: String, url: String, sha256: String, size: Long): String {
        if (target == "plus") return UpdateArchiveImporter.importRelease(context, url, sha256, size) { file, status ->
            UpdateNews.ota(context, target, file, sha256, status)
        }
        require(target == "lite") { "Unknown update target" }
        require(size in 1L..256L * 1024 * 1024) { "Invalid release size (maximum 256 MiB)" }
        val file = File.createTempFile("lite-", ".t3update", context.cacheDir)
        try {
            UpdateArchiveImporter.download(url).use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var count = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n == -1) break
                        count += n
                        check(count <= size) { "Lite update archive exceeds offered size" }
                        output.write(buffer, 0, n)
                    }
                    check(count == size) { "Incomplete Lite update archive" }
                }
            }
            val status = importLite(context, file, sha256)
            UpdateNews.ota(context, target, file, sha256, status)
            return status
        } finally {
            file.delete()
        }
    }

    /** Lite gets a file: it runs headless when Plus calls it, and Android often denies that process network access. */
    fun importLite(context: Context, file: File, sha256: String): String {
        val pm = context.packageManager
        val provider = pm.resolveContentProvider(UpdatePeer.AUTHORITY, 0)
            ?: error("Install the updated T3 Lite APK to import signed updates")
        check(provider.packageName == LitePairGate.PACKAGE &&
            provider.name == "com.t3tools.updates.LiteUpdateProvider" &&
            UpdatePeer.signedBy(pm, LitePairGate.PACKAGE, LitePairGate.CERT_SHA256)) {
            "Untrusted Lite update provider"
        }
        require(sha256.matches(Regex("[0-9a-f]{64}"))) { "Invalid release digest" }
        val client = context.contentResolver.acquireUnstableContentProviderClient(UpdatePeer.AUTHORITY)
            ?: throw IOException("T3 Lite did not start")
        client.use {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { archive ->
                val offer = Bundle().apply {
                    putParcelable("archive", archive)
                    putString("sha256", sha256)
                    putLong("size", file.length())
                }
                val answer = it.call(UpdatePeer.METHOD, null, offer)
                answer?.getString("retry")?.let { reason -> throw IOException(reason) }
                return answer?.getString("status") ?: error("Lite returned no update status")
            }
        }
    }
}
