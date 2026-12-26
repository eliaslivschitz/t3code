package com.t3tools.updates

import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Looper
import com.t3tools.t3code.plus.control.UpdateReview
import com.t3tools.t3code.plus.control.UpdateStatus
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.MockResponse
import okio.Buffer
import expo.modules.updates.UpdatesController
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.*
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.math.BigInteger
import java.security.*
import java.util.*
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class UpdateArchiveImporterTest {
    // Each APK has its own process and Expo/OkHttp singletons. Use separate Robolectric sandboxes.
    @Config(sdk = [32])
    @Test fun plusImportsAndRejectsCandidates() = exerciseVariant("plus")
    @Test fun liteImportsAndRejectsCandidates() = exerciseVariant("lite")

    private fun exerciseVariant(variant: String) {
        val app = RuntimeEnvironment.getApplication()
        val host = "updates.t3$variant.invalid"
        val key = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val pkg = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_META_DATA)
        val info = requireNotNull(pkg.applicationInfo)
        info.metaData = Bundle().apply {
            putBoolean("expo.modules.updates.ENABLED", true)
            putString("expo.modules.updates.EXPO_UPDATE_URL", "https://$host/manifest")
            putString("expo.modules.updates.EXPO_RUNTIME_VERSION", "test-runtime")
            putString("expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH", "NEVER")
            putString("expo.modules.updates.CODE_SIGNING_METADATA", """{"keyid":"main","alg":"rsa-v1_5-sha256"}""")
            putString("expo.modules.updates.CODE_SIGNING_CERTIFICATE", signingCertificate(key))
        }
        org.robolectric.Shadows.shadowOf(app.packageManager).installPackage(pkg)
        UpdateArchiveImporter.install(app, host)
        val dir = File(app.noBackupFilesDir, "updates")
        dir.mkdirs()
        File(dir, "interrupted.part").writeText("partial")
        File(dir, "interrupted.t3update").writeText("unaccepted")
        val server = MockWebServer()
        server.start()
        try {
            fun deliver(bytes: ByteArray, sha256: String = hex(bytes), size: Long = bytes.size.toLong(), duplicate: Boolean = false): String {
                if (!duplicate) server.enqueue(MockResponse().setBody(Buffer().write(bytes)))
                return UpdateArchiveImporter.importRelease(app, server.url("/offer").toString(), sha256, size) { file, status ->
                    if (variant == "plus") UpdateNews.ota(app, variant, file, sha256, status)
                }
            }
            val good = archive(host, key.private)
            assertEquals("imported", deliver(good))
            val receipts = dir.list()!!.toSet()
            assertEquals(setOf("${hex(good)}.accepted"), receipts)
            val previousRequests = server.requestCount
            assertEquals("already-imported", deliver(good, duplicate = true))
            assertEquals(previousRequests, server.requestCount)

            val otherKey = KeyPairGenerator.getInstance("RSA").generateKeyPair()
            assertThrows(IllegalArgumentException::class.java) { deliver(archive(host, otherKey.private)) }
            assertThrows(IllegalArgumentException::class.java) { deliver(archive(host, key.private, runtime = "wrong")) }
            assertThrows(IllegalArgumentException::class.java) { deliver(archive(host, key.private, corrupt = true)) }
            assertThrows(IllegalArgumentException::class.java) { deliver(good, "0".repeat(64)) }
            assertThrows(IllegalArgumentException::class.java) { deliver(good.copyOf(good.size / 2), size = good.size.toLong()) }
            assertEquals(receipts, dir.list()!!.toSet())
            assertEquals("already-imported", deliver(good, duplicate = true))
            val expo = UpdatesController.instance
            assertEquals(UUID.fromString("11111111-1111-4111-8111-111111111111"), expo.getConstantsForModule().launchedUpdate?.id)
            assertTrue(expo.updatesDirectory!!.walk().any { it.isFile && it.readText() == "signed bundle" })

            fun page() = UpdateArchiveImporter.openPage(app, "studio/index.html")?.reader()?.use { it.readText() }
            assertEquals("The update still waits for a restart", "asset", page())
            if (variant == "plus") assertEquals(UpdateStatus.Restart, UpdateReview.read(app).single().status)
            // The next process runs it.
            UpdatesController::class.java.getDeclaredField("singletonInstance").apply { isAccessible = true }.set(null, null)
            assertEquals("asset", page())
            if (variant == "plus") assertEquals(UpdateStatus.Installed, UpdateReview.read(app).single().status)
            assertNull(UpdateArchiveImporter.openPage(app, "studio/icon.png"))
        } finally {
            server.shutdown()
        }
    }

    @Test fun concurrentDuplicateWaitsUntilExpoFinishesReading() {
        val dir = File(RuntimeEnvironment.getApplication().noBackupFilesDir, "updates")
        val staging = ArchiveStaging(dir)
        val bytes = "archive".toByteArray()
        val sha = hex(bytes)
        val reading = java.util.concurrent.CountDownLatch(1)
        val retrying = java.util.concurrent.CountDownLatch(1)
        val executor = java.util.concurrent.Executors.newFixedThreadPool(2)
        try {
            val first = executor.submit<String> {
                staging.importRelease(sha, bytes.size.toLong(), "runtime", { bytes.inputStream() }, { it }) { archive ->
                    reading.countDown()
                    retrying.await()
                    assertArrayEquals(bytes, archive.readBytes())
                    assertEquals(archive, staging.active)
                    "imported"
                }
            }
            val retry = executor.submit<String> {
                reading.await()
                retrying.countDown()
                staging.importRelease(sha, bytes.size.toLong(), "runtime", { error("duplicate download") },
                    { error("duplicate verification") }, { error("duplicate fetch") })
            }
            assertEquals("imported", first.get())
            assertEquals("already-imported", retry.get())
            assertNull(staging.active)
            assertFalse(File(dir, "$sha.t3update").exists())
        } finally {
            executor.shutdownNow()
        }
    }

    @Test fun headlessExitRunsAfterTheBinderReturnsAndSkipsAnOpenApp() {
        val start = UpdateStart({ null })
        var exited = false
        UpdateArchiveImporter.scheduleHeadlessExit(start) { exited = true }
        assertFalse(exited)
        org.robolectric.Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(exited)
        exited = false
        start.onActivityCreated(android.app.Activity(), null)
        UpdateArchiveImporter.scheduleHeadlessExit(start) { exited = true }
        org.robolectric.Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertFalse(exited)
    }

    @Test fun providerRejectsAnUnauthenticatedCallBeforeReadingTheOffer() {
        val provider = org.robolectric.Robolectric.buildContentProvider(LiteUpdateProvider::class.java).create().get()
        assertThrows(SecurityException::class.java) { provider.call(UpdatePeer.METHOD, null, Bundle()) }
    }

    @Test fun deniesCallersWithWrongPackageUidOrSigner() {
        for ((name, owners, trusted) in listOf(
            Triple("other", arrayOf(UpdatePeer.PLUS), true),
            Triple(UpdatePeer.PLUS, arrayOf("other"), true),
            Triple(UpdatePeer.PLUS, arrayOf(UpdatePeer.PLUS), false),
        )) {
            assertThrows(SecurityException::class.java) {
                UpdatePeer.requirePlusCaller(name, owners) { trusted }
            }
        }
    }

    private fun hex(bytes: ByteArray) =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun archive(host: String, key: PrivateKey, runtime: String = "test-runtime", corrupt: Boolean = false): ByteArray {
        val bundle = "signed bundle".toByteArray()
        val extra = "asset".toByteArray()
        val name = "assets/${hex(bundle)}"
        val extraName = "assets/${hex(extra)}"
        fun described(bytes: ByteArray, path: String, extension: String, key: String = hex(bytes)) = JSONObject()
            .put("key", key).put("url", "https://$host/$path").put("fileExtension", extension)
            .put("hash", Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes)))
        val manifest = JSONObject().put("id", UUID.randomUUID().toString()).put("createdAt", "2026-01-01T00:00:00.000Z")
            .put("runtimeVersion", runtime).put("launchAsset", described(bundle, name, ".bundle"))
            .put("assets", JSONArray().put(described(extra, extraName, ".html", "studio.index.html-${hex(extra)}")))
            .put("extra", JSONObject().put("expoClient", JSONObject())).put("metadata", JSONObject()).toString().toByteArray()
        val signature = Signature.getInstance("SHA256withRSA").run { initSign(key); update(manifest); sign() }
        return ByteArrayOutputStream().apply {
            ZipOutputStream(this).use { zip ->
                for ((path, data) in mapOf(
                    "manifest.json" to manifest,
                    "signature.txt" to Base64.getEncoder().encode(signature),
                    name to bundle,
                    extraName to if (corrupt) "damaged".toByteArray() else extra,
                )) {
                    zip.putNextEntry(ZipEntry(path))
                    zip.write(data)
                    zip.closeEntry()
                }
            }
        }.toByteArray()
    }

    private fun signingCertificate(key: KeyPair): String {
        val subject = X500Name("CN=Fixture")
        val certificate = JcaX509v3CertificateBuilder(subject, BigInteger.ONE, Date(0), Date(4102444800000L), subject, key.public)
            .addExtension(Extension.keyUsage, true, KeyUsage(KeyUsage.digitalSignature))
            .addExtension(Extension.extendedKeyUsage, true, ExtendedKeyUsage(KeyPurposeId.id_kp_codeSigning))
            .build(JcaContentSignerBuilder("SHA256withRSA").build(key.private))
        return "-----BEGIN CERTIFICATE-----\n${Base64.getEncoder().encodeToString(certificate.encoded)}\n-----END CERTIFICATE-----"
    }
}
