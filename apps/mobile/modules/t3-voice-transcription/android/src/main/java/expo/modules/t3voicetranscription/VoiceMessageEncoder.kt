package expo.modules.t3voicetranscription

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer

internal interface AacOutput : AutoCloseable {
  fun start(format: MediaFormat)
  fun write(frame: ByteBuffer, info: MediaCodec.BufferInfo)
  fun finish()
}

private class M4aOutput(file: File) : AacOutput {
  private val muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
  private var track = -1

  override fun start(format: MediaFormat) {
    track = muxer.addTrack(format)
    muxer.start()
  }

  override fun write(frame: ByteBuffer, info: MediaCodec.BufferInfo) =
    muxer.writeSampleData(track, frame, info)

  override fun finish() {
    check(track >= 0)
    muxer.stop()
  }

  override fun close() = muxer.release()
}

/**
 * An M4A file is unreadable until it is closed. Here every frame stands on its own, so a recording
 * survives an app that Android stopped in the middle of it.
 */
internal class AdtsOutput(file: File) : AacOutput {
  private val stream = FileOutputStream(file)

  override fun start(format: MediaFormat) = Unit

  override fun write(frame: ByteBuffer, info: MediaCodec.BufferInfo) {
    val bytes = ByteArray(HEADER_BYTES + info.size)
    header(bytes.size).copyInto(bytes)
    frame.position(info.offset)
    frame.get(bytes, HEADER_BYTES, info.size)
    stream.write(bytes)
  }

  override fun finish() = Unit

  override fun close() = stream.close()

  companion object {
    const val HEADER_BYTES = 7

    /** MPEG-4 AAC LC, 16 kHz, mono, no checksum. */
    fun header(frameBytes: Int) = byteArrayOf(
      0xFF.toByte(),
      0xF1.toByte(),
      0x60,
      (0x40 or (frameBytes shr 11)).toByte(),
      (frameBytes shr 3).toByte(),
      ((frameBytes and 7 shl 5) or 0x1F).toByte(),
      0xFC.toByte(),
    )
  }
}

/** Encodes the same 16 kHz mono microphone frames that feed the live local caption. */
internal class VoiceMessageEncoder(file: File, readableAtOnce: Boolean = false) : AutoCloseable {
  private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
  private val output: AacOutput
  private val info = MediaCodec.BufferInfo()
  private var samples = 0L

  init {
    try {
      val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 16_000, 1).apply {
        setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        setInteger(MediaFormat.KEY_BIT_RATE, 64_000)
      }
      codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()
      output = if (readableAtOnce) AdtsOutput(file) else M4aOutput(file)
    } catch (error: Throwable) {
      codec.release()
      throw error
    }
  }

  fun write(pcm: ByteArray, count: Int) {
    var offset = 0
    while (offset < count) {
      val index = input()
      val buffer = requireNotNull(codec.getInputBuffer(index))
      val size = minOf(buffer.remaining(), count - offset) and 1.inv()
      check(size > 0)
      buffer.put(pcm, offset, size)
      codec.queueInputBuffer(index, 0, size, samples * 1_000_000 / 16_000, 0)
      offset += size
      samples += size / 2
      drain(false)
    }
  }

  private fun input(): Int {
    repeat(50) {
      val index = codec.dequeueInputBuffer(10_000)
      if (index >= 0) return index
      drain(false)
    }
    error("Audio encoder is not consuming microphone data.")
  }

  fun finish() {
    codec.queueInputBuffer(input(), 0, 0, samples * 1_000_000 / 16_000, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
    drain(true)
    output.finish()
  }

  private fun drain(finishing: Boolean) {
    var stalls = 0
    while (true) {
      when (val index = codec.dequeueOutputBuffer(info, if (finishing) 10_000L else 0L)) {
        MediaCodec.INFO_TRY_AGAIN_LATER -> {
          if (!finishing) return
          check(++stalls < 100) { "Audio encoder did not finish." }
        }
        MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> output.start(codec.outputFormat)
        else -> if (index >= 0) {
          try {
            if (info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
              output.write(requireNotNull(codec.getOutputBuffer(index)), info)
            }
          } finally {
            codec.releaseOutputBuffer(index, false)
          }
          if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return
        }
      }
    }
  }

  override fun close() {
    try {
      codec.release()
    } finally {
      output.close()
    }
  }
}
