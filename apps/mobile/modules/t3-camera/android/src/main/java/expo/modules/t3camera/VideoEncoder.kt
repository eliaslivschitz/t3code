package expo.modules.t3camera

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.view.Surface
import android.os.Build
import androidx.annotation.RequiresApi

data class VideoEncoderConfig(
  val width: Int,
  val height: Int,
  val fps: Int,
  val bitrate: Int,
  val hevc: Boolean,
)

@RequiresApi(Build.VERSION_CODES.BAKLAVA)
class VideoEncoder(config: VideoEncoderConfig, private val writer: TakeWriter) {
  val mimeType: String
  private val codec: MediaCodec
  val bitrate: Int
  val inputSurface: Surface
  private val thread: Thread
  @Volatile private var running = true

  init {
    val candidates = buildList {
      if (config.hevc && supports(MediaFormat.MIMETYPE_VIDEO_HEVC, config)) add(MediaFormat.MIMETYPE_VIDEO_HEVC)
      add(MediaFormat.MIMETYPE_VIDEO_AVC)
    }
    var opened: Triple<String, MediaCodec, Int>? = null
    var lastError: Throwable? = null
    // An encoder that advertises a mode can still refuse it at configure time; fall back to AVC.
    for (mime in candidates) {
      val candidate = MediaCodec.createEncoderByType(mime)
      try {
        opened = Triple(mime, candidate, configure(candidate, mime, config))
        break
      } catch (error: Throwable) {
        lastError = error
        candidate.release()
      }
    }
    val (mime, chosen, chosenBitrate) = opened ?: throw IllegalStateException("No video encoder accepts this mode", lastError)
    mimeType = mime
    codec = chosen
    bitrate = chosenBitrate
    inputSurface = codec.createInputSurface()
    codec.start()
    thread = Thread(::drain, "t3camera-video").apply { start() }
  }

  private fun configure(codec: MediaCodec, mimeType: String, config: VideoEncoderConfig): Int {
    val capabilities = codec.codecInfo.getCapabilitiesForType(mimeType)
    val bitrate = capabilities.videoCapabilities?.bitrateRange?.clamp(config.bitrate) ?: config.bitrate
    val format = MediaFormat.createVideoFormat(mimeType, config.width, config.height).apply {
      setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
      setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
      setInteger(MediaFormat.KEY_FRAME_RATE, config.fps)
      setInteger(MediaFormat.KEY_OPERATING_RATE, config.fps)
      setInteger(MediaFormat.KEY_PRIORITY, 0)
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
      // Fragmented MP4 needs samples in presentation order.
      setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
      setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709)
      setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO)
      setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
      val encoderCapabilities = capabilities.encoderCapabilities
      if (encoderCapabilities?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR) == true) {
        setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
      } else {
        setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
      }
      if (mimeType == MediaFormat.MIMETYPE_VIDEO_HEVC) {
        setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.HEVCProfileMain)
      } else {
        setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileHigh)
      }
    }
    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    return bitrate
  }

  private fun drain() {
    val info = MediaCodec.BufferInfo()
    while (true) {
      val index = codec.dequeueOutputBuffer(info, 10_000)
      when {
        index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> writer.setVideoFormat(codec.outputFormat)
        index >= 0 -> {
          val buffer = codec.getOutputBuffer(index)
          if (buffer != null) writer.writeVideo(buffer, info)
          codec.releaseOutputBuffer(index, false)
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
        }
        index == MediaCodec.INFO_TRY_AGAIN_LATER && !running -> return
      }
    }
  }

  /**
   * Flushes the encoder. The renderer must have stopped drawing but still own its EGL surface on
   * [inputSurface]; some encoders never emit end-of-stream once that surface is gone.
   */
  fun finish() {
    try {
      runCatching { codec.signalEndOfInputStream() }
      thread.join(3_000)
    } finally {
      running = false
      thread.join(1_000)
      runCatching { codec.stop() }
      codec.release()
    }
  }

  /** After the renderer has destroyed its EGL surface. */
  fun releaseSurface() {
    inputSurface.release()
  }

  companion object {
    fun supports(mimeType: String, config: VideoEncoderConfig): Boolean =
      MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
        info.isEncoder && info.isHardwareAccelerated &&
          info.supportedTypes.any { it.equals(mimeType, ignoreCase = true) } &&
          info.getCapabilitiesForType(mimeType).videoCapabilities
            ?.areSizeAndRateSupported(config.width, config.height, config.fps.toDouble()) == true
      }
  }
}
