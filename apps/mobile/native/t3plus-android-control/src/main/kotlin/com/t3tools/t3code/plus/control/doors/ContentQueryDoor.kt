package com.t3tools.t3code.plus.control.doors

import android.content.Context
import android.database.Cursor
import android.net.Uri
import com.t3tools.t3code.plus.control.AgentReads
import com.t3tools.t3code.plus.control.AndroidBridge
import com.t3tools.t3code.plus.control.PhoneApps
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

class ContentQueryDoor(private val context: Context) {
    suspend fun query(q: AndroidBridge.Query): Result<JSONObject> = withContext(Dispatchers.IO) {
        runCatching {
            AgentReads.refusal(context, q.permission)?.let { error(it) }
            context.contentResolver.query(
                Uri.parse(q.uri),
                q.columns?.toTypedArray(),
                q.where,
                q.args.toTypedArray(),
                q.sort,
            )?.use { c ->
                val rows = JSONArray()
                while (rows.length() < q.limit && c.moveToNext()) {
                    rows.put(
                        JSONObject().also { row ->
                            for (i in 0 until c.columnCount) {
                                row.put(
                                    c.getColumnName(i),
                                    when (c.getType(i)) {
                                        Cursor.FIELD_TYPE_INTEGER -> c.getLong(i)
                                        Cursor.FIELD_TYPE_FLOAT -> c.getDouble(i)
                                        Cursor.FIELD_TYPE_STRING -> c.getString(i)
                                        else -> JSONObject.NULL
                                    },
                                )
                            }
                        },
                    )
                }
                JSONObject()
                    .put("rows", rows)
                    .put("count", c.count)
                    .put("truncated", c.count > rows.length())
            } ?: error("Android has no list at ${q.uri}")
        }
    }

    suspend fun listApps(r: AndroidBridge.Apps): Result<JSONObject> = withContext(Dispatchers.Default) {
        runCatching { PhoneApps.list(context, r.icons, r.iconSize) }
    }
}
