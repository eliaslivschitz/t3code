package com.t3tools.t3code.plus.control

import android.app.role.RoleManager
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.net.URI

object AndroidBridge {
    const val JS_NAME = "t3plusAndroid"
    val FILES_ACTIONS = setOf("list", "stat", "read", "write", "delete", "mkdir", "move", "download")
    val NOTIFY_ACTIONS = setOf("post", "cancel", "cancelAll")
    val SCREEN_ACTIONS = setOf("tap", "swipe", "click_text", "type_text", "back", "home", "recents", "notifications", "quick_settings", "ui_tree")
    val HEADLESS_ACTIONS = setOf("open", "screenshot", "ui_tree", "tap", "click_text", "type_text", "swipe", "back", "close")
    private const val MAX_MESSAGE_CHARS = 2 * 1024 * 1024
    private const val MAX_PERMISSIONS = 64
    private const val MAX_ROWS = 500
    private val PACKAGE = Regex("""[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+""")
    private val CLASS = Regex("""\.?[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*""")
    private val OPEN_SCHEMES = setOf("geo", "https", "http", "tel", "mailto", "sms", "smsto")

    data class Role(val androidRole: String, val settingsAction: String)
    data class RoleState(val available: Boolean, val held: Boolean)

    val ROLES = linkedMapOf(
        "home" to Role(RoleManager.ROLE_HOME, Settings.ACTION_HOME_SETTINGS),
    )
    val HOST_SCREENS = setOf("roles", "permissions", "apps", "webapps")

    sealed interface Request { val id: Any? }
    data class Status(override val id: Any?) : Request
    data class RequestRole(override val id: Any?, val role: String) : Request
    data class RequestPermissions(override val id: Any?, val permissions: List<String>) : Request
    data class Location(override val id: Any?) : Request
    data class Query(
        override val id: Any?, val uri: String, val permission: String, val columns: List<String>?,
        val where: String?, val args: List<String>, val sort: String?, val limit: Int,
    ) : Request
    data class Open(override val id: Any?, val uri: String) : Request
    data class Health(override val id: Any?, val types: List<String>, val days: Int) : Request
    data class RequestSpecial(override val id: Any?, val name: String) : Request
    data class SetPage(override val id: Any?, val entry: String, val page: EntryPages.Page?) : Request
    data class Show(override val id: Any?, val page: EntryPages.Page?) : Request
    data class Apps(override val id: Any?, val icons: Boolean, val iconSize: Int) : Request
    data class Launch(override val id: Any?, val pkg: String, val activity: String?) : Request
    data class Activity(override val id: Any?) : Request
    data class OpenHost(override val id: Any?, val screen: String) : Request
    data class ListPages(override val id: Any?) : Request
    data class WritePage(
        override val id: Any?, val path: String, val content: String, val encoding: String, val clearDir: Boolean,
    ) : Request
    data class DeletePage(override val id: Any?, val path: String) : Request
    data class SaveWebApp(
        override val id: Any?, val appId: String, val title: String, val page: String,
        val themeColor: String?, val iconColor: String?, val iconText: String?, val iconDataUrl: String?,
        val fullScreen: Boolean,
    ) : Request
    data class OpenWebApp(
        override val id: Any?, val appId: String?, val page: EntryPages.Page?,
        val title: String?, val themeColor: String?, val fullScreen: Boolean,
    ) : Request
    data class PinWebApp(
        override val id: Any?, val appId: String, val title: String?, val page: String?,
        val themeColor: String?, val iconColor: String?, val iconText: String?, val iconDataUrl: String?,
        val fullScreen: Boolean?,
    ) : Request
    data class Preview(
        override val id: Any?, val action: String, val url: String?, val title: String?,
        val awake: Boolean?, val fullScreen: Boolean?, val hard: Boolean,
        val themeColor: String?,
    ) : Request

    val PREVIEW_ACTIONS = setOf("open", "reload", "navigate", "awake", "status", "close")
    val DEVICE_ACTIONS = setOf(
        "set_alarm",
        "set_timer",
        "set_brightness",
        "set_volume",
        "flashlight",
        "clipboard_read",
        "clipboard_write",
        "create_calendar_event",
        "call",
    )
    const val SMS_READ_ONLY = "SMS is read-only in T3Code+: read messages with query content://sms/inbox, or open the messaging app with open sms:<number>"

