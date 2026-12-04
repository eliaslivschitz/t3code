package com.t3tools.updates

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle

class LiteUpdateProvider : ContentProvider() {
    override fun onCreate() = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        val app = requireNotNull(context).applicationContext
        val pm = app.packageManager
        UpdatePeer.requirePlusCaller(callingPackage, pm.getPackagesForUid(Binder.getCallingUid())) {
            UpdatePeer.signedBy(pm, UpdatePeer.PLUS, UpdatePeer.PLUS_SIGNER)
        }
        require(method == UpdatePeer.METHOD && extras != null) { "Unknown update request" }
        val identity = Binder.clearCallingIdentity()
        try {
            val status = UpdateArchiveImporter.importRelease(app, requireNotNull(extras.getString("url")),
                requireNotNull(extras.getString("sha256")), extras.getLong("size"))
            return Bundle().apply { putString("status", status) }
        } catch (error: Exception) {
            // ContentProvider transports only a subset of exception types across Binder.
            throw IllegalStateException(error.message ?: "Lite update import failed")
        } finally {
            Binder.restoreCallingIdentity(identity)
            UpdateArchiveImporter.releaseHeadlessProcess()
        }
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?): Cursor = throw UnsupportedOperationException()
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}
