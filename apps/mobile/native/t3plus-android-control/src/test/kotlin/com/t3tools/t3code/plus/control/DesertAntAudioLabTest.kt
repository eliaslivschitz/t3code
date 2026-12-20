package com.t3tools.t3code.plus.control

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DesertAntAudioLabTest {
  @Test
  fun decimate48kTo16kPreserves1kHzAndAttenuates12kHz() {
    val len48 = 48_000
    val target16 = 16_000
    val lowTone = FloatArray(len48) { i -> sin(2.0 * PI * 1_000.0 * i / 48_000.0).toFloat() }
    val highTone = FloatArray(len48) { i -> sin(2.0 * PI * 12_000.0 * i / 48_000.0).toFloat() }

    val lowOut = DesertAntAudioLab.decimate48kTo16k(lowTone, target16)
    val highOut = DesertAntAudioLab.decimate48kTo16k(highTone, target16)

    assertEquals(target16, lowOut.size)
    assertEquals(target16, highOut.size)

    fun rms(x: FloatArray): Double {
      var sq = 0.0
      for (i in 200 until x.size - 200) sq += x[i] * x[i]
      return sqrt(sq / (x.size - 400))
    }

    val lowRms = rms(lowOut)
    val highRms = rms(highOut)
    assertTrue("Expected 1 kHz tone preserved, got RMS=$lowRms", lowRms > 0.6)
    assertTrue("Expected 12 kHz tone attenuated, got RMS=$highRms", highRms < 0.08)

    val padded = DesertAntAudioLab.decimate48kTo16k(lowTone.copyOf(47_990), target16)
    assertEquals(target16, padded.size)
  }

  @Test
  fun extractKaldiFbankMatchesProbeShapeAndZeroMean() {
    var v = 19L
    val probe =
      FloatArray(8_000) { i ->
        v = ((1664525L * v) + 1013904223L) and 0xffffffffL
        (sin(i * 0.086) * 0.25 + sin(i * 0.124) * 0.14 + (v.toDouble() / 4294967296.0) * 0.04 - 0.02)
          .toFloat()
      }

    val fbank = DesertAntAudioLab.extractKaldiFbank(probe)
    assertEquals(50 * 80, fbank.size)
    assertTrue(fbank.all { it.isFinite() })

    var maxAbsMean = 0.0
    var maxAbsVal = 0f
    for (bin in 0 until 80) {
      var sum = 0.0
      for (frame in 0 until 50) {
        val valAt = fbank[frame * 80 + bin]
        sum += valAt
        if (abs(valAt) > maxAbsVal) maxAbsVal = abs(valAt)
      }
      val mean = abs(sum / 50.0)
      if (mean > maxAbsMean) maxAbsMean = mean
    }
    assertTrue("Expected zero-mean mel bins, got maxAbsMean=$maxAbsMean", maxAbsMean < 1e-5)
    assertTrue("Expected non-zero variance, got maxAbsVal=$maxAbsVal", maxAbsVal > 0.1f)
  }

  @Test
  fun buildWhoTimelineSeparatesSoloFramesAndOverlaps() {
    val turns =
      listOf(
        DesertAntAudioLab.WhoTurn(speaker = 0, startSec = 0.0, endSec = 2.0),
        DesertAntAudioLab.WhoTurn(speaker = 1, startSec = 1.5, endSec = 3.0),
      )
    val grid = DesertAntAudioLab.buildWhoTimeline(turns, speakerCount = 2, frameCount = 30)

    assertEquals(2, grid.speakerCount)
    assertEquals(2.0, grid.speechSecBySpeaker[0], 1e-6)
    assertEquals(1.5, grid.speechSecBySpeaker[1], 1e-6)
    assertEquals(1.5, grid.soloSecBySpeaker[0], 1e-6)
    assertEquals(1.0, grid.soloSecBySpeaker[1], 1e-6)
    assertEquals((0 until 15).toList(), grid.soloFramesBySpeaker[0].toList())
    assertEquals((20 until 30).toList(), grid.soloFramesBySpeaker[1].toList())
    assertEquals(1, grid.overlapSpansSec.size)
    assertEquals(1.5, grid.overlapSpansSec[0].first, 1e-6)
    assertEquals(2.0, grid.overlapSpansSec[0].second, 1e-6)
  }

  @Test
  fun projectAudioWithMaskAt48kAppliesFadesAndMutesFillers() {
    val sr = 48_000
    val spf = 4_800
    val samples = FloatArray(spf * 10) { 0.5f }
    val mask = BooleanArray(10) { it in 2..6 }
    val fillers = listOf(0.42 to 0.48)

    val out = DesertAntAudioLab.projectAudioWithMask(samples, spf, mask, fillers, sr)
    assertEquals(samples.size, out.size)
    assertTrue(out.all { it.isFinite() })

    assertEquals(0.0f, out[0], 1e-6f)
    assertEquals(0.0f, out[spf * 2 - 1], 1e-6f)
    assertEquals(0.0f, out[spf * 2], 1e-6f)
    assertTrue(out[spf * 2 + 96] > 0.2f && out[spf * 2 + 96] < 0.3f)
    assertEquals(0.5f, out[spf * 3], 1e-6f)
    assertEquals(0.0f, out[(0.45 * sr).toInt()], 1e-6f)
    assertEquals(0.5f, out[spf * 5], 1e-6f)
    assertEquals(0.0f, out[spf * 7 - 1], 1e-6f)
    assertEquals(0.0f, out[spf * 8], 1e-6f)
  }

  @Test
  fun timelineActionAllowlistAndChainParserRejectUnsafeInputs() {
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("1:clip:0:10:0"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("2:tag:1:5:3"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("3:preview:0101"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("4:preview-clear:1010"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("5:play-clear:0:20"))
    assertTrue(
      DesertAntAudioLab.isValidWrappedTimelineAction("6:chain:1111:podcasts:100:1:balanced"),
    )
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("7:cancel-chain"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("8:stop-play"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("9:start-live:2:0.30"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("10:stop-live"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("11:clear-audio"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("12:enroll"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("13:reset-profile"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("14:set-learning:0"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("15:set-learning:1"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("16:undo-learning"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("17:set-model:base"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("18:set-model:v2"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("19:set-model:large"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("20:export-timeline"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("1:enroll-mask:01101"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("2:set-auto-who:1"))
    assertTrue(DesertAntAudioLab.isValidWrappedTimelineAction("3:set-auto-who:0"))

    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("12:start-live:9:0.30"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("13:start-live:0:9.99"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("9:chain:1111:invalid:100:1:balanced"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("10:clip:0:10:0');alert(1)//"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("11:preview:" + "1".repeat(301)))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("12:set-model:huge"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("12:set-model:base');alert(1)//"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("12:set-model:"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("12:set-learning:2"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("12:enroll:now"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("enroll"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("4:enroll-mask:"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("5:enroll-mask:012"))
    assertFalse(DesertAntAudioLab.isValidWrappedTimelineAction("6:set-auto-who:2"))

    assertNull(DesertAntAudioLab.parseChainRequest("chain:0000:podcasts:100:1:balanced"))
    assertNull(DesertAntAudioLab.parseChainRequest("chain:1000:unknown:100:1:balanced"))
    assertNull(DesertAntAudioLab.parseChainRequest("chain:1000:spotify:55:1:balanced"))
    val parsed = DesertAntAudioLab.parseChainRequest("chain:1101:spotify:70:0:precision")
    assertNotNull(parsed)
    assertTrue(parsed!!.runClear)
    assertTrue(parsed.runWho)
    assertFalse(parsed.runEar)
    assertTrue(parsed.runUhm)
    assertEquals("spotify", parsed.preset)
    assertEquals(0.7, parsed.strength, 1e-6)
    assertFalse(parsed.feedClearDownstream)
    assertEquals("precision", parsed.uhmBias)
  }
}