    data class ScreenAction(override val id: Any?, val action: String, val params: JSONObject) : Request
    data class HeadlessWindow(override val id: Any?, val action: String, val params: JSONObject) : Request
    data class UserActions(override val id: Any?, val limit: Int) : Request
    data class Files(override val id: Any?, val action: String, val params: JSONObject) : Request
    data class Notify(override val id: Any?, val action: String, val params: JSONObject) : Request
    data class InstallApk(override val id: Any?, val params: JSONObject) : Request
    data class StartIntent(override val id: Any?, val params: JSONObject) : Request
    data class Events(override val id: Any?, val since: Long) : Request
    data class Notifications(override val id: Any?, val limit: Int) : Request
    data class DeviceAction(override val id: Any?, val action: String, val params: JSONObject) : Request

    const val BRIDGE_VERSION = 2
    val METHODS = listOf(
        "status", "requestRole", "requestPermissions", "location", "health", "requestSpecial", "query", "open",
        "setPage", "show", "apps", "launch", "activity", "openHost", "listPages", "writePage",
        "deletePage", "saveWebApp", "openWebApp", "pinWebApp", "preview", "notifications",
        "deviceAction", "files", "notify", "installApk", "intent", "events",
        "screenAction", "userActions", "headlessWindow",
    )

    private fun action(id: Any?, params: JSONObject, method: String, allowed: Set<String>): String {
        val action = params.optString("action")
        if (action !in allowed) throw BadRequest(id, "Unknown $method action \"$action\". Actions: ${allowed.joinToString()}")
        return action
    }

    class BadRequest(val id: Any?, message: String) : Exception(message)

