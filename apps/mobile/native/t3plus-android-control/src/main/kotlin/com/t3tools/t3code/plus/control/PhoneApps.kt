package com.t3tools.t3code.plus.control

import android.app.AppOpsManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

object PhoneApps {
    private fun launcherIntent() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    @Suppress("DEPRECATION")
    fun isGameApp(category: Int, flags: Int): Boolean =
        category == ApplicationInfo.CATEGORY_GAME || (flags and ApplicationInfo.FLAG_IS_GAME) != 0

    fun categoryName(category: Int, flags: Int): String = when {
        isGameApp(category, flags) -> "game"
        category == ApplicationInfo.CATEGORY_AUDIO -> "audio"
        category == ApplicationInfo.CATEGORY_VIDEO -> "video"
        category == ApplicationInfo.CATEGORY_IMAGE -> "image"
        category == ApplicationInfo.CATEGORY_SOCIAL -> "social"
        category == ApplicationInfo.CATEGORY_NEWS -> "news"
        category == ApplicationInfo.CATEGORY_MAPS -> "maps"
        category == ApplicationInfo.CATEGORY_PRODUCTIVITY -> "productivity"
        category == ApplicationInfo.CATEGORY_ACCESSIBILITY -> "accessibility"
        else -> "other"
    }

    fun usageByPackage(context: Context): Pair<Boolean, Map<String, Pair<Long, Long>>> {
        val appOps = context.getSystemService(AppOpsManager::class.java) ?: return false to emptyMap()
        val allowed = appOps.unsafeCheckOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS,
            context.applicationInfo.uid,
            context.packageName,
        ) == AppOpsManager.MODE_ALLOWED
        if (!allowed) return false to emptyMap()
        val usm = context.getSystemService(UsageStatsManager::class.java) ?: return true to emptyMap()
        val now = System.currentTimeMillis()
        val windowMs = 30L * 24 * 60 * 60 * 1000
        val stats = runCatching { usm.queryAndAggregateUsageStats(now - windowMs, now) }.getOrNull()
            ?: return true to emptyMap()
        return true to stats.mapValues { (_, u) -> u.totalTimeInForeground to u.lastTimeUsed }
    }

    fun list(context: Context, icons: Boolean, iconSize: Int): JSONObject {
        val pm = context.packageManager
        val (hasUsage, usageMap) = usageByPackage(context)
        val apps = pm.queryIntentActivities(launcherIntent(), 0).map { ri ->
            val ai = ri.activityInfo.applicationInfo
            val pkg = ri.activityInfo.packageName
            val (usageMs, lastUsed) = usageMap[pkg] ?: (0L to 0L)
            JSONObject()
                .put("label", ri.loadLabel(pm).toString())
                .put("package", pkg)
                .put("activity", ri.activityInfo.name)
                .put("isGame", isGameApp(ai.category, ai.flags))
                .put("category", categoryName(ai.category, ai.flags))
                .put("usageMs", usageMs)
                .put("lastTimeUsed", lastUsed)
                .also { if (icons) runCatching { it.put("icon", dataUrl(ri.loadIcon(pm), iconSize)) } }
        }.sortedBy { it.getString("label").lowercase() }
        return JSONObject().put("apps", JSONArray(apps)).put("hasUsageStats", hasUsage)
    }

    fun launchIntent(context: Context, pkg: String, activity: String?): Intent? {
        val pm = context.packageManager
        val intent = if (activity == null) pm.getLaunchIntentForPackage(pkg)
            else pm.queryIntentActivities(launcherIntent().setPackage(pkg), 0)
                .firstOrNull { it.activityInfo.name == activity }
                ?.let { launcherIntent().setClassName(pkg, activity) }
        return intent?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    }

    private fun dataUrl(icon: Drawable, size: Int): String {
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        icon.setBounds(0, 0, size, size)
        icon.draw(Canvas(bitmap))
        val png = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        bitmap.recycle()
        return "data:image/png;base64," + Base64.encodeToString(png, Base64.NO_WRAP)
    }
}
