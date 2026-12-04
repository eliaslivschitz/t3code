package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactApplication
import java.security.MessageDigest

class LitePairActivity : Activity() {
    var ticket: Int = 0
    var payload: String? = null
    private val timeout = Handler(Looper.getMainLooper())
    private var settled = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null || !callerAllowed(this)) {
            settle(RESULT_CANCELED, if (savedInstanceState != null) "cancelled" else "denied")
            return
        }
        LitePairBridge.attach(this)
        startPlusRuntime(applicationContext)
        timeout.postDelayed({ settle(RESULT_CANCELED, "timeout") }, TIMEOUT_MS)
    }

    override fun onDestroy() {
        timeout.removeCallbacksAndMessages(null)
        LitePairBridge.detach(this)
        super.onDestroy()
    }

    fun settle(resultCode: Int, error: String? = null, url: String? = null) {
        if (settled) return
        settled = true
        timeout.removeCallbacksAndMessages(null)
        LitePairBridge.detach(this)
        val data = Intent()
        if (url != null) data.putExtra(EXTRA_URL, url)
        if (error != null) data.putExtra(EXTRA_ERROR, error)
        setResult(resultCode, data)
        if (!isFinishing) finish()
    }

    companion object {
        const val EXTRA_ENVIRONMENT = "environmentId"
        const val EXTRA_URL = "pairingUrl"
        const val EXTRA_ERROR = "error"
        private const val TIMEOUT_MS = 30_000L

        private fun callerAllowed(activity: Activity): Boolean {
            val packageName = activity.callingPackage
                ?: if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) activity.launchedFromPackage else null
            if (packageName == null) return false
            return certificateSha256s(activity, packageName).any { LitePairGate.allowed(packageName, it) }
        }

        private fun certificateSha256s(context: Context, packageName: String): List<String> {
            val info = try {
                context.packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            } catch (_: PackageManager.NameNotFoundException) {
                return emptyList()
            }
            val signing = info.signingInfo ?: return emptyList()
            val certificates = buildList {
                signing.apkContentsSigners?.let(::addAll)
                signing.signingCertificateHistory?.let(::addAll)
            }
            val digest = MessageDigest.getInstance("SHA-256")
            return certificates.map { certificate ->
                digest.digest(certificate.toByteArray()).joinToString("") { "%02x".format(it.toInt() and 0xff) }
            }
        }

        private fun startPlusRuntime(context: Context) {
            runCatching {
                (context.applicationContext as? ReactApplication)?.reactHost?.start()
            }
        }
    }
}
