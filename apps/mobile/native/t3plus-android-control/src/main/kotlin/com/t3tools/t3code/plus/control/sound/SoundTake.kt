package com.t3tools.t3code.plus.control.sound

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * One recording in the app's own storage, 16-bit mono at 16 kHz. The microphone writes it and the
 * page reads it at its own pace, so a page that reloads or goes away costs no sound.
 */
internal class SoundTake private constructor(private val folder: File, val id: String) {
    /** Sound that is missing: [silent] when another app held the microphone and zeros arrived. */
    class Gap(val at: Long, val seconds: Int, val silent: Boolean)

    class Part(val sound: ByteBuffer, val samples: Int, val end: String?, val silenced: Boolean, val gaps: List<Gap>)

    private val sound = File(folder, "$id$SOUND")
    private val notes = File(folder, "$id$NOTES")
    private val changed = Object()
    private var output: FileOutputStream? = null
    private var silentFrom = -1L
    private val gaps = mutableListOf<Gap>()

    @Volatile var samples = sound.length() / 2
        private set

    /** Why the microphone closed: "stopped", "asked", "full" or "lost". Null while it is open. */
    @Volatile var end: String? = "lost"
        private set
    val running get() = end == null

    init {
        if (notes.isFile) {
            var open = -1L
            for (line in notes.readLines()) {
                val (start, length, silent) = line.split(' ').takeIf { it.size == 3 } ?: continue
                val at = start.toLongOrNull() ?: continue
                if (length == OPEN) open = at
                else {
                    if (silent == "1") open = -1
                    val seconds = length.toIntOrNull() ?: continue
                    if (seconds > 0) gaps += Gap(at, seconds, silent == "1")
                }
            }
            // The app was closed while another app held the microphone.
            if (open in 0..<samples) gaps += Gap(open, seconds(samples - open), true)
        }
    }

    private fun begin() {
        folder.mkdirs()
        output = FileOutputStream(sound)
        end = null
    }

    /** Throws when the phone has no room left. */
    fun write(heard: ShortArray, count: Int) {
        val bytes = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
        bytes.asShortBuffer().put(heard, 0, count)
        output!!.write(bytes.array())
        synchronized(changed) {
            samples += count
            changed.notifyAll()
        }
    }

    fun gap(at: Long, seconds: Int, silent: Boolean) = synchronized(changed) {
        if (seconds > 0) gaps += Gap(at, seconds, silent)
        note(at, "$seconds", silent)
    }

    private fun note(at: Long, seconds: String, silent: Boolean) {
        runCatching { notes.appendText("$at $seconds ${if (silent) 1 else 0}\n") }
    }

    /** Another app took the microphone, or gave it back. Meanwhile Android delivers zeros. */
    fun silence(on: Boolean) = synchronized(changed) {
        if (on && silentFrom < 0) {
            silentFrom = samples
            note(samples, OPEN, true)
        } else if (!on && silentFrom >= 0) {
            gap(silentFrom, seconds(samples - silentFrom), true)
            silentFrom = -1
        }
    }

    fun finish(why: String) = synchronized(changed) {
        if (end != null) return
        silence(false)
        runCatching { output?.close() }
        output = null
        end = why
        changed.notifyAll()
    }

    /** Waits a moment for a tenth of a second of sound, so that asking again and again costs little. */
    fun read(from: Long, most: Int): Part {
        val until = System.nanoTime() + WAIT_NS
        val count: Int
        val why: String?
        val silenced: Boolean
        val missing: List<Gap>
        synchronized(changed) {
            while (end == null && samples - from < RATE / 10) {
                val left = (until - System.nanoTime()) / 1_000_000
                if (left <= 0) break
                changed.wait(left)
            }
            count = (samples - from).coerceIn(0, most.toLong()).toInt()
            why = end.takeIf { from + count >= samples }
            silenced = silentFrom >= 0
            missing = gaps.toList()
        }
        val stored = ByteArray(count * 2)
        if (count > 0) {
            RandomAccessFile(sound, "r").use {
                it.seek(from * 2)
                it.readFully(stored)
            }
        }
        val shorts = ByteBuffer.wrap(stored).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        val floats = ByteBuffer.allocate(count * Float.SIZE_BYTES).order(ByteOrder.LITTLE_ENDIAN)
        repeat(count) { floats.putFloat(shorts.get() / 32767f) }
        floats.flip()
        return Part(floats, count, why, silenced, missing)
    }

    private fun delete() {
        sound.delete()
        notes.delete()
    }

    companion object {
        const val RATE = 16_000
        private const val WAIT_NS = 1_000_000_000L
        private const val SOUND = ".pcm"
        private const val NOTES = ".gaps"

        /** Stands for the length of a silence that has not ended yet. */
        private const val OPEN = "open"
        private val ID = Regex("[A-Za-z0-9]{1,40}")
        private val open = mutableMapOf<String, SoundTake>()

        private fun seconds(samples: Long) = ((samples + RATE / 2) / RATE).toInt()

        private fun folder(context: Context) = File(context.filesDir, "sound-takes")

        fun create(context: Context, id: String): SoundTake = synchronized(open) {
            require(ID.matches(id)) { "Not a recording name" }
            check(open[id]?.running != true) { "This recording is already running" }
            val folder = folder(context)
            File(folder, "$id$NOTES").delete()
            File(folder, "$id$SOUND").delete()
            SoundTake(folder, id).also {
                it.begin()
                open[id] = it
            }
        }

        fun find(context: Context, id: String): SoundTake? = synchronized(open) {
            if (!ID.matches(id)) return null
            open[id] ?: folder(context).takeIf { File(it, "$id$SOUND").isFile }?.let { folder ->
                SoundTake(folder, id).also { open[id] = it }
            }
        }

        fun all(context: Context): List<SoundTake> = folder(context).list().orEmpty()
            .filter { it.endsWith(SOUND) }
            .mapNotNull { find(context, it.removeSuffix(SOUND)) }

        /** Called when the page has a copy of its own. A running recording is never deleted. */
        fun drop(context: Context, id: String) = synchronized(open) {
            val take = find(context, id) ?: return
            if (take.running) return
            open.remove(id)
            take.delete()
        }
    }
}
