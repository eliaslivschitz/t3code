package com.t3tools.t3code.plus.control

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.os.Environment
import android.text.TextUtils
import android.util.Base64
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import com.t3tools.updates.UpdateArchiveImporter
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.util.Locale

object LocalPages {
    const val DEFAULT_THEME_COLOR = "#0B0E14"
    const val DEFAULT_ICON_COLOR = "#D4AF37"
    private const val PREFS_WEBAPPS = "t3plus_webapps"
    private const val KEY_REGISTRY = "registry"
    private const val MAX_FILE_BYTES = 1_500_000
    private const val MAX_TOTAL_BYTES = 50_000_000

    /** Goes up with "native" in a page's stamp, when the page needs something that older apps do not have. */
    private const val NATIVE_LEVEL = 1
    private val STAMP = Regex("""<meta name="t3-page" content="(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ);native=(\d{1,4})"""")
    private val ID_REGEX = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
    private val SEGMENT_REGEX = Regex("[A-Za-z0-9._~-]+")

    data class WebApp(
        val id: String,
        val title: String,
        val page: String,
        val themeColor: String = DEFAULT_THEME_COLOR,
        val iconColor: String = DEFAULT_ICON_COLOR,
        val iconText: String? = null,
        val iconDataUrl: String? = null,
        val fullScreen: Boolean = false,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("id", id)
            .put("title", title)
            .put("page", page)
            .put("themeColor", themeColor)
            .put("iconColor", iconColor)
            .put("iconText", iconText ?: JSONObject.NULL)
            .put("iconDataUrl", iconDataUrl ?: JSONObject.NULL)
            .put("fullScreen", fullScreen)

        companion object {
            fun fromJson(json: JSONObject): WebApp? {
                val id = json.optString("id").trim()
                val page = json.optString("page").trim()
                if (!isValidId(id) || page.isEmpty()) return null
                val title = json.optString("title").trim().ifEmpty { id }
                val themeColor = json.optString("themeColor").trim().ifEmpty { DEFAULT_THEME_COLOR }
                val iconColor = json.optString("iconColor").trim().ifEmpty { DEFAULT_ICON_COLOR }
                val iconText = if (json.isNull("iconText")) null else json.optString("iconText").trim().takeIf { it.isNotEmpty() }
                val iconDataUrl = if (json.isNull("iconDataUrl")) null else json.optString("iconDataUrl").trim().takeIf { it.isNotEmpty() }
                return WebApp(
                    id = id,
                    title = title,
                    page = page,
                    themeColor = themeColor,
                    iconColor = iconColor,
                    iconText = iconText,
                    iconDataUrl = iconDataUrl,
                    fullScreen = json.optBoolean("fullScreen", false),
                )
            }
        }
    }

    fun isValidId(id: String): Boolean = ID_REGEX.matches(id)

    fun privateRoot(context: Context): File = File(context.filesDir, "pages")

    fun externalRoot(): File = File(Environment.getExternalStorageDirectory(), "t3code-plus/pages")

    fun safeRelativePath(raw: String, allowDirectory: Boolean = true): String? {
        if (raw.length > 512 || raw.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
        val trimmed = raw.trimStart('/')
        if (trimmed.isEmpty()) return null
        val endsWithSlash = trimmed.endsWith('/')
        if (!allowDirectory && endsWithSlash) return null
        val clean = trimmed.trimEnd('/')
        if (clean.isEmpty()) return null
        val segments = clean.split('/')
        if (segments.any { !SEGMENT_REGEX.matches(it) || it == "." || it == ".." }) return null
        return if (endsWithSlash) "$clean/" else clean
    }

    fun resolveReadFile(root: File, rawPath: String): File? {
        val rel = safeRelativePath(rawPath, allowDirectory = true) ?: return null
        val rootCanonical = runCatching { root.canonicalPath }.getOrNull() ?: return null
        val normalized = if (rel.endsWith('/')) "${rel}index.html" else rel
        val direct = File(root, normalized)
        return when {
            isInsideRoot(direct, rootCanonical) && direct.isFile -> direct
            !rel.endsWith('/') -> {
                val dirCandidate = File(root, rel)
                val dirIndex = File(dirCandidate, "index.html")
                if (isInsideRoot(dirIndex, rootCanonical) && dirCandidate.isDirectory && dirIndex.isFile) dirIndex else null
            }
            else -> null
        }
    }

    private fun isInsideRoot(file: File, rootCanonicalPath: String): Boolean = runCatching {
        file.canonicalPath.startsWith(rootCanonicalPath + File.separator)
    }.getOrDefault(false)

    private fun buildAssetLoader(origin: String, opener: (String) -> Pair<String, InputStream>?): WebViewAssetLoader =
        WebViewAssetLoader.Builder()
            .setDomain(Uri.parse(origin).host!!)
            .addPathHandler("/") { path ->
                val headers = mapOf("Cache-Control" to "no-cache")
                val resolved = opener(path)
                if (resolved != null) {
                    val (fileName, stream) = resolved
                    val mime = EntryPages.mime(fileName)
                    val text = mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("xml") || mime == "image/svg+xml"
                    return@addPathHandler WebResourceResponse(mime, if (text) "utf-8" else null, 200, "OK", headers, stream)
                }
                val html = "<!doctype html><meta name=viewport content=\"width=device-width\"><body style=\"font:16px sans-serif;" +
                    "padding:24px;background:#0B0E14;color:#C9D1D9\">Page not found: ${TextUtils.htmlEncode(path)}"
                WebResourceResponse("text/html", "utf-8", 404, "Not Found", headers, html.byteInputStream())
            }
            .build()

    fun privateAssetLoader(context: Context): WebViewAssetLoader =
        buildAssetLoader(EntryPages.ORIGIN) { path -> openPrivateOrBundledStream(context, path) }

    fun externalAssetLoader(): WebViewAssetLoader =
        buildAssetLoader(EntryPages.EXTERNAL_ORIGIN) { path -> openExternalStream(path) }

    fun openPrivateOrBundledStream(context: Context, rawPath: String): Pair<String, InputStream>? {
        val privateFile = resolveReadFile(privateRoot(context), rawPath)
        val bundledName = EntryPages.bundledAssetPath(rawPath)
        if (privateFile != null && (bundledName == null || mayReplace(context, bundledName, privateFile))) {
            return runCatching { privateFile.name to FileInputStream(privateFile) as InputStream }.getOrNull()
        }
        if (bundledName != null) {
            return runCatching { bundledName to openOwn(context, bundledName) }.getOrNull()
        }
        return null
    }

    /** A copy of the studio that was pushed to be tried, while it may stand in for the page of the app. */
    fun pushedStudio(context: Context): String? {
        val page = "${EntryPages.SOUND_STUDIO}/index.html"
        return resolveReadFile(privateRoot(context), page)?.takeIf { mayReplace(context, page, it) }?.readText()
    }

    private fun openOwn(context: Context, bundledName: String): InputStream =
        UpdateArchiveImporter.openPage(context, bundledName) ?: context.assets.open(bundledName)

    /**
     * A page with a stamp that comes with the app gives way only to a newer one that this app can run.
     * Without this, a copy that was pushed once hides the page of every later version of the app.
     */
    private fun mayReplace(context: Context, bundledName: String, copy: File): Boolean {
        val own = stamp { openOwn(context, bundledName) } ?: return true
        val other = stamp { FileInputStream(copy) } ?: return false
        return other.built > own.built && other.native <= NATIVE_LEVEL
    }

    private class Stamp(val built: String, val native: Int)

    private fun stamp(open: () -> InputStream?): Stamp? = runCatching {
        open()?.bufferedReader()?.useLines { lines -> lines.take(16).firstNotNullOfOrNull { STAMP.find(it) } }
    }.getOrNull()?.let { Stamp(built = it.groupValues[1], native = it.groupValues[2].toInt()) }

    fun openExternalStream(rawPath: String, root: File = externalRoot()): Pair<String, InputStream>? {
        val externalFile = runCatching { resolveReadFile(root, rawPath) }.getOrNull() ?: return null
        return runCatching { externalFile.name to FileInputStream(externalFile) as InputStream }.getOrNull()
    }

    fun openStream(context: Context, rawPath: String): Pair<String, InputStream>? =
        openPrivateOrBundledStream(context, rawPath) ?: openExternalStream(rawPath)

    fun resolveOriginForLocal(
        hasPrivateOrBundled: Boolean,
        hasExternal: Boolean,
    ): String = when {
        hasPrivateOrBundled -> EntryPages.ORIGIN
        hasExternal -> EntryPages.EXTERNAL_ORIGIN
        else -> EntryPages.ORIGIN
    }

    fun localOriginForPath(context: Context, rawPath: String): String {
        val hasPrivateOrBundled = runCatching {
            openPrivateOrBundledStream(context, rawPath)?.second?.use { true } == true
        }.getOrDefault(false)
        if (hasPrivateOrBundled) return resolveOriginForLocal(hasPrivateOrBundled = true, hasExternal = false)
        val hasExternal = runCatching {
            openExternalStream(rawPath)?.second?.use { true } == true
        }.getOrDefault(false)
        return resolveOriginForLocal(hasPrivateOrBundled = false, hasExternal = hasExternal)
    }

    fun pageUrl(context: Context, page: EntryPages.Page, serverUrl: String?): String? = when (page) {
        is EntryPages.BbPath -> EntryPages.url(page, serverUrl)
        is EntryPages.Local -> EntryPages.url(page, null, localOriginForPath(context, page.path))
    }

    fun exists(context: Context, rawPath: String): Boolean =
        runCatching { openStream(context, rawPath)?.second?.use { true } == true }.getOrDefault(false)

    fun writeFile(
        context: Context,
        rawPath: String,
        content: String,
        encoding: String = "utf8",
        clearDir: Boolean = false,
    ): JSONObject {
        val rel = safeRelativePath(rawPath, allowDirectory = false)
            ?: throw IllegalArgumentException("Invalid local page path \"$rawPath\"")
        val bytes = if (encoding.equals("base64", ignoreCase = true)) {
            runCatching { Base64.decode(content, Base64.DEFAULT) }
                .getOrElse { throw IllegalArgumentException("Invalid base64 content for \"$rel\"") }
        } else {
            content.toByteArray(Charsets.UTF_8)
        }
        if (bytes.size > MAX_FILE_BYTES) {
            throw IllegalArgumentException("File \"$rel\" exceeds $MAX_FILE_BYTES bytes")
        }

        val root = privateRoot(context).apply { mkdirs() }
        val rootCanonical = root.canonicalPath
        val firstSegment = rel.substringBefore('/')
        if (clearDir && '/' in rel && isValidId(firstSegment)) {
            val appDir = File(root, firstSegment)
            if (isInsideRoot(appDir, rootCanonical) && appDir.exists()) {
                appDir.deleteRecursively()
            }
        }

        val target = File(root, rel)
        if (!isInsideRoot(target, rootCanonical)) {
            throw IllegalArgumentException("Path escapes local pages storage: \"$rel\"")
        }
        val existingBytes = if (target.isFile) target.length() else 0L
        val currentTotal = directorySize(root) - existingBytes
        if (currentTotal + bytes.size > MAX_TOTAL_BYTES) {
            throw IllegalArgumentException("Local pages storage quota (${MAX_TOTAL_BYTES / (1024 * 1024)} MB) exceeded")
        }

        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, ".${target.name}.tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(target)) {
            target.writeBytes(bytes)
            tmp.delete()
        }

        return JSONObject()
            .put("path", rel)
            .put("bytes", bytes.size)
            .put("url", "${EntryPages.ORIGIN}/$rel")
    }

    fun deletePath(context: Context, rawPath: String): Boolean {
        val rel = safeRelativePath(rawPath, allowDirectory = true) ?: return false
        val clean = rel.trimEnd('/')
        if (clean.isEmpty()) return false
        val root = privateRoot(context)
        var deleted = false
        val rootCanonical = runCatching { root.canonicalPath }.getOrNull()
        if (rootCanonical != null) {
            val target = File(root, clean)
            if (isInsideRoot(target, rootCanonical) && target.exists()) {
                deleted = if (target.isDirectory) target.deleteRecursively() else target.delete()
            }
        }
        if ('/' !in clean && isValidId(clean)) {
            if (removeWebApp(context, clean)) {
                deleted = true
            }
        }
        return deleted
    }

    fun loadRegistry(context: Context): LinkedHashMap<String, WebApp> {
        val map = linkedMapOf<String, WebApp>()
        val prefs = context.getSharedPreferences(PREFS_WEBAPPS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_REGISTRY, null) ?: return map
        val arr = runCatching { JSONArray(raw) }.getOrNull() ?: return map
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val app = WebApp.fromJson(obj) ?: continue
            map[app.id] = app
        }
        return map
    }

