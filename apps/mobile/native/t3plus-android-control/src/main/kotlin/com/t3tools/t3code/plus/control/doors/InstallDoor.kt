package com.t3tools.t3code.plus.control.doors

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import com.t3tools.updates.UpdateArchiveImporter
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.NativeEvents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

class InstallDoor(private val context: Context) {
    suspend fun handle(p: JSONObject, serverUrl: String?): JSONObject = withContext(Dispatchers.IO) {
        val source = InstallSource.parse(p)
        // Older paired servers deliver signed archives through the file-transfer install action.
        if (source is InstallSource.Path && source.path.endsWith(".t3update")) {
            val file = FilesDoor(context).resolve(source.path).file
            val status = UpdateArchiveImporter.importRelease(context, file, requireNotNull(source.sha256))
            return@withContext JSONObject().put("status", status).put("downloaded", true).put("activatesOnNextLaunch", true)
        }
        if (!context.packageManager.canRequestPackageInstalls()) {
            throw FilesDoor.Failure("T3Code+ may not install updates: ask with requestSpecial installApps")
        }
        if (!busy.compareAndSet(false, true)) throw FilesDoor.Failure("Another T3Code+ update is being installed")
        val updates = File(context.cacheDir, "updates")
        val staging = File(updates, "${UUID.randomUUID()}.apk")
        try {
            updates.mkdirs()
            updates.listFiles()?.forEach { old ->
                if (!old.delete()) BbLog.w(TAG, "Could not remove old update ${old.name}")
            }
            val stagedSha = stage(source, staging, serverUrl)
            InstallSource.checkSha(source.sha256, stagedSha)
            staging.setReadOnly()
            val archive = verify(staging)
            val via = if (sessionBlocked(context)) {
                openSystemInstaller(context, staging)
                VIA_SYSTEM_INSTALLER
            } else {
                commit(staging, stagedSha)
                VIA_SESSION
            }
            JSONObject()
                .put("started", true)
                .put("via", via)
                .put("packageName", archive.packageName)
                .put("versionName", archive.versionName ?: JSONObject.NULL)
                .put("versionCode", archive.longVersionCode)
        } catch (e: Throwable) {
            if (staging.exists() && !staging.delete()) BbLog.w(TAG, "Could not remove staged update ${staging.name}")
            throw e
        } finally {
            busy.set(false)
        }
    }

    private fun stage(source: InstallSource, staging: File, serverUrl: String?): String = when (source) {
        is InstallSource.Url -> FilesDoor.download(FilesDoor.resolveUrl(source.url, serverUrl), staging, null)
        is InstallSource.Path -> {
            val file = FilesDoor(context).resolve(source.path).file
            if (!file.isFile) throw FilesDoor.Failure("${source.path} is not a file")
            file.inputStream().use { input -> staging.outputStream().use { out -> copyHashing(input, out) } }
        }
    }

    private fun verify(apk: File): PackageInfo {
        val pm = context.packageManager
        val archive = archiveInfo(pm, apk) ?: throw FilesDoor.Failure("Not an APK Android can read")
        if (archive.packageName != context.packageName) {
            throw FilesDoor.Failure("Only T3Code+ updates (${context.packageName}) can be installed, not ${archive.packageName}")
        }
        val installed = currentSigners(installedInfo(pm))
        if (installed.isEmpty() || currentSigners(archive) != installed) {
            throw FilesDoor.Failure("The APK is not signed with T3Code+'s current key")
        }
        return archive
    }

