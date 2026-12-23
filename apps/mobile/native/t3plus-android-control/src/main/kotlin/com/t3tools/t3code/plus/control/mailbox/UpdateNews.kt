package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.util.zip.ZipFile

/**
 * The commits a signed update brings, listed by the packer in `extra.t3Changes`. One release reaches both
 * apps, so what the first of them told is not told again. A commit without a subject brings this app nothing.
 */
internal object UpdateNews {
    private const val PREFERENCES = "t3plus-update-news"

    /** Posts what was not told yet, or null when the update does not say what it brings. */
    fun tell(context: Context, target: String, archive: File, post: (List<String>?) -> Boolean): Boolean {
        val changes = runCatching {
            val manifest = ZipFile(archive).use { zip ->
                zip.getInputStream(zip.getEntry("manifest.json")).use { it.reader().readText() }
            }
            val list = JSONObject(manifest).getJSONObject("extra").getJSONArray("t3Changes")
            (0 until list.length()).map(list::getJSONObject).filter { it.has("s") }
                .map { it.getString("c") to it.getString("s") }
        }.getOrNull() ?: return post(null)
        val seen = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        val told = listOf("plus", "lite").flatMap { seen.getStringSet(it, null).orEmpty() }.toSet()
        val news = changes.filter { it.first !in told }.map { it.second }
        val posted = news.isNotEmpty() && post(news)
        // Last, because a process that dies before the notice gets the same update again.
        seen.edit().putStringSet(target, changes.map { it.first }.toSet()).apply()
        return posted
    }
}