    private fun writeRegistry(context: Context, map: Map<String, WebApp>) {
        val arr = JSONArray()
        for (app in map.values) arr.put(app.toJson())
        context.getSharedPreferences(PREFS_WEBAPPS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_REGISTRY, arr.toString())
            .apply()
    }

    fun saveWebApp(context: Context, app: WebApp): WebApp {
        val map = loadRegistry(context)
        map[app.id] = app
        writeRegistry(context, map)
        return app
    }

    fun removeWebApp(context: Context, id: String): Boolean {
        val map = loadRegistry(context)
        val removed = map.remove(id) != null
        if (removed) writeRegistry(context, map)
        return removed
    }

    fun getWebApp(context: Context, id: String): WebApp? {
        if (!isValidId(id)) return null
        loadRegistry(context)[id]?.let { return it }
        readManifestMeta(File(privateRoot(context), id), id)?.let { return it }
        runCatching { readManifestMeta(File(externalRoot(), id), id) }.getOrNull()?.let { return it }
        // Comes with the app. A private page with the same name is served in its place.
        if (id == EntryPages.SOUND_STUDIO) {
            return WebApp(id = id, title = context.getString(R.string.sound_studio_title), page = "local:$id/", iconText = "♪")
        }
        val localDir = "$id/"
        if (exists(context, localDir)) {
            return WebApp(id = id, title = prettyTitle(id), page = "local:$localDir")
        }
        val htmlPath = "$id.html"
        if (exists(context, htmlPath)) {
            return WebApp(id = id, title = prettyTitle(id), page = "local:$htmlPath")
        }
        return null
    }

