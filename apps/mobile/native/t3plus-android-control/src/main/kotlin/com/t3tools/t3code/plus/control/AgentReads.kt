package com.t3tools.t3code.plus.control

import android.Manifest
import android.app.role.RoleManager
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * Whether agents may read the phone's messages and its call log. Android's permission alone does not
 * say so: Android grants both by itself to the default assistant, even after the user refused them.
 */
object AgentReads {
    enum class Kind(val permission: String, internal val key: String, internal val refusal: String) {
        MESSAGES(Manifest.permission.READ_SMS, "messages",
            "Reading messages is turned off for agents in T3Code+. The person can turn on \"Let agents read messages\" in $PLACE"),
        CALLS(Manifest.permission.READ_CALL_LOG, "calls",
            "Reading the call log is turned off for agents in T3Code+. The person can turn on \"Let agents read the call log\" in $PLACE"),
    }

    private const val PLACE = "T3Code+ Settings → Android integration → Permissions & privacy."
    private const val FILE = "t3plus_agent_reads.json"

    fun allowed(context: Context, kind: Kind): Boolean = settled(context).optBoolean(kind.key, false)

    @Synchronized
    fun set(context: Context, kind: Kind, on: Boolean) = write(context, settled(context).put(kind.key, on))

    /** What to tell an agent whose read is turned off, or null when the switch does not stop it. */
    fun refusal(context: Context, permission: String): String? =
        Kind.entries.firstOrNull { it.permission == permission && !allowed(context, it) }?.refusal

    /**
     * The first start with this setting keeps what the user had allowed. It has to run before the user
     * can choose T3 as the assistant, because afterwards nothing shows who granted the permission.
     */
    fun settle(context: Context) {
        settled(context)
    }

    /** A new phone settles anew: this folder is in no backup and no transfer to another phone. */
    private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

    @Synchronized
    private fun settled(context: Context): JSONObject {
        val saved = file(context)
        if (saved.exists()) {
            return runCatching { JSONObject(saved.readText()) }
                .onFailure { Log.w("AgentReads", "Could not read the setting", it) }
                .getOrDefault(JSONObject())
        }
        val keep = runCatching {
            !requireNotNull(context.getSystemService(RoleManager::class.java)).isRoleHeld(RoleManager.ROLE_ASSISTANT)
        }.onFailure { Log.w("AgentReads", "Could not read the assistant role", it) }.getOrDefault(false)
        val start = JSONObject()
        Kind.entries.forEach {
            start.put(it.key, keep && context.checkSelfPermission(it.permission) == PackageManager.PERMISSION_GRANTED)
        }
        runCatching { write(context, start) }.onFailure { Log.w("AgentReads", "Could not save the setting", it) }
        return start
    }

    /** A write that is cut short reads as off. */
    private fun write(context: Context, reads: JSONObject) = file(context).writeText(reads.toString())
}
