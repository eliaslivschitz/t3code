package com.t3tools.t3code.plus.control

import ai.desertant.clear.Clear
import ai.desertant.clear.LoudnessPreset
import ai.desertant.clear.Mastering
import ai.desertant.clear.Options as ClearOptions
import ai.desertant.core.ComputeUnits
import ai.desertant.core.DesertAnt
import ai.desertant.ear.Ear
import ai.desertant.uhm.Bias as UhmBias
import ai.desertant.uhm.Options as UhmOptions
import ai.desertant.uhm.Uhm
import ai.desertant.who.Who
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class DesertAntAudioLab(private val context: Context) {
  fun interface Embedder {
    fun embed(fbank: FloatArray): FloatArray?
  }

  fun interface EventListener {
    fun onEvent(json: String)
  }

  fun interface PlaybackListener {
    fun onPosition(sourceId: String, frameIndex: Int, ended: Boolean)
  }

  data class ChainRequest(
    val runClear: Boolean,
    val runWho: Boolean,
    val runEar: Boolean,
    val runUhm: Boolean,
    val preset: String,
    val strength: Double,
    val feedClearDownstream: Boolean,
    val uhmBias: String,
  )

  data class WhoTurn(val speaker: Int, val startSec: Double, val endSec: Double)

  data class WhoGrid(
    val speakerCount: Int,
    val soloFramesBySpeaker: List<IntArray>,
    val speechSecBySpeaker: DoubleArray,
    val soloSecBySpeaker: DoubleArray,
    val overlapSpansSec: List<Pair<Double, Double>>,
  )

  companion object {
    const val SAMPLE_RATE_16K = 16_000
    const val SAMPLE_RATE_48K = 48_000
    const val FRAME_SAMPLES_16K = 1_600
    const val FRAME_SAMPLES_48K = 4_800
    private const val MAX_FRAMES = 300
    private const val MAX_TURNS = 200
    private const val MAX_OVERLAPS = 100
    private const val MAX_FILLERS = 200
    private const val MIN_EMBED_DIM = 64
    private const val NPU_WINDOW_SAMPLES = 8_000
    private const val MIN_CPU_EMBED_SAMPLES = 6_400

    private const val ACTION_BODY_PATTERN =
      "(?:(?:clip|tag):\\d{1,3}:\\d{1,3}:[0-3]" +
        "|preview(?:-clear)?:[01]{1,300}" +
        "|play-clear:\\d{1,3}:\\d{1,3}" +
        "|chain:[01]{4}:(?:podcasts|spotify|youtube|broadcast|bypass):(?:40|70|100):[01]:(?:balanced|precision|recall)" +
        "|start-live:[0-4]:0\\.[0-8][0-9]" +
        "|stop-live" +
        "|clear-audio" +
        "|cancel-chain" +
        "|stop-play" +
        "|enroll" +
        "|enroll-mask:[01]{1,300}" +
        "|reset-profile" +
        "|set-learning:[01]" +
        "|set-auto-who:[01]" +
        "|undo-learning" +
        "|set-model:(?:base|v2|large)" +
        "|export-timeline)"

    private val WRAPPED_ACTION_REGEX = Regex("^[0-9]+:$ACTION_BODY_PATTERN$")
    private val CHAIN_REGEX =
      Regex(
        "^(?:chain:)?([01]{4}):(podcasts|spotify|youtube|broadcast|bypass):(40|70|100):([01]):(balanced|precision|recall)$",
      )

    @JvmStatic
    fun isValidWrappedTimelineAction(action: String?): Boolean =
      action != null && WRAPPED_ACTION_REGEX.matches(action)

    @JvmStatic
    fun parseChainRequest(spec: String?): ChainRequest? {
      if (spec == null) return null
      val match = CHAIN_REGEX.matchEntire(spec) ?: return null
      val steps = match.groupValues[1]
      if (steps == "0000") return null
      return ChainRequest(
        runClear = steps[0] == '1',
        runWho = steps[1] == '1',
        runEar = steps[2] == '1',
        runUhm = steps[3] == '1',
        preset = match.groupValues[2],
        strength = match.groupValues[3].toInt() / 100.0,
        feedClearDownstream = match.groupValues[4] == "1",
        uhmBias = match.groupValues[5],
      )
    }

    private val DECIMATE_FIR_TAPS: FloatArray by lazy {
      val taps = 25
      val half = taps / 2
      // Normalized to fs (48 kHz): 0.14 * 48 kHz = 6.72 kHz cutoff below the 8 kHz Nyquist of 16 kHz.
      val cutoff = 0.14
      val raw = DoubleArray(taps)
      var sum = 0.0
      for (i in 0 until taps) {
        val n = i - half
        val sinc = if (n == 0) 2.0 * cutoff else sin(2.0 * PI * cutoff * n) / (PI * n)
        val hann = 0.5 - 0.5 * cos(2.0 * PI * i / (taps - 1))
        raw[i] = sinc * hann
        sum += raw[i]
      }
      FloatArray(taps) { (raw[it] / sum).toFloat() }
    }

    @JvmStatic
    fun decimate48kTo16k(samples48k: FloatArray, targetLength16k: Int): FloatArray {
      if (targetLength16k <= 0) return FloatArray(0)
      if (samples48k.isEmpty()) return FloatArray(targetLength16k)
      val kernel = DECIMATE_FIR_TAPS
      val half = kernel.size / 2
      val lastIndex = samples48k.size - 1
      val out = FloatArray(targetLength16k)
      for (i in 0 until targetLength16k) {
        val center = i * 3
        if (center > lastIndex) break
        var acc = 0.0f
        for (k in kernel.indices) {
          val src = (center + k - half).coerceIn(0, lastIndex)
          acc += samples48k[src] * kernel[k]
        }
        out[i] = acc
      }
      return out
    }

    @JvmStatic
    fun alignSampleLength(samples: FloatArray, targetLength: Int): FloatArray {
      if (targetLength <= 0) return FloatArray(0)
      if (samples.size == targetLength) return samples.copyOf()
      val out = FloatArray(targetLength)
      val copyLen = min(samples.size, targetLength)
      System.arraycopy(samples, 0, out, 0, copyLen)
      return out
    }

    private fun melScale(freqHz: Double): Double = 1127.0 * ln(1.0 + freqHz / 700.0)

    private val KALDI_WEIGHTS: Array<IntArray> by lazy {
      val lo = melScale(20.0)
      val step = (melScale(7600.0) - lo) / 81.0
      Array(80) { i ->
        val bins = ArrayList<Int>()
        for (j in 1 until 256) {
          val w = 1.0 - abs((melScale(31.25 * j) - lo) / step - i - 1)
          if (w > 0.0) bins.add(j)
        }
        bins.toIntArray()
      }
    }

    private val KALDI_WEIGHT_VALUES: Array<DoubleArray> by lazy {
      val lo = melScale(20.0)
      val step = (melScale(7600.0) - lo) / 81.0
      Array(80) { i ->
        val vals = ArrayList<Double>()
        for (j in 1 until 256) {
          val w = 1.0 - abs((melScale(31.25 * j) - lo) / step - i - 1)
          if (w > 0.0) vals.add(w)
        }
        vals.toDoubleArray()
      }
    }

    private val POVEY_WINDOW =
      DoubleArray(400) { i -> (0.5 - 0.5 * cos(2.0 * PI * i / 399.0)).pow(0.85) }
    private val COS_TABLE = DoubleArray(256) { i -> cos(PI * i / 256.0) }
    private val SIN_TABLE = DoubleArray(256) { i -> -sin(PI * i / 256.0) }
    private val BIT_REVERSE =
      IntArray(512) { i ->
        var x = i
        var r = 0
        repeat(9) {
          r = (r shl 1) or (x and 1)
          x = x ushr 1
        }
        r
      }

    // Mirrors voice.js Kaldi 80-bin fbank extraction so NPU embeddings match enrolled voiceprints.
    @JvmStatic
    fun extractKaldiFbank(samples16k: FloatArray): FloatArray {
      if (samples16k.isEmpty()) return FloatArray(0)
      val n = (samples16k.size + 80) / 160
      if (n <= 0) return FloatArray(0)
      val out = FloatArray(n * 80)
      val means = DoubleArray(80)
      val re = DoubleArray(512)
      val im = DoubleArray(512)
      val frame = DoubleArray(400)
      val len = samples16k.size
      val eps = 1.1920928955078125e-7
      for (k in 0 until n) {
        var dc = 0.0
        for (j in 0 until 400) {
          val z = k * 160 - 120 + j
          val idx =
            when {
              z < 0 -> (-z - 1).coerceIn(0, len - 1)
              z >= len -> (2 * len - 1 - z).coerceIn(0, len - 1)
              else -> z
            }
          val sample = samples16k[idx].toDouble()
          frame[j] = sample
          dc += sample
        }
        dc /= 400.0
        re.fill(0.0)
        im.fill(0.0)
        for (j in 0 until 400) {
          val prev = if (j > 0) frame[j - 1] else frame[0]
          re[BIT_REVERSE[j]] = (frame[j] - dc - 0.97 * (prev - dc)) * POVEY_WINDOW[j]
        }
        var h = 1
        while (h < 512) {
          var a = 0
          val step = 256 / h
          while (a < 512) {
            var i = 0
            while (i < h) {
              val w = i * step
              val p = a + i
              val q = p + h
              val b = COS_TABLE[w] * re[q] - SIN_TABLE[w] * im[q]
              val c = COS_TABLE[w] * im[q] + SIN_TABLE[w] * re[q]
              re[q] = re[p] - b
              im[q] = im[p] - c
              re[p] += b
              im[p] += c
              i++
            }
            a += 2 * h
          }
          h *= 2
        }
        for (j in 0 until 256) re[j] = re[j] * re[j] + im[j] * im[j]
        val rowOffset = k * 80
        for (j in 0 until 80) {
          val bins = KALDI_WEIGHTS[j]
          val weights = KALDI_WEIGHT_VALUES[j]
          var e = 0.0
          for (idx in bins.indices) e += re[bins[idx]] * weights[idx]
          val v = ln(max(eps, e))
          out[rowOffset + j] = v.toFloat()
          means[j] += v
        }
      }
      for (i in out.indices) out[i] = (out[i] - means[i % 80] / n).toFloat()
      return out
    }

    @JvmStatic
    fun buildWhoTimeline(turns: List<WhoTurn>, speakerCount: Int, frameCount: Int): WhoGrid {
      if (speakerCount <= 0 || frameCount <= 0) {
        return WhoGrid(max(0, speakerCount), emptyList(), DoubleArray(0), DoubleArray(0), emptyList())
      }
      val maxSec = frameCount * 0.1
      val clampedTurns =
        turns.mapNotNull { t ->
          if (t.speaker !in 0 until speakerCount) return@mapNotNull null
          val s = t.startSec.coerceIn(0.0, maxSec)
          val e = t.endSec.coerceIn(0.0, maxSec)
          if (e <= s) null else WhoTurn(t.speaker, s, e)
        }

      val soloLists = Array(speakerCount) { ArrayList<Int>() }
      for (f in 0 until frameCount) {
        val frameStart = f * 0.1
        val frameEnd = frameStart + 0.1
        var activeSpeaker = -1
        var multiple = false
        for (t in clampedTurns) {
          val overlap = min(t.endSec, frameEnd) - max(t.startSec, frameStart)
          if (overlap >= 0.03) {
            if (activeSpeaker == -1) activeSpeaker = t.speaker
            else if (activeSpeaker != t.speaker) {
              multiple = true
              break
            }
          }
        }
        if (!multiple && activeSpeaker >= 0) soloLists[activeSpeaker].add(f)
      }

      val speechSec = DoubleArray(speakerCount)
      for (s in 0 until speakerCount) {
        val speakerTurns =
          clampedTurns.filter { it.speaker == s }.sortedBy { it.startSec }
        var curStart = Double.NaN
        var curEnd = Double.NaN
        var total = 0.0
        for (t in speakerTurns) {
          if (curStart.isNaN()) {
            curStart = t.startSec
            curEnd = t.endSec
          } else if (t.startSec <= curEnd) {
            curEnd = max(curEnd, t.endSec)
          } else {
            total += curEnd - curStart
            curStart = t.startSec
            curEnd = t.endSec
          }
        }
        if (!curStart.isNaN()) total += curEnd - curStart
        speechSec[s] = total
      }

      // Sweep-line over exact turn boundaries so overlap spans preserve 10ms resolution.
      data class Event(val time: Double, val speaker: Int, val delta: Int)
      val events = ArrayList<Event>(clampedTurns.size * 2)
      for (t in clampedTurns) {
        events.add(Event(t.startSec, t.speaker, 1))
        events.add(Event(t.endSec, t.speaker, -1))
      }
      events.sortWith(compareBy<Event> { it.time }.thenBy { it.delta })

      val activeCounts = IntArray(speakerCount)
      var distinctActive = 0
      var overlapStart = Double.NaN
      val rawOverlaps = ArrayList<Pair<Double, Double>>()
      var idx = 0
      while (idx < events.size) {
        val t = events[idx].time
        val wasOverlapping = distinctActive >= 2
        while (idx < events.size && events[idx].time == t) {
          val ev = events[idx]
          val before = activeCounts[ev.speaker]
          val after = max(0, before + ev.delta)
          activeCounts[ev.speaker] = after
          if (before == 0 && after > 0) distinctActive++
          else if (before > 0 && after == 0) distinctActive--
          idx++
        }
        val isOverlapping = distinctActive >= 2
        if (!wasOverlapping && isOverlapping) overlapStart = t
        else if (wasOverlapping && !isOverlapping && !overlapStart.isNaN()) {
          if (t > overlapStart) rawOverlaps.add(overlapStart to t)
          overlapStart = Double.NaN
        }
      }

      val mergedOverlaps = ArrayList<Pair<Double, Double>>()
      for (span in rawOverlaps) {
        if (mergedOverlaps.isNotEmpty() && span.first - mergedOverlaps.last().second <= 0.02) {
          val prev = mergedOverlaps.removeAt(mergedOverlaps.lastIndex)
          mergedOverlaps.add(prev.first to max(prev.second, span.second))
        } else {
          mergedOverlaps.add(span)
        }
      }
      val filteredOverlaps = mergedOverlaps.filter { it.second - it.first >= 0.05 }

      return WhoGrid(
        speakerCount = speakerCount,
        soloFramesBySpeaker = soloLists.map { it.toIntArray() },
        speechSecBySpeaker = speechSec,
        soloSecBySpeaker = DoubleArray(speakerCount) { soloLists[it].size * 0.1 },
        overlapSpansSec = filteredOverlaps,
      )
    }

    @JvmStatic
    fun projectAudioWithMask(
      samples: FloatArray,
      samplesPerFrame: Int,
      mask: BooleanArray,
      muteSpansSec: List<Pair<Double, Double>> = emptyList(),
      sampleRate: Int,
    ): FloatArray {
      if (samples.isEmpty() || samplesPerFrame <= 0 || mask.isEmpty()) return FloatArray(samples.size)
      val out = FloatArray(samples.size)
      val fadeLen = max(1, (sampleRate * 4) / 1000)
      val maxFrames = min(mask.size, samples.size / samplesPerFrame)
      for (i in 0 until maxFrames) {
        if (!mask[i]) continue
        val offset = i * samplesPerFrame
        val end = min(samples.size, offset + samplesPerFrame)
        System.arraycopy(samples, offset, out, offset, end - offset)
        val keepPrev = i > 0 && mask[i - 1]
        val keepNext = i + 1 < maxFrames && mask[i + 1]
        val frameFade = min(fadeLen, end - offset)
        if (!keepPrev) {
          for (j in 0 until frameFade) out[offset + j] *= j.toFloat() / frameFade.toFloat()
        }
        if (!keepNext) {
          for (j in 0 until frameFade) {
            out[end - 1 - j] *= j.toFloat() / frameFade.toFloat()
          }
        }
      }
      if (muteSpansSec.isNotEmpty() && sampleRate > 0) {
        for ((startSec, endSec) in muteSpansSec) {
          val s = (startSec * sampleRate).toInt().coerceIn(0, out.size)
          val e = (endSec * sampleRate).toInt().coerceIn(s, out.size)
          if (e <= s) continue
          val leadStart = max(0, s - fadeLen)
          val leadLen = s - leadStart
          for (j in 0 until leadLen) {
            out[leadStart + j] *= (leadLen - j).toFloat() / leadLen.toFloat()
          }
          for (j in s until e) out[j] = 0.0f
          val trailEnd = min(out.size, e + fadeLen)
          val trailLen = trailEnd - e
          for (j in 0 until trailLen) {
            out[e + j] *= j.toFloat() / trailLen.toFloat()
          }
        }
      }
      return out
    }

    private fun normalize(v: FloatArray): FloatArray? {
      var sq = 0.0
      for (x in v) {
        if (!x.isFinite()) return null
        sq += x.toDouble() * x.toDouble()
      }
      val m = sqrt(sq)
      if (!m.isFinite() || m < 1e-9) return null
      return FloatArray(v.size) { (v[it] / m).toFloat() }
    }

    private fun dot(a: FloatArray, b: FloatArray): Double {
      var s = 0.0
      for (i in 0 until min(a.size, b.size)) s += a[i].toDouble() * b[i].toDouble()
      return s
    }

    private fun round2(value: Double): Double = round(value * 100.0) / 100.0
    private fun round3(value: Double): Double = round(value * 1000.0) / 1000.0
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  private val stateLock = Any()
  private val modelLock = Any()
  private val playToken = AtomicInteger(0)

  private var raw16k: FloatArray? = null
  private var clear48k: FloatArray? = null
  private var clear16k: FloatArray? = null
  private var frameCount = 0
  private var profile: FloatArray? = null

  private var activeJob: Job? = null
  @Volatile private var activeTrack: AudioTrack? = null
  @Volatile private var closed = false

  private var clearModel: Clear? = null
  private var whoModel: Who? = null
  private var earModel: Ear? = null
  private var uhmModel: Uhm? = null

  private fun modelDir(id: String): String =
    File(context.filesDir, "desert-ant-models/$id").apply { mkdirs() }.absolutePath

  private fun getClear(): Clear =
    synchronized(modelLock) {
      check(!closed) { "Audio lab closed" }
      clearModel ?: Clear(context, modelDir("clear"), ComputeUnits.ALL).also { clearModel = it }
    }

  private fun getWho(): Who =
    synchronized(modelLock) {
      check(!closed) { "Audio lab closed" }
      whoModel ?: Who(context, modelDir("who"), ComputeUnits.ALL).also { whoModel = it }
    }

  private fun getEar(): Ear =
    synchronized(modelLock) {
      check(!closed) { "Audio lab closed" }
      earModel ?: Ear(context, modelDir("ear"), ComputeUnits.ALL).also { earModel = it }
    }

  private fun getUhm(): Uhm =
    synchronized(modelLock) {
      check(!closed) { "Audio lab closed" }
      uhmModel ?: Uhm(context, modelDir("uhm"), ComputeUnits.ALL).also { uhmModel = it }
    }

  private fun modelDownloadStatusObject(): JSONObject =
    JSONObject()
      .put("clear", runCatching { getClear().isDownloaded() }.getOrDefault(false))
      .put("who", runCatching { getWho().isDownloaded() }.getOrDefault(false))
      .put("ear", runCatching { getEar().isDownloaded() }.getOrDefault(false))
      .put("uhm", runCatching { getUhm().isDownloaded() }.getOrDefault(false))

  fun modelDownloadStatusJson(): String = modelDownloadStatusObject().toString()

  fun setProfile(vector: FloatArray?) {
    synchronized(stateLock) {
      profile =
        if (vector == null) null
        else if (vector.size >= MIN_EMBED_DIM) normalize(vector)
        else null
    }
  }

  fun setRecording(samples16k: FloatArray, frames: Int) {
    cancelChain()
    stopPlayback()
    val safeFrames = frames.coerceIn(0, MAX_FRAMES)
    synchronized(stateLock) {
      frameCount = safeFrames
      raw16k =
        if (safeFrames > 0) alignSampleLength(samples16k, safeFrames * FRAME_SAMPLES_16K) else null
      clear48k = null
      clear16k = null
    }
  }

  fun clearRecording() {
    cancelChain()
    stopPlayback()
    synchronized(stateLock) {
      raw16k = null
      clear48k = null
      clear16k = null
      frameCount = 0
    }
  }

  fun cancelChain() {
    synchronized(stateLock) {
      activeJob?.cancel()
      activeJob = null
    }
  }

  private fun processorLabel(modelId: String): String =
    DesertAnt.recentRuns(modelId)
      .lastOrNull()
      ?.processors
      ?.takeIf { it.isNotEmpty() }
      ?.joinToString(" + ") { it.name }
      ?: "CPU"

  private fun emitStatus(listener: EventListener, stage: String, downloading: Boolean, message: String) {
    listener.onEvent(
      JSONObject()
        .put("version", 1)
        .put("type", "pipelineStatus")
        .put("stage", stage)
        .put("downloading", downloading)
        .put("message", message)
        .toString(),
    )
  }

  private fun buildMastering(preset: String): Mastering =
    when (preset) {
      "spotify" -> Mastering.of(LoudnessPreset.SPOTIFY)
      "youtube" -> Mastering.of(LoudnessPreset.YOUTUBE)
      "broadcast" -> Mastering.of(LoudnessPreset.BROADCAST)
      "bypass" -> Mastering.BYPASS
      else -> Mastering.of(LoudnessPreset.APPLE_PODCASTS)
    }

  private fun mapUhmBias(bias: String): UhmBias =
    when (bias) {
      "precision" -> UhmBias.PRECISION
      "recall" -> UhmBias.RECALL
      else -> UhmBias.BALANCED
    }

  private fun scoreSoloSpeaker(
    soloFrames: IntArray,
    audio16k: FloatArray,
    enrolledProfile: FloatArray,
    embedder: Embedder,
  ): Double? {
    if (soloFrames.size < 4) return null
    val soloAudio = FloatArray(soloFrames.size * FRAME_SAMPLES_16K)
    var dst = 0
    for (frameIdx in soloFrames) {
      val src = frameIdx * FRAME_SAMPLES_16K
      if (src + FRAME_SAMPLES_16K <= audio16k.size) {
        System.arraycopy(audio16k, src, soloAudio, dst, FRAME_SAMPLES_16K)
        dst += FRAME_SAMPLES_16K
      }
    }
    if (dst < MIN_CPU_EMBED_SAMPLES) return null
    val trimmed = if (dst == soloAudio.size) soloAudio else soloAudio.copyOf(dst)
    if (trimmed.size >= NPU_WINDOW_SAMPLES) {
      val maxStart = trimmed.size - NPU_WINDOW_SAMPLES
      val windowCount = min(8, 1 + maxStart / 4_000)
      val mean = FloatArray(enrolledProfile.size)
      var accepted = 0
      for (i in 0 until windowCount) {
        val start = if (windowCount == 1) 0 else (i.toLong() * maxStart / (windowCount - 1)).toInt()
        val window = trimmed.copyOfRange(start, start + NPU_WINDOW_SAMPLES)
        val fbank = extractKaldiFbank(window)
        val emb = embedder.embed(fbank)?.let(::normalize) ?: continue
        if (emb.size != enrolledProfile.size) continue
        for (j in mean.indices) mean[j] += emb[j]
        accepted++
      }
      if (accepted == 0) return null
      val averaged = normalize(mean) ?: return null
      val score = dot(averaged, enrolledProfile)
      return if (score.isFinite()) round3(score) else null
    }
    val fbank = extractKaldiFbank(trimmed)
    val emb = embedder.embed(fbank)?.let(::normalize) ?: return null
    if (emb.size != enrolledProfile.size) return null
    val score = dot(emb, enrolledProfile)
    return if (score.isFinite()) round3(score) else null
  }

  fun runChain(request: ChainRequest, embedder: Embedder, listener: EventListener): Boolean {
    if (closed) return false
    val rawSnapshot: FloatArray
    val framesSnapshot: Int
    val profileSnapshot: FloatArray?
    val existingClear48: FloatArray?
    val existingClear16: FloatArray?
    synchronized(stateLock) {
      val r = raw16k
      if (r == null || frameCount <= 0) {
        listener.onEvent(
          JSONObject()
            .put("version", 1)
            .put("type", "pipelineError")
            .put("message", "אין הקלטה זמינה לניתוח. הקלט קודם בדיקה.")
            .toString(),
        )
        return false
      }
      activeJob?.cancel()
      rawSnapshot = r
      framesSnapshot = frameCount
      profileSnapshot = profile
      existingClear48 = clear48k
      existingClear16 = clear16k
    }

    val job =
      scope.launch {
        val startNs = System.nanoTime()
        try {
          var currentClear48 = existingClear48
          var currentClear16 = existingClear16
          var clearJson: JSONObject? = null
          var whoJson: JSONObject? = null
          var earJson: JSONObject? = null
          var uhmJson: JSONObject? = null

          if (request.runClear) {
            val clear = getClear()
            if (!clear.isDownloaded()) {
              emitStatus(listener, "clear", true, "מוריד את Clear (24MB) למכשיר…")
              clear.download()
            }
            emitStatus(listener, "clear", false, "מנקה ומאסטר שמע עם Clear…")
            val t0 = System.nanoTime()
            val result =
              clear.enhance(
                rawSnapshot,
                SAMPLE_RATE_16K.toDouble(),
                ClearOptions(
                  strength = request.strength,
                  mastering = buildMastering(request.preset),
                  sampleRate = SAMPLE_RATE_48K.toDouble(),
                ),
              )
            val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).toInt()
            val aligned48 = alignSampleLength(result.samples, framesSnapshot * FRAME_SAMPLES_48K)
            val down16 = decimate48kTo16k(aligned48, framesSnapshot * FRAME_SAMPLES_16K)
            synchronized(stateLock) {
              if (raw16k === rawSnapshot) {
                clear48k = aligned48
                clear16k = down16
              }
            }
            currentClear48 = aligned48
            currentClear16 = down16
            clearJson =
              JSONObject()
                .put("preset", request.preset)
                .put("strength", request.strength)
                .put("sampleRate", SAMPLE_RATE_48K)
                .put("processingMs", elapsedMs)
                .put("rtf", round2(result.realtimeFactor))
                .put("measuredLufs", result.measuredLufs?.let { round2(it) } ?: JSONObject.NULL)
                .put(
                  "measuredTruePeakDbfs",
                  result.measuredTruePeakDbfs?.let { round2(it) } ?: JSONObject.NULL,
                )
                .put("processor", processorLabel("clear"))
          }

          val useClearDownstream =
            request.feedClearDownstream && currentClear48 != null && currentClear16 != null
          val downstreamAudio = if (useClearDownstream) currentClear48!! else rawSnapshot
          val downstreamRate =
            if (useClearDownstream) SAMPLE_RATE_48K.toDouble() else SAMPLE_RATE_16K.toDouble()
          val downstream16k = if (useClearDownstream) currentClear16!! else rawSnapshot
          val sourceLabel = if (useClearDownstream) "clear" else "raw"

          if (request.runWho) {
            val who = getWho()
            if (!who.isDownloaded()) {
              emitStatus(listener, "who", true, "מוריד את Who (32MB) למכשיר…")
              who.download()
            }
            emitStatus(listener, "who", false, "מזהה דוברים וחפיפות עם Who…")
            val t0 = System.nanoTime()
            var diar = who.diarize(downstreamAudio, downstreamRate)
            if (diar.duration >= 15.0 && diar.speakerCount > 1) {
              diar = diar.keepingSpeakers(0.03)
            }
            val turns = diar.turns.map { WhoTurn(it.speaker, it.start, it.end) }
            val grid = buildWhoTimeline(turns, diar.speakerCount, framesSnapshot)
            val speakersArr = JSONArray()
            for (s in 0 until grid.speakerCount) {
              val score =
                if (profileSnapshot != null) {
                  scoreSoloSpeaker(grid.soloFramesBySpeaker[s], downstream16k, profileSnapshot, embedder)
                } else {
                  null
                }
              speakersArr.put(
                JSONObject()
                  .put("id", s)
                  .put("speechSec", round2(grid.speechSecBySpeaker[s]))
                  .put("soloSec", round2(grid.soloSecBySpeaker[s]))
                  .put("score", score ?: JSONObject.NULL),
              )
            }
            val turnsArr = JSONArray()
            for (t in turns.take(MAX_TURNS)) {
              turnsArr.put(JSONArray().put(t.speaker).put(round2(t.startSec)).put(round2(t.endSec)))
            }
            val overlapsArr = JSONArray()
            for ((s, e) in grid.overlapSpansSec.take(MAX_OVERLAPS)) {
              overlapsArr.put(JSONArray().put(round2(s)).put(round2(e)))
            }
            val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).toInt()
            whoJson =
              JSONObject()
                .put("processingMs", elapsedMs)
                .put("speakerCount", grid.speakerCount)
                .put("processor", processorLabel("who"))
                .put("speakers", speakersArr)
                .put("turns", turnsArr)
                .put("overlaps", overlapsArr)
          }

          if (request.runEar) {
            val ear = getEar()
            if (!ear.isDownloaded()) {
              emitStatus(listener, "ear", true, "מוריד את Ear (14MB) למכשיר…")
              ear.download()
            }
            emitStatus(listener, "ear", false, "מזהה שפה מדוברת עם Ear…")
            val t0 = System.nanoTime()
            val det = ear.identify(downstreamAudio, downstreamRate)
            val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).toInt()
            val candArr = JSONArray()
            for (cand in det.candidates.take(3)) {
              candArr.put(JSONArray().put(cand.language).put(round3(cand.probability)))
            }
            earJson =
              JSONObject()
                .put("processingMs", elapsedMs)
                .put("language", det.language ?: JSONObject.NULL)
                .put("confidence", round3(det.confidence))
                .put("reliable", det.isReliable)
                .put("processor", processorLabel("ear"))
                .put("candidates", candArr)
          }

          if (request.runUhm) {
            val uhm = getUhm()
            if (!uhm.isDownloaded()) {
              emitStatus(listener, "uhm", true, "מוריד את Uhm (25MB) למכשיר…")
              uhm.download()
            }
            emitStatus(listener, "uhm", false, "מחפש מילות מילוי עם Uhm…")
            val t0 = System.nanoTime()
            val res =
              uhm.detect(
                downstreamAudio,
                downstreamRate,
                UhmOptions(bias = mapUhmBias(request.uhmBias)),
              )
            val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).toInt()
            val fillersArr = JSONArray()
            for (f in res.fillers.take(MAX_FILLERS)) {
              fillersArr.put(JSONArray().put(round2(f.start)).put(round2(f.end)).put(round2(f.confidence)))
            }
            uhmJson =
              JSONObject()
                .put("processingMs", elapsedMs)
                .put("bias", request.uhmBias)
                .put("processor", processorLabel("uhm"))
                .put("fillers", fillersArr)
          }

          val totalMs = ((System.nanoTime() - startNs) / 1_000_000L).toInt()
          val payload =
            JSONObject()
              .put("version", 1)
              .put("type", "pipeline")
              .put("source", sourceLabel)
              .put("totalMs", totalMs)
              .put("models", modelDownloadStatusObject())
          clearJson?.let { payload.put("clear", it) }
          whoJson?.let { payload.put("who", it) }
          earJson?.let { payload.put("ear", it) }
          uhmJson?.let { payload.put("uhm", it) }
          listener.onEvent(payload.toString())
        } catch (e: CancellationException) {
          listener.onEvent(JSONObject().put("version", 1).put("type", "pipelineCancelled").toString())
          throw e
        } catch (e: Throwable) {
          val msg = (e.message ?: e.toString()).take(220)
          listener.onEvent(
            JSONObject()
              .put("version", 1)
              .put("type", "pipelineError")
              .put("message", msg)
              .toString(),
          )
        }
      }
    synchronized(stateLock) { activeJob = job }
    return true
  }

  fun playAudio(
    sourceId: String,
    useClear: Boolean,
    startFrame: Int,
    endFrame: Int,
    mask: String?,
    listener: PlaybackListener,
  ): Boolean {
    stopPlayback()
    val sampleRate = if (useClear) SAMPLE_RATE_48K else SAMPLE_RATE_16K
    val samplesPerFrame = if (useClear) FRAME_SAMPLES_48K else FRAME_SAMPLES_16K
    val buffer: FloatArray
    val effectiveStartFrame: Int
    synchronized(stateLock) {
      val src = if (useClear) clear48k else raw16k
      if (src == null || frameCount <= 0) return false
      if (!mask.isNullOrEmpty()) {
        if (mask.length != frameCount) return false
        val keep = BooleanArray(frameCount) { mask[it] == '1' }
        buffer = projectAudioWithMask(src, samplesPerFrame, keep, emptyList(), sampleRate)
        effectiveStartFrame = 0
      } else {
        val a = startFrame.coerceIn(0, frameCount)
        val b = endFrame.coerceIn(a, frameCount)
        if (b <= a) return false
        val s = (a * samplesPerFrame).coerceIn(0, src.size)
        val e = (b * samplesPerFrame).coerceIn(s, src.size)
        if (e <= s) return false
        buffer = src.copyOfRange(s, e)
        effectiveStartFrame = a
      }
    }

    val token = playToken.incrementAndGet()
    Thread(
        {
          val minBuf =
            AudioTrack.getMinBufferSize(
              sampleRate,
              AudioFormat.CHANNEL_OUT_MONO,
              AudioFormat.ENCODING_PCM_FLOAT,
            )
          val chunkSamples = sampleRate / 20
          val bufBytes = max(minBuf, chunkSamples * 4 * 2)
          var track: AudioTrack? = null
          try {
            track =
              AudioTrack.Builder()
                .setAudioAttributes(
                  AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
                )
                .setAudioFormat(
                  AudioFormat.Builder()
                    .setSampleRate(sampleRate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                    .build(),
                )
                .setBufferSizeInBytes(bufBytes)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
            if (track.state != AudioTrack.STATE_INITIALIZED) return@Thread
            activeTrack = track
            track.play()
            var offset = 0
            var lastReportMs = 0L
            while (offset < buffer.size && playToken.get() == token && !closed) {
              val n = min(chunkSamples, buffer.size - offset)
              val written = track.write(buffer, offset, n, AudioTrack.WRITE_BLOCKING)
              if (written <= 0) break
              offset += written
              val now = System.currentTimeMillis()
              if (now - lastReportMs >= 90L) {
                lastReportMs = now
                val head = track.playbackHeadPosition.coerceAtLeast(0)
                val frameIdx = effectiveStartFrame + (head / samplesPerFrame)
                listener.onPosition(sourceId, frameIdx, false)
              }
            }
            if (playToken.get() == token && !closed) {
              val totalSamples = buffer.size
              val drainDeadline =
                System.currentTimeMillis() + (totalSamples * 1000L / sampleRate) + 1500L
              while (
                playToken.get() == token &&
                  !closed &&
                  System.currentTimeMillis() < drainDeadline
              ) {
                val head = track.playbackHeadPosition.coerceAtLeast(0)
                if (head >= totalSamples) break
                listener.onPosition(sourceId, effectiveStartFrame + (head / samplesPerFrame), false)
                Thread.sleep(60L)
              }
            }
          } catch (_: Throwable) {
            // Track stopped or released during playback.
          } finally {
            if (activeTrack === track) activeTrack = null
            if (track != null) {
              runCatching { track.stop() }
              runCatching { track.release() }
            }
            if (playToken.get() == token && !closed) {
              listener.onPosition(sourceId, -1, true)
            }
          }
        },
        "DesertAnt playback",
      )
      .start()
    return true
  }

  fun stopPlayback() {
    playToken.incrementAndGet()
    val old = activeTrack
    activeTrack = null
    if (old != null) {
      runCatching { old.pause() }
      runCatching { old.flush() }
      runCatching { old.stop() }
    }
  }

  fun close() {
    closed = true
    stopPlayback()
    cancelChain()
    scope.cancel()
    synchronized(modelLock) {
      runCatching { clearModel?.close() }
      runCatching { whoModel?.close() }
      runCatching { earModel?.close() }
      runCatching { uhmModel?.close() }
      clearModel = null
      whoModel = null
      earModel = null
      uhmModel = null
    }
    synchronized(stateLock) {
      raw16k = null
      clear48k = null
      clear16k = null
      frameCount = 0
      profile = null
    }
  }
}