    fun parse(message: String, runtimePermissions: Set<String>, sdk: Int = 36, serverUrl: String? = null): Request {
        if (message.length > MAX_MESSAGE_CHARS) throw BadRequest(null, "Message too large")
        val json = try { JSONObject(message) } catch (e: JSONException) { throw BadRequest(null, "Not a JSON object") }
        val id = json.opt("id")
        val params = json.optJSONObject("params") ?: JSONObject()
        return when (val method = json.optString("method")) {
            "status" -> Status(id)
            "requestRole" -> {
                val role = params.optString("role")
                if (role !in ROLES) throw BadRequest(id, "Unknown role \"$role\". Roles: ${ROLES.keys.joinToString()}")
                RequestRole(id, role)
            }
            "requestPermissions" -> {
                val list = params.optJSONArray("permissions") ?: throw BadRequest(id, "params.permissions must be an array")
                if (list.length() !in 1..MAX_PERMISSIONS) throw BadRequest(id, "Ask for 1 to $MAX_PERMISSIONS permissions")
                val perms = (0 until list.length()).map { list.opt(it) as? String ?: throw BadRequest(id, "Permission names must be strings") }
                perms.firstOrNull { it !in runtimePermissions }?.let {
                    throw BadRequest(id, "T3Code+ can't ask for $it: it is not a runtime permission this app declares")
                }
                RequestPermissions(id, perms.distinct())
            }
            "location" -> Location(id)
            "health" -> {
                val types = params.strings("types")?.takeIf { it.isNotEmpty() } ?: HealthTypes.PERMISSIONS.keys.toList()
                types.firstOrNull { it !in HealthTypes.PERMISSIONS }?.let {
                    throw BadRequest(id, "Unknown health type \"$it\". Types: ${HealthTypes.PERMISSIONS.keys.joinToString()}")
                }
                Health(id, types.distinct(), params.optInt("days", 7).coerceIn(1, HealthTypes.MAX_DAYS))
            }
            "requestSpecial" -> {
                val name = params.optString("name")
                val names = SpecialAccess.all(sdk).map { it.name }
                if (name !in names) throw BadRequest(id, "Unknown special access \"$name\". On this phone: ${names.joinToString()}")
                RequestSpecial(id, name)
            }
            "query" -> {
                val uri = params.optString("uri")
                val permission = queryPermission(uri, sdk) ?: throw BadRequest(id, "T3Code+ reads only these lists: " +
                    "content://com.android.contacts/..., content://com.android.calendar/..., content://sms/..., " +
                    "content://call_log/calls, content://media/external/images|video|audio/media")
                if (permission !in runtimePermissions) throw BadRequest(id, "T3Code+ does not declare $permission")
                Query(id, uri, permission, params.strings("columns"), params.text("where"), params.strings("args").orEmpty(),
                    params.text("sort"), params.optInt("limit", 100).coerceIn(1, MAX_ROWS))
            }
            "open" -> {
                val uri = params.optString("uri")
                val scheme = runCatching { URI(uri).scheme?.lowercase() }.getOrNull()
                if (uri.length > 2048 || scheme !in OPEN_SCHEMES) throw BadRequest(id, "T3Code+ opens only ${OPEN_SCHEMES.joinToString()} links (spaces encoded)")
                Open(id, uri)
            }
            "setPage" -> {
                val entry = params.optString("entry")
                if (entry !in EntryPages.ENTRIES) throw BadRequest(id, "Unknown entry \"$entry\". Entries: ${EntryPages.ENTRIES.joinToString()}")
                SetPage(id, entry, page(id, params, serverUrl))
            }
            "show" -> Show(id, page(id, params, serverUrl))
            "apps" -> Apps(id, params.optBoolean("icons", false), params.optInt("iconSize", 96).coerceIn(24, 192))
            "launch" -> {
                val pkg = params.optString("package")
                if (pkg.length > 255 || !pkg.matches(PACKAGE)) throw BadRequest(id, "params.package must be an app's package name, such as com.whatsapp")
                val activity = params.text("activity")?.also {
                    if (it.length > 255 || !it.matches(CLASS)) throw BadRequest(id, "params.activity must be a class name")
                }
                Launch(id, pkg, activity?.let { if (it.startsWith(".")) pkg + it else it })
            }
            "activity" -> Activity(id)
            "openHost" -> {
                val screen = params.optString("screen")
                if (screen !in HOST_SCREENS) throw BadRequest(id, "Unknown screen \"$screen\". Screens: ${HOST_SCREENS.joinToString()}")
                OpenHost(id, screen)
            }
            "listPages" -> ListPages(id)
            "writePage" -> {
                val rawPath = params.text("path") ?: throw BadRequest(id, "params.path is required")
                if (LocalPages.safeRelativePath(rawPath, allowDirectory = false) == null) {
                    throw BadRequest(id, "Invalid file path \"$rawPath\"")
                }
                if (!params.has("content") || params.isNull("content")) throw BadRequest(id, "params.content is required")
                val content = params.opt("content") as? String ?: throw BadRequest(id, "params.content must be a string")
                val encoding = params.text("encoding") ?: "utf8"
                if (encoding != "utf8" && encoding != "base64") throw BadRequest(id, "params.encoding must be \"utf8\" or \"base64\"")
                WritePage(id, rawPath, content, encoding, params.optBoolean("clearDir", false))
            }
            "deletePage" -> {
                val rawPath = params.text("path") ?: throw BadRequest(id, "params.path is required")
                if (LocalPages.safeRelativePath(rawPath, allowDirectory = true) == null) {
                    throw BadRequest(id, "Invalid local path \"$rawPath\"")
                }
                DeletePage(id, rawPath)
            }
            "saveWebApp" -> {
                val appId = params.text("id") ?: throw BadRequest(id, "params.id is required")
                if (!LocalPages.isValidId(appId)) throw BadRequest(id, "Invalid web app id \"$appId\"")
                val spec = webAppPageSpec(id, params, serverUrl) ?: throw BadRequest(id, "params.page is required (local:... or http(s)://...)")
                SaveWebApp(
                    id = id,
                    appId = appId,
                    title = params.text("title") ?: appId,
                    page = spec,
                    themeColor = params.text("themeColor"),
                    iconColor = params.text("iconColor"),
                    iconText = params.text("iconText"),
                    iconDataUrl = params.text("iconDataUrl"),
                    fullScreen = params.optBoolean("fullScreen", false),
                )
            }
            "openWebApp" -> {
                val appId = params.text("id")?.also {
                    if (!LocalPages.isValidId(it)) throw BadRequest(id, "Invalid web app id \"$it\"")
                }
                val parsed = if (params.has("page") && !params.isNull("page")) page(id, params, serverUrl) else null
                if (appId == null && parsed == null) {
                    throw BadRequest(id, "params.id or params.page is required")
                }
                OpenWebApp(
                    id = id,
                    appId = appId,
                    page = parsed,
                    title = params.text("title"),
                    themeColor = params.text("themeColor"),
                    fullScreen = params.optBoolean("fullScreen", false),
                )
            }
            "pinWebApp" -> {
                val appId = params.text("id") ?: throw BadRequest(id, "params.id is required")
                if (!LocalPages.isValidId(appId)) throw BadRequest(id, "Invalid web app id \"$appId\"")
                val p = if (params.has("page") && !params.isNull("page")) webAppPageSpec(id, params, serverUrl) else null
                val full = if (params.has("fullScreen") && !params.isNull("fullScreen")) params.optBoolean("fullScreen") else null
                PinWebApp(
                    id = id,
                    appId = appId,
                    title = params.text("title"),
                    page = p,
                    themeColor = params.text("themeColor"),
                    iconColor = params.text("iconColor"),
                    iconText = params.text("iconText"),
                    iconDataUrl = params.text("iconDataUrl"),
                    fullScreen = full,
                )
            }
            "preview" -> {
                val action = params.text("action") ?: "status"
                if (action !in PREVIEW_ACTIONS) {
                    throw BadRequest(id, "Unknown preview action \"$action\". Actions: ${PREVIEW_ACTIONS.joinToString()}")
                }
                val rawUrl = params.text("url")
                val resolvedUrl = when (action) {
                    "open" -> webAppPageSpec(id, JSONObject().put("page", rawUrl ?: ""), serverUrl)
                        ?: throw BadRequest(id, "params.url is required (http(s)://... or local:...)")
                    "navigate" -> {
                        val u = rawUrl ?: throw BadRequest(id, "params.url is required")
                        if (u.startsWith("/")) {
                            if (u.length > 1024 || u.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) {
                                throw BadRequest(id, "Invalid relative path \"$u\"")
                            }
                            u
                        } else {
                            webAppPageSpec(id, JSONObject().put("page", u), serverUrl)
                                ?: throw BadRequest(id, "Invalid preview URL \"$u\"")
                        }
                    }
                    else -> null
                }
                val awake = if (params.has("awake") && !params.isNull("awake")) params.optBoolean("awake") else null
                val fullScreen = if (params.has("fullScreen") && !params.isNull("fullScreen")) params.optBoolean("fullScreen") else null
                Preview(
                    id = id,
                    action = action,
                    url = resolvedUrl,
                    title = params.text("title"),
                    awake = awake,
                    fullScreen = fullScreen,
                    hard = params.optBoolean("hard", true),
                    themeColor = params.text("themeColor"),
                )
            }
            "screenAction" -> ScreenAction(id, action(id, params, "screenAction", SCREEN_ACTIONS), params)
            "headlessWindow" -> HeadlessWindow(id, action(id, params, "headlessWindow", HEADLESS_ACTIONS), params)
            "userActions" -> UserActions(id, params.optInt("limit", 20).coerceIn(1, 30))
            "files" -> Files(id, action(id, params, "files", FILES_ACTIONS), params)
            "notify" -> Notify(id, action(id, params, "notify", NOTIFY_ACTIONS), params)
            "installApk" -> InstallApk(id, params)
            "intent", "startIntent" -> StartIntent(id, params)
            "events" -> Events(id, params.optLong("since", 0L))
            "notifications" -> Notifications(id, params.optInt("limit", 25).coerceIn(1, 50))
            "deviceAction" -> {
                val action = params.optString("action")
                if (action == "send_sms") throw BadRequest(id, SMS_READ_ONLY)
                if (action !in DEVICE_ACTIONS) {
                    throw BadRequest(id, "Unknown deviceAction \"$action\". Actions: ${DEVICE_ACTIONS.joinToString()}")
                }
                DeviceAction(id, action, params)
            }
            else -> throw BadRequest(id, "Unknown method \"$method\"")
        }
    }

