package com.t3tools.t3code.plus.control.mailbox

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.math.BigInteger
import java.net.URI
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import java.util.UUID

interface MailboxKeyBackend {
    fun publicJwk(environmentId: String): JSONObject
    fun signEs256(environmentId: String, signingInput: ByteArray): ByteArray
    fun deleteKey(environmentId: String)
}

object MailboxKeyStore {
    @Volatile
    internal var backend: MailboxKeyBackend = AndroidKeyStoreMailboxBackend

    fun publicJwk(environmentId: String): JSONObject = backend.publicJwk(environmentId)

    fun deleteKey(environmentId: String) = backend.deleteKey(environmentId)

    fun createDpopProof(
        environmentId: String,
        method: String,
        url: String,
        accessToken: String,
        nowEpochSeconds: Long = System.currentTimeMillis() / 1000L,
        jti: String = UUID.randomUUID().toString(),
    ): String {
        val jwk = backend.publicJwk(environmentId)
        val header = JSONObject()
            .put("typ", "dpop+jwt")
            .put("alg", "ES256")
            .put("jwk", jwk)
            .toString()
        val ath = base64Url(MessageDigest.getInstance("SHA-256").digest(accessToken.toByteArray(Charsets.UTF_8)))
        val payload = JSONObject()
            .put("htm", method.uppercase())
            .put("htu", normalizeHtu(url))
            .put("jti", jti)
            .put("iat", nowEpochSeconds)
            .put("ath", ath)
            .toString()
        val encodedHeader = base64Url(header.toByteArray(Charsets.UTF_8))
        val encodedPayload = base64Url(payload.toByteArray(Charsets.UTF_8))
        val signingInput = "$encodedHeader.$encodedPayload"
        val rawSig = backend.signEs256(environmentId, signingInput.toByteArray(Charsets.US_ASCII))
        return "$signingInput.${base64Url(rawSig)}"
    }

    internal fun normalizeHtu(rawUrl: String): String {
        val uri = URI(rawUrl)
        val scheme = requireNotNull(uri.scheme).lowercase()
        val host = requireNotNull(uri.host).lowercase()
        val defaultPort = when (scheme) {
            "https" -> 443
            "http" -> 80
            else -> -1
        }
        val portPart = if (uri.port != -1 && uri.port != defaultPort) ":${uri.port}" else ""
        val path = uri.rawPath.orEmpty().ifEmpty { "/" }
        return "$scheme://$host$portPart$path"
    }

    internal fun publicJwkFromEcPublicKey(publicKey: ECPublicKey): JSONObject {
        val point = publicKey.w
        return JSONObject()
            .put("kty", "EC")
            .put("crv", "P-256")
            .put("x", base64Url(unsignedScalar32(point.affineX)))
            .put("y", base64Url(unsignedScalar32(point.affineY)))
    }

    internal fun derToRawSignature(der: ByteArray): ByteArray {
        var offset = 0
        fun expect(tag: Int) {
            require(offset < der.size && (der[offset++].toInt() and 0xff) == tag) {
                "Malformed ECDSA DER signature"
            }
        }
        fun readLength(): Int {
            val first = der[offset++].toInt() and 0xff
            if (first < 0x80) return first
            var len = 0
            repeat(first and 0x7f) {
                len = (len shl 8) or (der[offset++].toInt() and 0xff)
            }
            return len
        }
        fun readInteger(): BigInteger {
            expect(0x02)
            val len = readLength()
            val value = BigInteger(1, der.copyOfRange(offset, offset + len))
            offset += len
            return value
        }
        expect(0x30)
        readLength()
        return unsignedScalar32(readInteger()) + unsignedScalar32(readInteger())
    }

    private fun unsignedScalar32(value: BigInteger): ByteArray {
        val bytes = value.toByteArray()
        return when {
            bytes.size == 32 -> bytes
            bytes.size > 32 -> bytes.copyOfRange(bytes.size - 32, bytes.size)
            else -> ByteArray(32 - bytes.size) + bytes
        }
    }

    internal fun base64Url(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}

internal object AndroidKeyStoreMailboxBackend : MailboxKeyBackend {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val ALIAS_PREFIX = "t3plus_mailbox_dpop_"

    private fun aliasFor(environmentId: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(environmentId.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        return "$ALIAS_PREFIX${digest.take(24)}"
    }

    @Synchronized
    private fun ensureKeyEntry(environmentId: String): KeyStore.PrivateKeyEntry {
        val alias = aliasFor(environmentId)
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = ks.getEntry(alias, null) as? KeyStore.PrivateKeyEntry
        if (existing != null) return existing
        val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE)
        // Deliberately omit user-authentication, unlocked-device, and StrongBox requirements
        // so background WorkManager DPoP signing works while the screen is locked.
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .build()
        kpg.initialize(spec)
        kpg.generateKeyPair()
        return ks.getEntry(alias, null) as KeyStore.PrivateKeyEntry
    }

    override fun publicJwk(environmentId: String): JSONObject {
        val entry = ensureKeyEntry(environmentId)
        val pub = entry.certificate.publicKey as ECPublicKey
        return MailboxKeyStore.publicJwkFromEcPublicKey(pub)
    }

    override fun signEs256(environmentId: String, signingInput: ByteArray): ByteArray {
        val entry = ensureKeyEntry(environmentId)
        val der = Signature.getInstance("SHA256withECDSA").run {
            initSign(entry.privateKey)
            update(signingInput)
            sign()
        }
        return MailboxKeyStore.derToRawSignature(der)
    }

    @Synchronized
    override fun deleteKey(environmentId: String) {
        val alias = aliasFor(environmentId)
        runCatching {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (ks.containsAlias(alias)) {
                ks.deleteEntry(alias)
            }
        }
    }
}

internal class InMemoryMailboxKeyBackend : MailboxKeyBackend {
    private val pairs = mutableMapOf<String, Pair<PrivateKey, ECPublicKey>>()

    @Synchronized
    private fun ensurePair(environmentId: String): Pair<PrivateKey, ECPublicKey> =
        pairs.getOrPut(environmentId) {
            val kp = KeyPairGenerator.getInstance("EC").run {
                initialize(ECGenParameterSpec("secp256r1"))
                generateKeyPair()
            }
            kp.private to (kp.public as ECPublicKey)
        }

    override fun publicJwk(environmentId: String): JSONObject =
        MailboxKeyStore.publicJwkFromEcPublicKey(ensurePair(environmentId).second)

    override fun signEs256(environmentId: String, signingInput: ByteArray): ByteArray {
        val der = Signature.getInstance("SHA256withECDSA").run {
            initSign(ensurePair(environmentId).first)
            update(signingInput)
            sign()
        }
        return MailboxKeyStore.derToRawSignature(der)
    }

    @Synchronized
    override fun deleteKey(environmentId: String) {
        pairs.remove(environmentId)
    }
}