    private fun readManifestMeta(dir: File, id: String): WebApp? {
        if (!dir.isDirectory) return null
        val meta = File(dir, "app.json")
        if (!meta.isFile || meta.length() > 64 * 1024) return null
        val json = runCatching { JSONObject(meta.readText(Charsets.UTF_8)) }.getOrNull() ?: return null
        val title = json.optString("title").trim().ifEmpty { prettyTitle(id) }
        val themeColor = json.optString("themeColor").trim().ifEmpty { DEFAULT_THEME_COLOR }
        val iconColor = json.optString("iconColor").trim().ifEmpty { DEFAULT_ICON_COLOR }
        val iconText = json.optString("iconText").trim().takeIf { it.isNotEmpty() }
        val iconDataUrl = json.optString("iconDataUrl").trim().takeIf { it.isNotEmpty() }
        return WebApp(
            id = id,
            title = title,
            page = "local:$id/",
            themeColor = themeColor,
            iconColor = iconColor,
            iconText = iconText,
            iconDataUrl = iconDataUrl,
            fullScreen = json.optBoolean("fullScreen", false),
        )
    }

    fun listApps(context: Context): List<Pair<WebApp, String>> {
        val byId = linkedMapOf<String, Pair<WebApp, String>>()
        for ((id, app) in loadRegistry(context)) {
            val source = if (app.page.startsWith("local:")) "local" else "web"
            byId[id] = app to source
        }
        scanRoot(privateRoot(context), "local", byId)
        runCatching { scanRoot(externalRoot(), "sdcard", byId) }
            .onFailure { BbLog.w("LocalPages", "Could not list shared-storage pages", it) }
        if (EntryPages.SOUND_STUDIO !in byId) {
            getWebApp(context, EntryPages.SOUND_STUDIO)?.let { byId[it.id] = it to "bundled" }
        }
        return byId.values.toList()
    }

