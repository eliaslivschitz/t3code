package expo.modules.t3imagegen.scheduler

import kotlin.math.ln
import kotlin.math.sqrt
import kotlin.random.Random

/**
 * DDIM sampler matching Stable Diffusion 2.1's scheduler_config:
 * scaled_linear betas, leading timesteps, steps_offset 1, v_prediction,
 * set_alpha_to_one false, clip_sample false, eta 0.
 */
class DdimScheduler(
    val numInferenceSteps: Int = 20,
    numTrainTimesteps: Int = 1000,
    betaStart: Float = 0.00085f,
    betaEnd: Float = 0.012f,
    stepsOffset: Int = 1,
) {
    val timesteps: IntArray
    private val alphasCumprod: FloatArray
    private val finalAlphaCumprod: Float
    private val stepRatio: Int = numTrainTimesteps / numInferenceSteps

    init {
        val betas = FloatArray(numTrainTimesteps) { i ->
            val t = i.toFloat() / (numTrainTimesteps - 1)
            val b = sqrt(betaStart) + t * (sqrt(betaEnd) - sqrt(betaStart))
            b * b
        }
        alphasCumprod = FloatArray(numTrainTimesteps)
        var acc = 1.0
        for (i in 0 until numTrainTimesteps) {
            acc *= (1.0 - betas[i])
            alphasCumprod[i] = acc.toFloat()
        }
        finalAlphaCumprod = alphasCumprod[0]
        timesteps = IntArray(numInferenceSteps) { i ->
            (numInferenceSteps - 1 - i) * stepRatio + stepsOffset
        }
    }

    fun initialLatents(numel: Int, seed: Long): FloatArray {
        val rng = Random(seed)
        return FloatArray(numel) { gaussian(rng) }
    }

    fun scaleModelInput(latents: FloatArray, step: Int): FloatArray = latents

    fun step(step: Int, latents: FloatArray, modelOutput: FloatArray): FloatArray {
        val timestep = timesteps[step]
        val prevTimestep = timestep - stepRatio
        val alphaProdT = alphasCumprod[timestep]
        val alphaProdTPrev = if (prevTimestep >= 0) alphasCumprod[prevTimestep] else finalAlphaCumprod
        val betaProdT = 1f - alphaProdT
        val sqrtAlpha = sqrt(alphaProdT)
        val sqrtBeta = sqrt(betaProdT)
        val sqrtAlphaPrev = sqrt(alphaProdTPrev)
        val dirScale = sqrt((1f - alphaProdTPrev).coerceAtLeast(0f))
        return FloatArray(latents.size) { i ->
            val sample = latents[i]
            val model = modelOutput[i]
            val predOriginal = sqrtAlpha * sample - sqrtBeta * model
            val predEpsilon = sqrtAlpha * model + sqrtBeta * sample
            sqrtAlphaPrev * predOriginal + dirScale * predEpsilon
        }
    }

    private fun gaussian(rng: Random): Float {
        var u1: Float
        do {
            u1 = rng.nextFloat()
        } while (u1 == 0f)
        val u2 = rng.nextFloat()
        return (sqrt(-2f * ln(u1)) * kotlin.math.cos(2f * Math.PI.toFloat() * u2))
    }
}
