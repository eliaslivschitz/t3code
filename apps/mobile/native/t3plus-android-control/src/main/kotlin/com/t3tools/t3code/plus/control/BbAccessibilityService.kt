package com.t3tools.t3code.plus.control

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.util.ArrayDeque

class BbAccessibilityService : AccessibilityService() {
    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        FloatingDictationOverlay.onServiceConnected(this)
    }

    override fun onDestroy() {
        FloatingDictationOverlay.onServiceDisconnected(this)
        if (instance === this) {
            instance = null
            ControlConsent.serviceGone()
        }
        super.onDestroy()
    }

    override fun onInterrupt() = Unit

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        FloatingDictationOverlay.onConfigurationChanged(this)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        FloatingDictationOverlay.onAccessibilityEvent(this, event)
        if (event.isPassword) return
        val pkg = event.packageName?.toString()?.take(160) ?: return
        if (pkg == packageName) return
        val now = System.currentTimeMillis()
        when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                val label = extractEventText(event)
                if (label.isNotEmpty()) {
                    recordAction(now, "click", pkg, label)
                }
            }
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> {
                val label = extractEventText(event).ifEmpty { event.className?.toString()?.substringAfterLast('.') ?: "" }
                if (label.isNotEmpty()) {
                    recordAction(now, "window", pkg, label)
                }
            }
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> {
                if (now - lastScrollMs >= 900L) {
                    lastScrollMs = now
                    recordAction(now, "scroll", pkg, "scrolled")
                }
            }
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> {
                val src = event.source
                val isPwd = src?.isPassword == true
                if (!isPwd && now - lastInputMs >= 1200L) {
                    lastInputMs = now
                    val text = extractEventText(event).take(80)
                    if (text.isNotEmpty()) {
                        recordAction(now, "input", pkg, text)
                    }
                }
            }
        }
    }

    private fun extractEventText(event: AccessibilityEvent): String {
        val desc = event.contentDescription?.toString()?.trim().orEmpty()
        if (desc.isNotEmpty()) return desc.take(120)
        val joined = event.text.mapNotNull { it?.toString()?.trim()?.takeIf(String::isNotEmpty) }.joinToString(" ")
        return joined.take(120)
    }

    fun performScreenAction(action: String, params: JSONObject): JSONObject {
        val metrics = resources.displayMetrics
        val sw = metrics.widthPixels.coerceAtLeast(1)
        val sh = metrics.heightPixels.coerceAtLeast(1)

        return when (action) {
            "back" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_BACK))
            "home" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_HOME))
            "recents" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_RECENTS))
            "notifications" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS))
            "quick_settings" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS))
            "ui_tree" -> JSONObject().put("nodes", collectUiTree(rootInActiveWindow, sw, sh))
            "tap" -> {
                val x = resolveCoord(params, "xPct", "x", sw)
                val y = resolveCoord(params, "yPct", "y", sh)
                val ok = dispatchTap(x, y)
                JSONObject().put("performed", ok).put("x", x.toInt()).put("y", y.toInt())
            }
            "swipe" -> {
                val x1 = resolveCoord(params, "x1Pct", "x1", sw)
                val y1 = resolveCoord(params, "y1Pct", "y1", sh)
                val x2 = resolveCoord(params, "x2Pct", "x2", sw)
                val y2 = resolveCoord(params, "y2Pct", "y2", sh)
                val dur = params.optLong("durationMs", 280L).coerceIn(60L, 2000L)
                val ok = dispatchSwipe(x1, y1, x2, y2, dur)
                JSONObject().put("performed", ok)
            }
            "click_text" -> {
                val query = params.optString("text").trim()
                if (query.isEmpty()) throw IllegalArgumentException("click_text requires \"text\"")
                val root = rootInActiveWindow ?: return JSONObject().put("performed", false).put("reason", "no_active_window")
                val target = findNodeByText(root, query)
                if (target == null) {
                    JSONObject().put("performed", false).put("reason", "not_found")
                } else {
                    var clickable: AccessibilityNodeInfo? = target
                    while (clickable != null && !clickable.isClickable) clickable = clickable.parent
                    val clicked = clickable?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
                    if (clicked) {
                        JSONObject().put("performed", true).put("method", "node_click")
                    } else {
                        val rect = Rect()
                        target.getBoundsInScreen(rect)
                        val tapped = !rect.isEmpty && dispatchTap(rect.exactCenterX(), rect.exactCenterY())
                        JSONObject().put("performed", tapped).put("method", "gesture_tap")
                    }
                }
            }
            "type_text" -> {
                val text = params.optString("text")
                val root = rootInActiveWindow ?: return JSONObject().put("performed", false).put("reason", "no_active_window")
                val target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: findFirstEditable(root)
                if (target == null || target.isPassword) {
                    JSONObject().put("performed", false).put("reason", "no_editable_field")
                } else {
                    val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
                    val ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    JSONObject().put("performed", ok)
                }
            }
            else -> throw IllegalArgumentException("Unknown screenAction \"$action\"")
        }
    }

    private fun resolveCoord(params: JSONObject, pctKey: String, pxKey: String, maxPx: Int): Float {
        if (params.has(pctKey) && !params.isNull(pctKey)) {
            val pct = params.optDouble(pctKey, 50.0).coerceIn(0.0, 100.0)
            return ((pct / 100.0) * maxPx).toFloat()
        }
        return params.optDouble(pxKey, maxPx * 0.5).coerceIn(0.0, maxPx.toDouble()).toFloat()
    }

    private fun dispatchTap(x: Float, y: Float): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, 60L)
        return dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    private fun dispatchSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long): Boolean {
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
        return dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    private fun findNodeByText(root: AccessibilityNodeInfo, query: String): AccessibilityNodeInfo? {
        val lower = query.lowercase()
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack.add(root)
        var visited = 0
        while (stack.isNotEmpty() && visited < 250) {
            val node = stack.removeFirst()
            visited++
            if (node.isPassword) continue
            val t = node.text?.toString()?.lowercase().orEmpty()
            val d = node.contentDescription?.toString()?.lowercase().orEmpty()
            if ((t.isNotEmpty() && t.contains(lower)) || (d.isNotEmpty() && d.contains(lower))) {
                return node
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let(stack::addLast)
            }
        }
        return null
    }

    private fun findFirstEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack.add(root)
        var visited = 0
        while (stack.isNotEmpty() && visited < 200) {
            val node = stack.removeFirst()
            visited++
            if (node.isEditable && !node.isPassword) return node
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let(stack::addLast)
            }
        }
        return null
    }

    private fun collectUiTree(root: AccessibilityNodeInfo?, sw: Int, sh: Int): JSONArray {
        val out = JSONArray()
        if (root == null) return out
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack.add(root)
        var visited = 0
        val rect = Rect()
        while (stack.isNotEmpty() && visited < 260 && out.length() < 70) {
            val node = stack.removeFirst()
            visited++
            if (node.isPassword) continue
            val label = node.text?.toString()?.trim()?.takeIf(String::isNotEmpty)
                ?: node.contentDescription?.toString()?.trim()?.takeIf(String::isNotEmpty)
            if (label != null || node.isClickable || node.isEditable) {
                node.getBoundsInScreen(rect)
                if (!rect.isEmpty && rect.right > 0 && rect.bottom > 0 && rect.left < sw && rect.top < sh) {
                    out.put(
                        JSONObject()
                            .put("text", label?.take(100) ?: "")
                            .put("clickable", node.isClickable)
                            .put("editable", node.isEditable)
                            .put("xPct", ((rect.exactCenterX() / sw) * 100f).toInt().coerceIn(0, 100))
                            .put("yPct", ((rect.exactCenterY() / sh) * 100f).toInt().coerceIn(0, 100))
                            .put("wPct", ((rect.width().toFloat() / sw) * 100f).toInt().coerceIn(1, 100))
                            .put("hPct", ((rect.height().toFloat() / sh) * 100f).toInt().coerceIn(1, 100)),
                    )
                }
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let(stack::addLast)
            }
        }
        return out
    }

    companion object {
        private const val MAX_ACTIONS = 30
        private val lock = Any()
        private val actions = ArrayDeque<JSONObject>()
        private var lastScrollMs = 0L
        private var lastInputMs = 0L

        @Volatile
        var instance: BbAccessibilityService? = null
            private set

        fun isEnabled(context: Context): Boolean {
            if (instance != null) return true
            val enabled = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            ) ?: return false
            val target = ComponentName(context, BbAccessibilityService::class.java).flattenToString()
            val shortTarget = ComponentName(context, BbAccessibilityService::class.java).flattenToShortString()
            return enabled.split(':').any { it.equals(target, ignoreCase = true) || it.equals(shortTarget, ignoreCase = true) }
        }

        private fun recordAction(atMs: Long, type: String, pkg: String, label: String) {
            synchronized(lock) {
                actions.addLast(
                    JSONObject()
                        .put("atMs", atMs)
                        .put("type", type)
                        .put("pkg", pkg)
                        .put("label", label),
                )
                while (actions.size > MAX_ACTIONS) actions.removeFirst()
            }
        }

        fun recentActions(limit: Int = 20): JSONArray {
            val out = JSONArray()
            synchronized(lock) {
                val list = actions.toList()
                val start = (list.size - limit.coerceIn(1, MAX_ACTIONS)).coerceAtLeast(0)
                for (i in start until list.size) out.put(list[i])
            }
            return out
        }
    }
}