    fun queryPermission(uri: String, sdk: Int): String? {
        val u = runCatching { URI(uri) }.getOrNull() ?: return null
        if (u.scheme != "content") return null
        val path = u.path.orEmpty()
        return when (u.authority) {
            "com.android.contacts" -> "android.permission.READ_CONTACTS"
            "com.android.calendar" -> "android.permission.READ_CALENDAR"
            "sms", "mms", "mms-sms" -> "android.permission.READ_SMS"
            "call_log" -> "android.permission.READ_CALL_LOG"
            "media" -> when {
                sdk < 33 -> "android.permission.READ_EXTERNAL_STORAGE"
                "/images/" in path -> "android.permission.READ_MEDIA_IMAGES"
                "/video/" in path -> "android.permission.READ_MEDIA_VIDEO"
                "/audio/" in path -> "android.permission.READ_MEDIA_AUDIO"
                else -> null
            }
            else -> null
        }
    }

    fun what(permission: String): String = when (permission.substringAfterLast('.')) {
        "READ_CONTACTS" -> "contacts"
        "READ_CALENDAR" -> "calendar"
        "READ_SMS" -> "messages"
        "READ_CALL_LOG" -> "call log"
        else -> "photos and media"
    }

    private fun page(id: Any?, params: JSONObject, serverUrl: String?): EntryPages.Page? =
        try { EntryPages.parse(params.text("page"), serverUrl) } catch (e: EntryPages.BadPage) { throw BadRequest(id, e.message.orEmpty()) }

