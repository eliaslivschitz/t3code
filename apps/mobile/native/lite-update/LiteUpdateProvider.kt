package com.t3tools.updates

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.ParcelFileDescriptor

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
            // Plus downloads for us: a provider-started Lite process often has no network.
            @Suppress("DEPRECATION")
            val archive = requireNotNull(extras.getParcelable<ParcelFileDescriptor>("archive")) { "Missing update archive" }
            val status = archive.use {
                UpdateArchiveImporter.importRelease(app, it, extras.getString("sha256").orEmpty(), extras.getLong("size"))
            }
            return Bundle().apply { putString("status", status) }
        } catch (error: Exception) {
            // Only a few exception types cross Binder, and Plus gives up on those. The rest can pass.
            if (error is IllegalArgumentException || error is IllegalStateException || error is SecurityException) {
                throw IllegalStateException(error.message ?: "Lite update import failed")
            }
            return Bundle().apply { putString("retry", error.toString()) }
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
