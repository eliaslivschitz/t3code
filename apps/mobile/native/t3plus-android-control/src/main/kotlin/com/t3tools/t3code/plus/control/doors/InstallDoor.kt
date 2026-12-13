package com.t3tools.t3code.plus.control.doors

import com.t3tools.updates.UpdatePeer
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import com.t3tools.t3code.plus.control.R
import androidx.core.content.FileProvider
import com.t3tools.updates.UpdateArchiveImporter
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.LitePairGate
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
        when (p.optString("apkTarget", "plus")) {
            "lite" -> {
                require(source is InstallSource.Path &&
                    source.path.startsWith("cache:/") && source.path.endsWith(".apk", ignoreCase = true)) {
                    "Pass a Lite APK previously uploaded to a cache:/ path"
                }
                require(source.sha256?.let(SHA256::matches) == true) { "Missing or invalid Lite APK SHA-256" }
                return@withContext stageApk(source, serverUrl = null, lite = true)
            }
            "plus" -> Unit
            else -> throw FilesDoor.Failure("Unknown APK target")
        }
        // Older paired servers deliver signed archives through the file-transfer install action.
        if (source is InstallSource.Path && source.path.endsWith(".t3update")) {
            val file = FilesDoor(context).resolve(source.path).file
            val status = UpdateArchiveImporter.importRelease(context, file, requireNotNull(source.sha256))
            return@withContext JSONObject().put("status", status).put("downloaded", true).put("activatesOnNextLaunch", true)
        }
        stageApk(source, serverUrl, lite = false)
    }

    internal fun stageVerifiedMailboxApk(file: File, expectedSha256: String, lite: Boolean): JSONObject {
        if (!busy.compareAndSet(false, true)) {
            throw UpdateInstallBusyException("Another T3Code+ update is being installed")
        }
        val updates = File(context.filesDir, MAILBOX_STAGED_DIR)
        val tempStaging = File(updates, "pending-${UUID.randomUUID()}.apk")
        var finalStaging: File = tempStaging
        return try {
            updates.mkdirs()
            val stagedSha = file.inputStream().use { input ->
                tempStaging.outputStream().use { out -> copyHashing(input, out) }
            }
            InstallSource.checkSha(expectedSha256, stagedSha)
            tempStaging.setReadOnly()
            val archiveProbe = archiveInfo(context.packageManager, tempStaging)
                ?: throw FilesDoor.Failure("Not an APK Android can read")
            val effectiveLite = lite || archiveProbe.packageName == LitePairGate.PACKAGE
            val installedLite = if (effectiveLite) trustedInstalledLite() else null
            val archive = verify(tempStaging, installedLite, requireNewerPlusVersion = true)
            val prefix = if (effectiveLite) "lite-" else "plus-"
            val namedStaging = File(updates, "$prefix${UUID.randomUUID()}.apk")
            if (tempStaging.renameTo(namedStaging)) {
                finalStaging = namedStaging
            }
            val cutoff = System.currentTimeMillis() - MAILBOX_STAGED_RETENTION_MS
            updates.listFiles()?.forEach { existing ->
                if (existing == finalStaging) return@forEach
                if (existing.name.startsWith(prefix) || existing.lastModified() < cutoff) {
                    if (!existing.delete()) BbLog.w(TAG, "Could not remove old staged update ${existing.name}")
                }
            }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", finalStaging)
            val notified = postReadyNotification(uri, effectiveLite)
            JSONObject()
                .put("status", if (notified) "staged_notified" else "notifications_disabled")
                .put("target", if (effectiveLite) "lite" else "plus")
                .put("downloaded", true)
                .put("notificationPosted", notified)
                .put("started", false)
                .put("packageName", archive.packageName)
                .put("versionName", archive.versionName ?: JSONObject.NULL)
                .put("versionCode", archive.longVersionCode)
                .put("stagedFileName", finalStaging.name)
        } catch (e: Throwable) {
            if (finalStaging.exists() && !finalStaging.delete()) {
                BbLog.w(TAG, "Could not remove staged update ${finalStaging.name}")
            }
            if (tempStaging != finalStaging && tempStaging.exists()) {
                tempStaging.delete()
            }
            throw e
        } finally {
            busy.set(false)
        }
    }

    internal fun stagedApkFile(stagedFileName: String): File? {
        val updates = File(context.filesDir, MAILBOX_STAGED_DIR)
        val staged = File(updates, stagedFileName)
        return if (staged.isFile && staged.parentFile?.canonicalPath == updates.canonicalPath) staged else null
    }

    internal fun deleteStagedApkFile(stagedFileName: String) {
        stagedApkFile(stagedFileName)?.delete()
    }

    internal fun installedStagedVersion(packageName: String, versionCode: Long): Long? {
        val pin = when (packageName) {
            LitePairGate.PACKAGE -> LitePairGate.CERT_SHA256
            UpdatePeer.PLUS -> UpdatePeer.PLUS_SIGNER
            else -> return null
        }
        if (versionCode <= 0L) return null
        return runCatching {
            val info = installedInfo(context.packageManager, packageName)
            info.longVersionCode.takeIf { it >= versionCode && currentSigners(info) == setOf(pin) }
        }.getOrNull()
    }

    internal fun repostStagedApkNotification(stagedFileName: String, lite: Boolean): Boolean {
        val staged = stagedApkFile(stagedFileName) ?: return false
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", staged)
        return postReadyNotification(uri, lite)
    }

    internal fun openStagedApkInstaller(stagedFileName: String): Boolean {
        val staged = stagedApkFile(stagedFileName) ?: return false
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", staged)
        val install = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(install)
        return true
    }

    private fun stageApk(source: InstallSource, serverUrl: String?, lite: Boolean): JSONObject {
        val installedLite = if (lite) trustedInstalledLite() else null
        if (!busy.compareAndSet(false, true)) throw FilesDoor.Failure("Another T3Code+ update is being installed")
        val updates = File(context.cacheDir, "updates")
        val staging = File(updates, "${UUID.randomUUID()}.apk")
        return try {
            updates.mkdirs()
            val cutoff = System.currentTimeMillis() - RETENTION_MS
            updates.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { old ->
                if (!old.delete()) BbLog.w(TAG, "Could not remove old update ${old.name}")
            }
            val stagedSha = stage(source, staging, serverUrl)
            InstallSource.checkSha(source.sha256, stagedSha)
            staging.setReadOnly()
            val archive = verify(staging, installedLite)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", staging)
            val notified = postReadyNotification(uri, lite)
            JSONObject()
                .put("status", if (notified) "ready-to-install" else "notifications-disabled")
                .put("downloaded", true)
                .put("notificationPosted", notified)
                .put("started", false)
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
        is InstallSource.Url ->
            FilesDoor.download(FilesDoor.resolveUrl(source.url, serverUrl), staging, null, serverUrl)
        is InstallSource.Path -> {
            val file = FilesDoor(context).resolve(source.path).file
            if (!file.isFile) throw FilesDoor.Failure("${source.path} is not a file")
            file.inputStream().use { input -> staging.outputStream().use { out -> copyHashing(input, out) } }
        }
    }

    private fun verify(apk: File, installedLite: PackageInfo?, requireNewerPlusVersion: Boolean = false): PackageInfo {
        val pm = context.packageManager
        val archive = archiveInfo(pm, apk) ?: throw FilesDoor.Failure("Not an APK Android can read")
        if (installedLite != null) {
            if (
                requireNewerPlusVersion &&
                archive.packageName == LitePairGate.PACKAGE &&
                currentSigners(archive) == setOf(LitePairGate.CERT_SHA256) &&
                archive.longVersionCode == installedLite.longVersionCode
            ) {
                throw AlreadyInstalledUpdateException("T3 Lite version ${archive.longVersionCode} is already installed")
            }
            verifyLiteApk(archive.packageName, currentSigners(archive), archive.longVersionCode, installedLite.longVersionCode)
            return archive
        }
        val installedInfo = installedInfo(pm)
        verifyPlusApk(
            packageName = archive.packageName,
            expectedPackage = context.packageName,
            signers = currentSigners(archive),
            installedSigners = currentSigners(installedInfo),
            version = archive.longVersionCode,
            installedVersion = installedInfo.longVersionCode,
            requireNewerVersion = requireNewerPlusVersion,
        )
        return archive
    }

    private fun trustedInstalledLite(): PackageInfo {
        val installed = try {
            installedInfo(context.packageManager, LitePairGate.PACKAGE)
        } catch (_: PackageManager.NameNotFoundException) {
            throw FilesDoor.Failure("Install the signed T3 Lite APK before requesting an update")
        }
        if (currentSigners(installed) != setOf(LitePairGate.CERT_SHA256)) {
            throw FilesDoor.Failure("The installed T3 Lite package does not match the release signer")
        }
        return installed
    }

    internal fun postReadyNotification(uri: Uri, lite: Boolean = false): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.plus_update_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        if (!manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL).importance == NotificationManager.IMPORTANCE_NONE
        ) return false

        val install = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val security = Intent(Settings.ACTION_SECURITY_SETTINGS)
        val settings = if (security.resolveActivity(context.packageManager) != null) security else Intent(Settings.ACTION_SETTINGS)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val installAction = PendingIntent.getActivity(context, 0, install, flags)
        val settingsAction = PendingIntent.getActivity(context, 0, settings, flags)
        val guidance = if (Build.MANUFACTURER.equals("samsung", ignoreCase = true)) {
            R.string.plus_update_samsung_guidance
        } else {
            R.string.plus_update_guidance
        }
        val body = context.getString(guidance)
        manager.notify(
            if (lite) "lite-apk-updates" else CHANNEL,
            0,
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(context.getString(if (lite) R.string.lite_update_ready else R.string.plus_update_ready))
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(true)
                .setTimeoutAfter(RETENTION_MS)
                .addAction(0, context.getString(R.string.plus_update_auto_blocker), settingsAction)
                .addAction(0, context.getString(R.string.plus_update_install), installAction)
                .build(),
        )
        return true
    }

    internal fun postOtaReadyNotification(lite: Boolean = false): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.plus_update_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        if (!manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL).importance == NotificationManager.IMPORTANCE_NONE
        ) return false
        val body = context.getString(if (lite) R.string.lite_ota_downloaded_body else R.string.plus_ota_downloaded_body)
        val launch = context.packageManager.getLaunchIntentForPackage(if (lite) LitePairGate.PACKAGE else context.packageName)
        val contentIntent = launch?.let {
            PendingIntent.getActivity(
                context,
                if (lite) 12 else 11,
                it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
        manager.notify(
            if (lite) "lite-ota-updates" else "plus-ota-updates",
            0,
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(context.getString(if (lite) R.string.lite_ota_downloaded else R.string.plus_ota_downloaded))
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .apply { if (contentIntent != null) setContentIntent(contentIntent) }
                .build(),
        )
        return true
    }

    internal fun postLiteOtaOpenPlusNotification(): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.plus_update_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        if (!manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL).importance == NotificationManager.IMPORTANCE_NONE
        ) return false
        val body = context.getString(R.string.lite_ota_open_plus_body)
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val contentIntent = launch?.let {
            PendingIntent.getActivity(
                context,
                13,
                it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
        manager.notify(
            "lite-ota-open-plus",
            0,
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(context.getString(R.string.lite_ota_open_plus))
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .apply { if (contentIntent != null) setContentIntent(contentIntent) }
                .build(),
        )
        return true
    }

    @Suppress("DEPRECATION")
    private fun archiveInfo(pm: PackageManager, apk: File): PackageInfo? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(apk.path, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
        } else {
            pm.getPackageArchiveInfo(apk.path, PackageManager.GET_SIGNING_CERTIFICATES)
        }

    @Suppress("DEPRECATION")
    private fun installedInfo(pm: PackageManager, packageName: String = context.packageName): PackageInfo =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
        } else {
            pm.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        }

    private fun currentSigners(info: PackageInfo): Set<String> =
        info.signingInfo?.apkContentsSigners.orEmpty().map { sig -> hex(MessageDigest.getInstance("SHA-256").digest(sig.toByteArray())) }.toSet()

    companion object {
        private const val TAG = "InstallDoor"
        private const val CHANNEL = "plus-apk-updates"
        internal const val MAILBOX_STAGED_DIR = "update-mailbox-staged"
        private const val RETENTION_MS = 24 * 60 * 60 * 1000L
        private const val MAILBOX_STAGED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000L
        private val SHA256 = Regex("[a-fA-F0-9]{64}")
        private val busy = AtomicBoolean(false)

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

class UpdateInstallBusyException(message: String) : Exception(message)

class AlreadyInstalledUpdateException(message: String) : Exception(message)

internal fun verifyPlusApk(
    packageName: String,
    expectedPackage: String,
    signers: Set<String>,
    installedSigners: Set<String>,
    version: Long,
    installedVersion: Long,
    requireNewerVersion: Boolean,
) {
    if (packageName != expectedPackage) {
        throw FilesDoor.Failure("Only T3Code+ updates ($expectedPackage) can be installed, not $packageName")
    }
    if (installedSigners.isEmpty() || signers != installedSigners) {
        throw FilesDoor.Failure("The APK is not signed with T3Code+'s current key")
    }
    if (requireNewerVersion && version == installedVersion) {
        throw AlreadyInstalledUpdateException("T3Code+ version $version is already installed")
    }
    if (requireNewerVersion && version < installedVersion) {
        throw FilesDoor.Failure("The T3Code+ APK must be newer than the installed version")
    }
}

internal fun verifyLiteApk(packageName: String, signers: Set<String>, version: Long, installedVersion: Long) {
    if (packageName != LitePairGate.PACKAGE) throw FilesDoor.Failure("The APK is not a T3 Lite update")
    if (signers != setOf(LitePairGate.CERT_SHA256)) throw FilesDoor.Failure("The APK does not match the T3 Lite release signer")
    if (version <= installedVersion) throw FilesDoor.Failure("The Lite APK must be newer than the installed version")
}

class UpdateFileProvider : FileProvider()