    private fun webAppPageSpec(id: Any?, params: JSONObject, serverUrl: String?): String? {
        val raw = params.text("page") ?: return null
        if (raw.startsWith("http://") || raw.startsWith("https://")) {
            val sameServer = serverUrl?.let { runCatching { EntryPages.parse(raw, it) }.getOrNull() }
            if (sameServer != null) return sameServer.spec
            if (raw.length > 2048 || originRule(raw) == null) {
                throw BadRequest(id, "Invalid URL \"$raw\"")
            }
            return raw
        }
        return page(id, params, serverUrl)?.spec
    }

    private fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
    private fun JSONObject.strings(key: String): List<String>? = optJSONArray(key)?.let { a -> (0 until a.length()).map { a.optString(it) } }

    fun location(latitude: Double, longitude: Double, accuracyMeters: Float, timeMs: Long, provider: String?): JSONObject = JSONObject()
        .put("latitude", latitude).put("longitude", longitude).put("accuracyMeters", accuracyMeters.toDouble())
        .put("time", timeMs).put("provider", provider ?: JSONObject.NULL)

    fun ok(id: Any?, result: JSONObject): String = JSONObject().put("id", id ?: JSONObject.NULL).put("ok", true).put("result", result).toString()

    fun error(id: Any?, message: String): String = JSONObject().put("id", id ?: JSONObject.NULL).put("ok", false).put("error", message).toString()

    fun status(
        version: String, roles: Map<String, RoleState>, permissions: Map<String, Boolean>, groups: List<Permissions.Group>, label: (Int) -> String,
        phone: JSONObject, special: Map<String, Boolean> = emptyMap(), pages: Map<String, EntryPages.Page?> = emptyMap(),
        fullScreen: Boolean = false, appName: String = "T3Code+",
    ): JSONObject = JSONObject()
        .put("app", appName)
        .put("version", version)
        .put("roles", JSONObject().also { o -> roles.forEach { (name, s) -> o.put(name, JSONObject().put("available", s.available).put("held", s.held)) } })
        .put("permissions", JSONObject().also { o -> permissions.toSortedMap().forEach { (p, granted) -> o.put(p, granted) } })
        .put("groups", JSONArray(groups.map { g ->
            JSONObject().put("title", label(g.title)).put("why", label(g.why)).put("permissions", JSONArray(g.perms)).put("after", g.after ?: JSONObject.NULL)
        }))
        .put("phone", phone)
        .put("special", JSONObject().also { o -> special.forEach { (name, granted) -> o.put(name, granted) } })
        .put("pages", JSONObject().also { o -> pages.forEach { (entry, page) -> o.put(entry, page?.spec ?: JSONObject.NULL) } })
        .put("fullScreen", fullScreen)
        .put("bridge", JSONObject().put("version", BRIDGE_VERSION).put("methods", JSONArray(METHODS)))

    fun originRule(url: String): String? = runCatching {
        val u = URI(url)
        val scheme = u.scheme?.lowercase()
        val host = u.host?.lowercase()
        when {
            scheme != "http" && scheme != "https" || host.isNullOrEmpty() -> null
            u.port == -1 || u.port == (if (scheme == "https") 443 else 80) -> "$scheme://$host"
            else -> "$scheme://$host:${u.port}"
        }
    }.getOrNull()

    fun sameOrigin(a: String, b: String): Boolean {
        val left = originRule(a) ?: return false
        return left == originRule(b)
    }
}
