package expo.modules.t3camera

import android.media.MediaCodec
import android.media.MediaFormat
import androidx.annotation.OptIn
import androidx.media3.common.util.MediaFormatUtil
import androidx.media3.common.util.UnstableApi
import androidx.media3.container.Mp4OrientationData
import androidx.media3.muxer.BufferInfo
import androidx.media3.muxer.FragmentedMp4Muxer
import java.io.OutputStream
import java.nio.ByteBuffer

/**
 * Fragmented MP4 keeps every closed one-second fragment playable, so a crash, a dead battery or
 * a killed process loses at most the last second of a take.
 */
@OptIn(UnstableApi::class)
class TakeWriter(
  private val output: OutputStream,
  private val expectsAudio: Boolean,
  rotationDegrees: Int,
) {
  private class Pending(val video: Boolean, val data: ByteBuffer, val ptsUs: Long, val flags: Int)

  private val muxer = FragmentedMp4Muxer.Builder(output)
    .setFragmentDurationMs(1_000)
    .setSampleCopyingEnabled(true)
    .build()
    // Frames are stored landscape at a size the encoder advertises; players turn them upright.
    .apply { addMetadataEntry(Mp4OrientationData(rotationDegrees)) }
  private var videoTrack = -1
  private var audioTrack = -1
  private var videoFormat: MediaFormat? = null
  private var audioFormat: MediaFormat? = null
  private var started = false
  private var originUs = -1L
  private var lastVideoUs = -1L
  private var lastAudioUs = -1L
  private val pending = ArrayList<Pending>()
  private var closed = false
  private var videoConfig: ByteBuffer? = null

  @Volatile var bytesWritten = 0L
    private set
  @Volatile var durationUs = 0L
    private set

  @Synchronized
  fun setVideoFormat(format: MediaFormat) {
    videoFormat = format
    maybeStart()
  }

  @Synchronized
  fun setAudioFormat(format: MediaFormat) {
    audioFormat = format
    maybeStart()
  }

  @Synchronized
  fun writeVideo(buffer: ByteBuffer, info: MediaCodec.BufferInfo) = write(true, buffer, info)

  @Synchronized
  fun writeAudio(buffer: ByteBuffer, info: MediaCodec.BufferInfo) = write(false, buffer, info)

  private fun write(video: Boolean, buffer: ByteBuffer, info: MediaCodec.BufferInfo) {
    if (closed || info.size <= 0) return
    if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
      // Some encoders send the parameter sets only here, not in the output format.
      if (video && videoConfig == null) {
        videoConfig = ByteBuffer.allocate(info.size).apply {
          buffer.position(info.offset)
          buffer.limit(info.offset + info.size)
          put(buffer)
          flip()
        }
        maybeStart()
      }
      return
    }
    val copy = ByteBuffer.allocateDirect(info.size)
    buffer.position(info.offset)
    buffer.limit(info.offset + info.size)
    copy.put(buffer)
    copy.flip()
    val sample = Pending(video, copy, info.presentationTimeUs, info.flags)
    if (!started) {
      // Hold samples until both tracks are known; a fragmented file cannot add tracks later.
      if (pending.size < 2_000) pending.add(sample)
      return
    }
    emit(sample)
  }

  private fun maybeStart() {
    val format = videoFormat ?: return
    if (started || (expectsAudio && audioFormat == null)) return
    if (!format.containsKey("csd-0")) {
      val config = videoConfig ?: return
      format.setByteBuffer("csd-0", config.duplicate())
    }
    videoTrack = muxer.addTrack(MediaFormatUtil.createFormatFromMediaFormat(format))
    audioFormat?.let { audioTrack = muxer.addTrack(MediaFormatUtil.createFormatFromMediaFormat(it)) }
    started = true
    pending.sortBy { it.ptsUs }
    pending.forEach(::emit)
    pending.clear()
  }

  private fun emit(sample: Pending) {
    if (originUs < 0) {
      // The take starts at the first video key frame; earlier audio is dropped.
      if (!sample.video || sample.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME == 0) return
      originUs = sample.ptsUs
    }
    val ptsUs = sample.ptsUs - originUs
    if (ptsUs < 0) return
    if (sample.video) {
      if (ptsUs <= lastVideoUs) return
      lastVideoUs = ptsUs
      muxer.writeSampleData(videoTrack, sample.data, BufferInfo(ptsUs, sample.data.remaining(), muxerFlags(sample.flags)))
    } else {
      if (audioTrack < 0 || ptsUs <= lastAudioUs) return
      lastAudioUs = ptsUs
      muxer.writeSampleData(audioTrack, sample.data, BufferInfo(ptsUs, sample.data.remaining(), muxerFlags(sample.flags)))
    }
    bytesWritten += sample.data.capacity()
    if (ptsUs > durationUs) durationUs = ptsUs
  }

  private fun muxerFlags(codecFlags: Int): Int =
    if (codecFlags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0

  @Synchronized
  fun close() {
    if (closed) return
    closed = true
    try {
      muxer.close()
    } finally {
      output.close()
    }
  }
}
