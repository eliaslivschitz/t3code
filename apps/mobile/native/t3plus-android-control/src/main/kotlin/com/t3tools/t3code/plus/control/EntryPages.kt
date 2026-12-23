package com.t3tools.t3code.plus.control

import android.content.Context
import java.net.URI

object EntryPages {
    const val ORIGIN = "https://pages.t3plus.invalid"
    const val EXTERNAL_ORIGIN = "https://sdcard.t3plus.invalid"
    const val SOUND_STUDIO = "sound-studio"
    val ENTRIES = listOf("home")
    private const val MAX_CHARS = 1024
    private val LOCAL_SEGMENT = Regex("[A-Za-z0-9._~-]+")

    sealed interface Page { val spec: String }
    data class BbPath(val path: String) : Page { override val spec get() = "t3:$path" }
    data class Local(val path: String) : Page { override val spec get() = "local:$path" }

    class BadPage(message: String) : IllegalArgumentException(message)

    private const val FORMS = "A page is t3 (T3Code+ as it is) or local:<folder or file>"

    fun parse(text: String?, serverUrl: String?): Page? {
        val t = text?.trim().orEmpty()
        if (t.isEmpty() || t == "t3" || t == "bb") return null
        if (t.length > MAX_CHARS || t.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) throw BadPage(FORMS)
        return when {
            t.startsWith("local:") -> local(t.removePrefix("local:"))
            t.startsWith("t3:") -> appPath(t.removePrefix("t3:"))
            t.startsWith("bb:") -> appPath(t.removePrefix("bb:"))
            t.startsWith("/") -> appPath(t)
            t.startsWith("https://") || t.startsWith("http://") -> {
                val base = serverUrl ?: throw BadPage("No active server origin is set for this page")
                if (!AndroidBridge.sameOrigin(t, base)) throw BadPage("$t is not on $base")
                val u = URI(t)
                appPath((u.rawPath?.takeIf { it.isNotEmpty() } ?: "/") + (u.rawQuery?.let { "?$it" } ?: "") + (u.rawFragment?.let { "#$it" } ?: ""))
            }
            else -> throw BadPage(FORMS)
        }
    }

    private fun appPath(path: String): BbPath {
        if (!path.startsWith("/") || path.startsWith("//")) throw BadPage("t3:$path: the path must start with a single /")
        return BbPath(path)
    }

    private fun local(raw: String): Local {
        val path = raw.trimStart('/')
        val segments = path.split('/')
        val bad = segments.dropLast(1).any { !it.matches(LOCAL_SEGMENT) || it == "." || it == ".." } ||
            segments.last().let { it.isNotEmpty() && (!it.matches(LOCAL_SEGMENT) || it == "." || it == "..") }
        if (bad) throw BadPage("local:$raw: use folder and file names of letters, digits, . _ ~ - only")
        val last = segments.last()
        return Local(if (last.isEmpty() || '.' in last) path else "$path/")
    }

    fun url(page: Page, serverUrl: String?, localOrigin: String = ORIGIN): String? = when (page) {
        is BbPath -> serverUrl?.let(AndroidBridge::originRule)?.let { it + page.path }
        is Local -> "$localOrigin/${page.path}"
    }

    fun describe(page: Page?): String = when (page) {
        null -> "T3Code+ as it is"
        is BbPath -> "the route ${page.path}"
        is Local -> "bundled page ${page.path}"
    }

    fun bundledAssetPath(path: String): String? {
        if (path.length > MAX_CHARS || path.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
        val trimmed = path.trimStart('/')
        if (trimmed.isEmpty()) return null
        val segments = trimmed.split('/')
        if (segments.first() != "launcher" && segments.first() != SOUND_STUDIO) return null
        val bad = segments.dropLast(1).any { !it.matches(LOCAL_SEGMENT) || it == "." || it == ".." } ||
            segments.last().let { it.isNotEmpty() && (!it.matches(LOCAL_SEGMENT) || it == "." || it == "..") }
        if (bad) return null
        val last = segments.last()
        return when {
            last.isEmpty() -> "${trimmed}index.html"
            '.' !in last -> "$trimmed/index.html"
            else -> trimmed
        }
    }

    fun mime(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "html", "htm" -> "text/html"
        "js", "mjs" -> "text/javascript"
        "css" -> "text/css"
        "json", "map" -> "application/json"
        "webmanifest" -> "application/manifest+json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "ico" -> "image/x-icon"
        "txt", "md" -> "text/plain"
        "woff" -> "font/woff"
        "woff2" -> "font/woff2"
        "ttf" -> "font/ttf"
        "otf" -> "font/otf"
        "wasm" -> "application/wasm"
        "mp3" -> "audio/mpeg"
        "ogg" -> "audio/ogg"
        "wav" -> "audio/wav"
        "mp4" -> "video/mp4"
        "webm" -> "video/webm"
        else -> "application/octet-stream"
    }

    private fun prefs(context: Context) = context.getSharedPreferences("t3plus_control", Context.MODE_PRIVATE)

    fun stored(context: Context, entry: String): Page? {
        if (entry !in ENTRIES) return null
        val p = prefs(context)
        val key = "page.$entry"
        if (!p.contains(key)) return null
        return runCatching { parse(p.getString(key, null), null) }.getOrNull()
    }

    fun store(context: Context, entry: String, page: Page?) {
        if (entry !in ENTRIES) return
        prefs(context).edit().putString("page.$entry", page?.spec ?: "t3").apply()
    }
}
