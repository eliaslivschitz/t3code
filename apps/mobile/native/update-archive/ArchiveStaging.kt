package com.t3tools.updates

import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest

internal class ArchiveStaging(private val directory: File) {
    @Volatile var active: File? = null
        private set

    @Synchronized
    fun cleanInterrupted() {
        if (!directory.exists()) return
        val interrupted = directory.listFiles { file -> file.extension == "part" || file.extension == "t3update" }
            ?: error("Cannot inspect update staging directory")
        interrupted.forEach { Files.delete(it.toPath()) }
    }

    // Expo reads active on its own OkHttp threads while the importer owns this lock.
    @Synchronized
    fun <T> importRelease(
        sha256: String,
        size: Long,
        runtime: String,
        download: () -> InputStream,
        verify: (File) -> T,
        fetch: (T) -> String,
    ): String {
        require(sha256.matches(Regex("[0-9a-f]{64}"))) { "Invalid release digest" }
        require(size in 1L..256L * 1024 * 1024) { "Invalid release size (maximum 256 MiB)" }
        check(directory.isDirectory || directory.mkdirs()) { "Cannot create update staging directory" }
        cleanInterrupted()
        val receipt = File(directory, "$sha256.accepted")
        if (receipt.isFile && receipt.readText() == runtime) return "already-imported"
        val archive = File(directory, "$sha256.t3update")
        val part = File(directory, "$sha256.part")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            download().use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var count = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n == -1) break
                        count += n
                        require(count <= size) { "Archive exceeds offered size" }
                        digest.update(buffer, 0, n)
                        output.write(buffer, 0, n)
                    }
                    require(count == size) { "Incomplete update archive" }
                }
            }
            require(digest.digest().joinToString("") { "%02x".format(it) } == sha256) { "Archive digest mismatch" }
            Files.move(part.toPath(), archive.toPath(), ATOMIC_MOVE)
            val candidate = verify(archive)
            active = archive
            val status = fetch(candidate)
            part.writeText(runtime)
            Files.move(part.toPath(), receipt.toPath(), ATOMIC_MOVE)
            return status
        } finally {
            active = null
            Files.deleteIfExists(archive.toPath())
            Files.deleteIfExists(part.toPath())
        }
    }
}
