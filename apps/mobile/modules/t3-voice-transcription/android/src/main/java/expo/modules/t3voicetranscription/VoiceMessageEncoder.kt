package expo.modules.t3voicetranscription

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File

/** Encodes the same 16 kHz mono microphone frames that feed the live local caption. */
internal class VoiceMessageEncoder(file: File) : AutoCloseable {
  private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
  private val muxer: MediaMuxer
  private val info = MediaCodec.BufferInfo()
  private var track = -1
  private var samples = 0L

  init {
    try {
      val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 16_000, 1).apply {
        setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        setInteger(MediaFormat.KEY_BIT_RATE, 64_000)
      }
      codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()
      muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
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
    check(track >= 0)
    muxer.stop()
  }

  private fun drain(finishing: Boolean) {
    var stalls = 0
    while (true) {
      when (val index = codec.dequeueOutputBuffer(info, if (finishing) 10_000L else 0L)) {
        MediaCodec.INFO_TRY_AGAIN_LATER -> {
          if (!finishing) return
          check(++stalls < 100) { "Audio encoder did not finish." }
        }
        MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
          track = muxer.addTrack(codec.outputFormat)
          muxer.start()
        }
        else -> if (index >= 0) {
          try {
            if (info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
              muxer.writeSampleData(track, requireNotNull(codec.getOutputBuffer(index)), info)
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
      muxer.release()
    }
  }
}