    private fun scanRoot(root: File, source: String, out: LinkedHashMap<String, Pair<WebApp, String>>) {
        if (!root.isDirectory) return
        val entries = root.listFiles()?.sortedBy { it.name.lowercase(Locale.ROOT) } ?: return
        for (entry in entries) {
            if (entry.isDirectory && isValidId(entry.name) && File(entry, "index.html").isFile) {
                if (entry.name !in out) {
                    val app = readManifestMeta(entry, entry.name)
                        ?: WebApp(id = entry.name, title = prettyTitle(entry.name), page = "local:${entry.name}/")
                    out[entry.name] = app to source
                }
            } else if (entry.isFile && (entry.name.endsWith(".html", ignoreCase = true) || entry.name.endsWith(".htm", ignoreCase = true))) {
                val baseId = entry.name.substringBeforeLast('.')
                if (isValidId(baseId) && baseId !in out) {
                    out[baseId] = WebApp(id = baseId, title = prettyTitle(baseId), page = "local:${entry.name}") to source
                }
            }
        }
    }

    fun listAll(context: Context): JSONArray {
        val pinned = WebAppShortcuts.pinnedIds(context)
        val arr = JSONArray()
        for ((app, source) in listApps(context)) {
            val fileCount = countFilesForPage(context, app.page)
            arr.put(
                app.toJson()
                    .put("source", source)
                    .put("files", fileCount)
                    .put("pinned", app.id in pinned)
                    // Which page opens, when there is one in the app and one in its storage.
                    .putOpt("built", stamp { openStream(context, app.page.removePrefix("local:"))?.second }?.built),
            )
        }
        return arr
    }

