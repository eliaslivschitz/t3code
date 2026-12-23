package com.t3tools.t3code.plus.control.sound

import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * One binary message between the sound studio page and the phone: the length of a JSON header, the
 * header, then the numbers it lists under "tensors", each starting on an 8-byte boundary.
 */
internal object SoundFrames {
    class Block(val name: String, val type: String, val dims: LongArray, val data: ByteBuffer)

    fun write(head: JSONObject, blocks: List<Block> = emptyList()): ByteArray {
        var at = 0
        val listed = JSONArray()
        for (block in blocks) {
            val size = block.data.remaining()
            listed.put(
                JSONObject()
                    .put("name", block.name)
                    .put("type", block.type)
                    .put("dims", JSONArray(block.dims.toList()))
                    .put("at", at)
                    .put("size", size),
            )
            at += aligned(size)
        }
        head.put("tensors", listed)
        val text = head.toString().toByteArray()
        val start = aligned(4 + text.size)
        val out = ByteBuffer.allocate(start + at).order(ByteOrder.LITTLE_ENDIAN)
        out.putInt(text.size).put(text)
        blocks.forEachIndexed { i, block ->
            out.position(start + listed.getJSONObject(i).getInt("at"))
            out.put(block.data.duplicate())
        }
        return out.array()
    }

    fun read(bytes: ByteArray): Pair<JSONObject, List<Block>> {
        val all = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val length = all.getInt()
        require(length in 2..bytes.size - 4) { "Broken message" }
        val head = JSONObject(String(bytes, 4, length))
        val start = aligned(4 + length)
        val listed = head.optJSONArray("tensors") ?: return head to emptyList()
        return head to (0 until listed.length()).map { i ->
            val item = listed.getJSONObject(i)
            val dims = item.getJSONArray("dims")
            val data = all.duplicate().order(ByteOrder.LITTLE_ENDIAN)
            data.position(start + item.getInt("at"))
            data.limit(data.position() + item.getInt("size"))
            Block(
                item.getString("name"),
                item.getString("type"),
                LongArray(dims.length()) { dims.getLong(it) },
                data.slice().order(ByteOrder.LITTLE_ENDIAN),
            )
        }
    }

    private fun aligned(size: Int) = (size + 7) and -8
}
