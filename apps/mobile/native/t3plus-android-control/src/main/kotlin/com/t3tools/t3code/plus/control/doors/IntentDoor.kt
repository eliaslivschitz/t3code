package com.t3tools.t3code.plus.control.doors

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject

class IntentDoor(private val context: Context) {
    fun handle(p: JSONObject): JSONObject {
        val target = p.optString("target", "activity")
        if (target !in TARGETS) throw FilesDoor.Failure("target is activity or broadcast")
        val intent = build(p)
        refuseSelf(intent, context.packageName)
        if (target == "broadcast") {
            try {
                context.sendBroadcast(intent)
            } catch (e: RuntimeException) {
                throw FilesDoor.Failure("Android refused that broadcast: ${e.message}")
            }
        } else {
            try {
                context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (e: android.content.ActivityNotFoundException) {
                throw FilesDoor.Failure("No app on this phone handles that intent")
            } catch (e: SecurityException) {
                throw FilesDoor.Failure("Android refused that intent: ${e.message}")
            } catch (e: RuntimeException) {
                throw FilesDoor.Failure("Android could not start that intent: ${e.message}")
            }
        }
        return JSONObject().put("started", true)
    }

    private fun build(p: JSONObject): Intent {
        val intent = Intent()
        p.optString("action").ifEmpty { null }?.let(intent::setAction)
        val data = p.optString("data").ifEmpty { null }?.let(Uri::parse)
        val type = p.optString("type").ifEmpty { null }
        when {
            data != null && type != null -> intent.setDataAndType(data, type)
            data != null -> intent.data = data
            type != null -> intent.type = type
        }
        val pkg = p.optString("package").ifEmpty { null }
        val cls = p.optString("className").ifEmpty { null }
        when {
            pkg != null && cls != null -> intent.component = ComponentName(pkg, cls)
            pkg != null -> intent.setPackage(pkg)
            cls != null -> throw FilesDoor.Failure("className needs package")
        }
        p.optJSONArray("categories")?.let { cats ->
            for (i in 0 until cats.length()) {
                val category = cats.opt(i) as? String ?: throw FilesDoor.Failure("categories must be strings")
                if (category.isNotEmpty()) intent.addCategory(category)
            }
        }
        p.optJSONObject("extras")?.let { extras ->
            if (extras.toString().length > MAX_EXTRAS_CHARS) throw FilesDoor.Failure("extras are larger than $MAX_EXTRAS_CHARS characters")
            extras.keys().forEach { key ->
                when (val v = extras.get(key)) {
                    is Boolean -> intent.putExtra(key, v)
                    is Int -> intent.putExtra(key, v)
                    is Long -> intent.putExtra(key, v)
                    is Double -> intent.putExtra(key, v)
                    is Number -> intent.putExtra(key, v.toDouble())
                    is String -> intent.putExtra(key, v)
                    is JSONArray -> intent.putExtra(
                        key,
                        Array(v.length()) { i -> v.opt(i) as? String ?: throw FilesDoor.Failure("Extra \"$key\" must hold only strings") },
                    )
                    else -> throw FilesDoor.Failure("Extra \"$key\" must be a string, number, boolean or string array")
                }
            }
        }
        if (p.has("flags")) {
            val flags = p.optInt("flags", 0)
            val refused = flags and ALLOWED_FLAGS.inv()
            if (refused != 0) throw FilesDoor.Failure("intent flags 0x${Integer.toHexString(refused)} are not allowed")
            intent.addFlags(flags)
        }
        return intent
    }

    companion object {
        private val TARGETS = setOf("activity", "broadcast")
        private const val MAX_EXTRAS_CHARS = 64 * 1024

        fun refuseSelf(intent: Intent, ownPackage: String) {
            val pkg = intent.component?.packageName ?: intent.`package`
            if (pkg == ownPackage) throw FilesDoor.Failure("intent may not target T3Code+ itself: use the bridge methods instead")
        }
        private const val ALLOWED_FLAGS = Intent.FLAG_ACTIVITY_NEW_TASK or
            Intent.FLAG_ACTIVITY_NEW_DOCUMENT or
            Intent.FLAG_ACTIVITY_CLEAR_TOP or
            Intent.FLAG_ACTIVITY_SINGLE_TOP or
            Intent.FLAG_ACTIVITY_CLEAR_TASK or
            Intent.FLAG_ACTIVITY_NO_HISTORY or
            Intent.FLAG_ACTIVITY_MULTIPLE_TASK or
            Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT or
            Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
            Intent.FLAG_ACTIVITY_NO_ANIMATION or
            Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
    }
}