    private fun countFilesForPage(context: Context, page: String): Int {
        if (!page.startsWith("local:")) return 0
        val rel = safeRelativePath(page.removePrefix("local:"), allowDirectory = true)?.trimEnd('/') ?: return 0
        val folder = rel.substringBefore('/')
        val priv = File(privateRoot(context), folder)
        if (priv.isDirectory) return priv.walkTopDown().count { it.isFile }
        if (priv.isFile) return 1
        val ext = runCatching { File(externalRoot(), folder) }.getOrNull()
        if (ext != null && ext.isDirectory) return ext.walkTopDown().count { it.isFile }
        if (ext != null && ext.isFile) return 1
        return 0
    }

    private fun directorySize(dir: File): Long {
        if (!dir.exists()) return 0L
        var total = 0L
        dir.walkTopDown().forEach { f ->
            if (f.isFile) total += f.length()
        }
        return total
    }

    fun resolveIconBitmap(context: Context, app: WebApp): Bitmap {
        decodeDataUrl(app.iconDataUrl)?.let { return scaleBitmap(it, 192) }
        for (iconName in listOf("${app.id}/icon.png", "${app.id}/icon.webp")) {
            val stream = openStream(context, iconName)?.second
            if (stream != null) {
                val decoded = runCatching { stream.use { BitmapFactory.decodeStream(it) } }.getOrNull()
                if (decoded != null) return scaleBitmap(decoded, 192)
            }
        }
        return renderMonogramIcon(app)
    }

    private fun decodeDataUrl(dataUrl: String?): Bitmap? {
        if (dataUrl.isNullOrBlank() || !dataUrl.startsWith("data:image/")) return null
        val comma = dataUrl.indexOf(',')
        if (comma < 0) return null
        val header = dataUrl.substring(0, comma)
        if (!header.contains(";base64")) return null
        val b64 = dataUrl.substring(comma + 1)
        return runCatching {
            val raw = Base64.decode(b64, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(raw, 0, raw.size)
        }.getOrNull()
    }

    private fun scaleBitmap(src: Bitmap, size: Int): Bitmap =
        if (src.width == size && src.height == size) src else Bitmap.createScaledBitmap(src, size, size, true)

    private fun renderMonogramIcon(app: WebApp): Bitmap {
        val size = 192
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val bgColor = runCatching { Color.parseColor(app.themeColor) }.getOrDefault(Color.parseColor(DEFAULT_THEME_COLOR))
        val accent = runCatching { Color.parseColor(app.iconColor) }.getOrDefault(Color.parseColor(DEFAULT_ICON_COLOR))

        canvas.drawColor(bgColor)
        val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = accent
            style = Paint.Style.STROKE
            strokeWidth = 6f
        }
        val center = size / 2f
        val rect = RectF(center - 48f, center - 48f, center + 48f, center + 48f)
        canvas.drawRoundRect(rect, 26f, 26f, ringPaint)

        val monogram = (app.iconText?.takeIf { it.isNotBlank() } ?: app.title)
            .trim()
            .take(2)
            .uppercase(Locale.ROOT)
        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = accent
            textSize = if (monogram.length <= 1) 52f else 42f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        val baseline = center - (textPaint.descent() + textPaint.ascent()) / 2f
        canvas.drawText(monogram, center, baseline, textPaint)
        return bmp
    }

    private fun prettyTitle(id: String): String =
        id.split('-', '_', '.').filter { it.isNotEmpty() }
            .joinToString(" ") { part -> part.replaceFirstChar { it.uppercaseChar() } }
            .ifEmpty { id }
}
