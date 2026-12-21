package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.Period
import kotlin.math.roundToLong

object HealthTypes {
    private const val PREFIX = "android.permission.health."
    const val MAX_DAYS = 30
    val PERMISSIONS = linkedMapOf(
        "steps" to PREFIX + "READ_STEPS",
        "distance" to PREFIX + "READ_DISTANCE",
        "activeCalories" to PREFIX + "READ_ACTIVE_CALORIES_BURNED",
        "heartRate" to PREFIX + "READ_HEART_RATE",
        "restingHeartRate" to PREFIX + "READ_RESTING_HEART_RATE",
        "sleep" to PREFIX + "READ_SLEEP",
        "exercise" to PREFIX + "READ_EXERCISE",
        "weight" to PREFIX + "READ_WEIGHT",
    )

    const val BACKGROUND = PREFIX + "READ_HEALTH_DATA_IN_BACKGROUND"

    fun isHealth(permission: String) = permission.startsWith(PREFIX)
}

internal fun resolveRequestedPermissions(wanted: Set<String>, backgroundAvailable: Boolean): Set<String> =
    if (HealthTypes.BACKGROUND in wanted && !backgroundAvailable) wanted - HealthTypes.BACKGROUND else wanted

class HealthReader(private val context: Context) {
    class Busy : Exception(ActivityPrompts.Kind.Health.busy)

    fun unavailable(): String? = when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> null
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "Update Health Connect (Play Store) on this phone, then try again"
        else -> "Health Connect is not available on this phone"
    }

    private suspend fun hasBackgroundReads(): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            client().features.getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) ==
                HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
        }.onFailure { BbLog.w(TAG, "Could not read Health Connect features", it) }.getOrDefault(false)
    }

    private suspend fun granted(): Set<String> = withContext(Dispatchers.IO) {
        runCatching { client().permissionController.getGrantedPermissions() }
            .onFailure { BbLog.w(TAG, "Could not read Health Connect grants", it) }
            .getOrDefault(emptySet())
    }

    suspend fun grantedPermissions(): Set<String> = if (unavailable() != null) emptySet() else granted()

    suspend fun ask(activity: Activity?, wanted: Set<String>): Set<String> {
        val have = granted()
        val asked = resolveRequestedPermissions(wanted, if (HealthTypes.BACKGROUND in wanted) hasBackgroundReads() else false)
        if (asked.isEmpty() || have.containsAll(asked) || activity == null) return have
        val intent = PermissionController.createRequestPermissionResultContract().createIntent(activity, asked - have)
        return when (ActivityPrompts.startForResult(activity, ActivityPrompts.Kind.Health, listOf(intent))) {
            ActivityPrompts.Outcome.Busy -> throw Busy()
            else -> granted()
        }
    }

    suspend fun read(types: List<String>, days: Int, grantedPermissions: Set<String>): JSONObject =
        withContext(Dispatchers.IO) {
            val allowed = types.filter { HealthTypes.PERMISSIONS.getValue(it) in grantedPermissions }
            val metrics = allowed.flatMap { METRICS.getValue(it) }.map { it.second }.toSet()
            val start = LocalDate.now().minusDays(days - 1L).atStartOfDay()
            val groups = if (metrics.isEmpty()) {
                emptyList()
            } else {
                client().aggregateGroupByPeriod(
                    AggregateGroupByPeriodRequest(metrics, TimeRangeFilter.between(start, LocalDateTime.now()), Period.ofDays(1)),
                )
            }
            JSONObject()
                .put("days", JSONArray(groups.map { day(it.startTime.toLocalDate().toString(), allowed, it.result) }))
                .put("allowed", JSONArray(allowed))
                .put("notAllowed", JSONArray(types - allowed.toSet()))
        }

    private fun client() = HealthConnectClient.getOrCreate(context)

    private fun day(date: String, allowed: List<String>, r: AggregationResult): JSONObject =
        JSONObject().put("date", date).also { o ->
            for (type in allowed) {
                for ((field, metric) in METRICS.getValue(type)) {
                    r[metric]?.let { o.put(field, plain(it)) }
                }
            }
        }

    private fun plain(v: Any): Any = when (v) {
        is Length -> v.inMeters.roundToLong()
        is Energy -> v.inKilocalories.roundToLong()
        is Mass -> (v.inKilograms * 10).roundToLong() / 10.0
        is Duration -> v.toMinutes()
        else -> v
    }

    companion object {
        private const val TAG = "HealthReader"
        private val METRICS: Map<String, List<Pair<String, AggregateMetric<*>>>> = mapOf(
            "steps" to listOf("steps" to StepsRecord.COUNT_TOTAL),
            "distance" to listOf("distanceMeters" to DistanceRecord.DISTANCE_TOTAL),
            "activeCalories" to listOf("activeKcal" to ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL),
            "heartRate" to listOf(
                "heartRateAvg" to HeartRateRecord.BPM_AVG,
                "heartRateMin" to HeartRateRecord.BPM_MIN,
                "heartRateMax" to HeartRateRecord.BPM_MAX,
            ),
            "restingHeartRate" to listOf("restingHeartRate" to RestingHeartRateRecord.BPM_AVG),
            "sleep" to listOf("sleepMinutes" to SleepSessionRecord.SLEEP_DURATION_TOTAL),
            "exercise" to listOf("exerciseMinutes" to ExerciseSessionRecord.EXERCISE_DURATION_TOTAL),
            "weight" to listOf("weightKg" to WeightRecord.WEIGHT_AVG),
        )
    }
}
