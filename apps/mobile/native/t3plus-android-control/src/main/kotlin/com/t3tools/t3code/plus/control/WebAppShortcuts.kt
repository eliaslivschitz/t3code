package com.t3tools.t3code.plus.control

import android.content.Context
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon

object WebAppShortcuts {
    private const val PREFIX = "webapp:"
    private const val TAG = "WebAppShortcuts"

    fun shortcutId(appId: String): String = "$PREFIX$appId"

    fun pinnedIds(context: Context): Set<String> {
        val sm = context.getSystemService(ShortcutManager::class.java) ?: return emptySet()
        return runCatching { sm.pinnedShortcuts }
            .onFailure { BbLog.w(TAG, "Could not read pinned shortcuts", it) }
            .getOrDefault(emptyList())
            .mapNotNull { info -> info.id.takeIf { it.startsWith(PREFIX) }?.removePrefix(PREFIX) }
            .toSet()
    }

    fun buildShortcut(context: Context, app: LocalPages.WebApp): ShortcutInfo {
        val icon = Icon.createWithAdaptiveBitmap(LocalPages.resolveIconBitmap(context, app))
        return ShortcutInfo.Builder(context, shortcutId(app.id))
            .setShortLabel(app.title.take(25))
            .setLongLabel(app.title.take(60))
            .setIcon(icon)
            .setIntent(WebAppActivity.appIntent(context, app.id))
            .build()
    }

    fun refreshDynamicShortcuts(context: Context) {
        val sm = context.getSystemService(ShortcutManager::class.java) ?: return
        runCatching {
            val limit = minOf(4, sm.maxShortcutCountPerActivity.coerceAtLeast(1))
            sm.dynamicShortcuts = LocalPages.listApps(context)
                .filter { (_, source) -> source != "sdcard" }
                .take(limit)
                .map { (app, _) -> buildShortcut(context, app) }
        }.onFailure { BbLog.w(TAG, "Could not refresh launcher shortcuts", it) }
    }

    fun requestPin(context: Context, app: LocalPages.WebApp): Pair<Boolean, Boolean> {
        val sm = context.getSystemService(ShortcutManager::class.java) ?: return false to false
        val info = buildShortcut(context, app)
        runCatching { sm.updateShortcuts(listOf(info)) }.onFailure { BbLog.w(TAG, "Could not update the ${app.id} shortcut", it) }
        refreshDynamicShortcuts(context)
        if (!sm.isRequestPinShortcutSupported) return false to false
        val requested = runCatching { sm.requestPinShortcut(info, null) }
            .onFailure { BbLog.w(TAG, "The launcher refused to pin ${app.id}", it) }
            .getOrDefault(false)
        return true to requested
    }
}
