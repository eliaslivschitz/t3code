package com.t3tools.t3code.plus.control

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import com.t3tools.updates.UpdatePeer
import java.util.UUID

class LiteConnectionProvider : ContentProvider() {
    /** Android creates providers before anything else of the app runs. */
    override fun onCreate(): Boolean {
        context?.let(AgentReads::settle)
        return true
    }

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        val pm = requireNotNull(context).packageManager
        val caller = callingPackage
        val allowed = LitePairGate.allowed(caller, pm.getPackagesForUid(Binder.getCallingUid())) {
            UpdatePeer.signedBy(pm, LitePairGate.PACKAGE, LitePairGate.CERT_SHA256)
        }
        if (!allowed) throw SecurityException("denied")
        if (method == "runningUpdate") {
            UpdateNews.liteStarted(requireNotNull(context), UUID.fromString(requireNotNull(arg)).toString())
            return Bundle.EMPTY
        }
        require(method == "connection" && arg != null)
        return LitePairBridge.request(arg)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?): Cursor = throw UnsupportedOperationException()
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}