    private fun commit(apk: File, stagedSha: String) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        try {
            val writtenSha = apk.inputStream().use { input ->
                session.openWrite("base.apk", 0, apk.length()).use { out ->
                    copyHashing(input, out).also { session.fsync(out) }
                }
            }
            if (writtenSha != stagedSha) throw FilesDoor.Failure("The staged update changed while it was being installed")
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
            val status = PendingIntent.getBroadcast(
                context,
                sessionId,
                Intent(context, InstallStatusReceiver::class.java).setAction(ACTION_STATUS).putExtra(EXTRA_STAGED_APK, apk.path),
                flags,
            )
            session.commit(status.intentSender)
            session.close()
        } catch (e: Throwable) {
            runCatching { session.abandon() }.onFailure { BbLog.w(TAG, "Could not abandon install session $sessionId", it) }
            throw e
        }
        NativeEvents.emit("install", JSONObject().put("status", "committed").put("sessionId", sessionId))
    }

    @Suppress("DEPRECATION")
    private fun archiveInfo(pm: PackageManager, apk: File): PackageInfo? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(apk.path, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
        } else {
            pm.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES)
        }

    @Suppress("DEPRECATION")
    private fun installedInfo(pm: PackageManager): PackageInfo =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
        } else {
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        }

    private fun currentSigners(info: PackageInfo): Set<String> =
        info.signingInfo?.apkContentsSigners.orEmpty().map { sig -> hex(MessageDigest.getInstance("SHA-256").digest(sig.toByteArray())) }.toSet()

    companion object {
        const val ACTION_STATUS = "com.t3tools.t3code.plus.control.INSTALL_STATUS"
        const val EXTRA_STAGED_APK = "com.t3tools.t3code.plus.control.STAGED_APK"
        const val VIA_SESSION = "session"
        const val VIA_SYSTEM_INSTALLER = "system-installer"
        private const val TAG = "InstallDoor"
        private const val PREFS = "bb_install"
        private const val KEY_SESSION_BLOCKED = "sessionBlocked"
        private const val USER_REJECTED = "User rejected"
        private val busy = AtomicBoolean(false)

        fun sessionBlocked(context: Context): Boolean =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_SESSION_BLOCKED, false)

        fun rememberSessionBlocked(context: Context) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_SESSION_BLOCKED, true).apply()
        }

        fun abortedBySystem(message: String?): Boolean = message == null || !message.contains(USER_REJECTED, ignoreCase = true)

        fun openSystemInstaller(context: Context, apk: File) {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", apk)
            val view = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(view)
            NativeEvents.emit("install", JSONObject().put("status", VIA_SYSTEM_INSTALLER))
        }

        fun copyHashing(input: InputStream, out: OutputStream): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
                out.write(buf, 0, n)
            }
            return hex(digest.digest())
        }

        private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }
    }
}

sealed interface InstallSource {
    val sha256: String?

    data class Url(val url: String, override val sha256: String?) : InstallSource
    data class Path(val path: String, override val sha256: String?) : InstallSource

    companion object {
        fun parse(p: JSONObject): InstallSource {
            val sha = p.optString("sha256").takeIf { !p.isNull("sha256") && it.isNotEmpty() }
            val hasUrl = p.has("url") && !p.isNull("url")
            val hasPath = p.has("path") && !p.isNull("path")
            return when {
                hasUrl && hasPath -> throw FilesDoor.Failure("Pass url or path, not both")
                hasUrl -> Url(p.requiredString("url"), sha)
                hasPath -> Path(p.requiredString("path"), sha)
                else -> throw FilesDoor.Failure("Pass url or path")
            }
        }

        fun checkSha(expected: String?, actual: String) {
            if (expected != null && !expected.equals(actual, ignoreCase = true)) {
                throw FilesDoor.Failure("APK sha256 $actual does not match $expected")
            }
        }
    }
}

class InstallStatusReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        val label = when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> "needs-confirmation"
            PackageInstaller.STATUS_SUCCESS -> "installed"
            PackageInstaller.STATUS_FAILURE_ABORTED -> "cancelled"
            else -> "failed"
        }
        NativeEvents.emit("install", JSONObject().put("status", label).put("message", message ?: JSONObject.NULL))
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED && InstallDoor.abortedBySystem(message)) {
            val staged = intent.getStringExtra(InstallDoor.EXTRA_STAGED_APK)?.let(::File)
            InstallDoor.rememberSessionBlocked(context)
            if (staged != null && staged.isFile) {
                runCatching { InstallDoor.openSystemInstaller(context, staged) }
                    .onFailure { err -> BbLog.w("InstallStatus", "Could not open the system installer", err) }
            }
        }
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION")
            val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                intent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            confirm?.let {
                runCatching { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    .onFailure { err -> BbLog.w("InstallStatus", "Could not open the install confirmation", err) }
            }
        }
    }
}

class UpdateFileProvider : FileProvider()
