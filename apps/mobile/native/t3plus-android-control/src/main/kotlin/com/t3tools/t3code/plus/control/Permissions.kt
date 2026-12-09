package com.t3tools.t3code.plus.control

import androidx.annotation.StringRes

object Permissions {
    data class Group(@StringRes val title: Int, @StringRes val why: Int, val perms: List<String>, val after: String? = null)

    private const val P = "android.permission."

    fun runtimeGroups(sdk: Int): List<Group> = listOfNotNull(
        if (sdk >= 33) Group(R.string.permission_notifications, R.string.permission_notifications_why, listOf(P + "POST_NOTIFICATIONS")) else null,
        Group(R.string.permission_camera, R.string.permission_camera_why, listOf(P + "CAMERA")),
        Group(R.string.permission_microphone, R.string.permission_microphone_why, listOf(P + "RECORD_AUDIO")),
        Group(R.string.permission_location, R.string.permission_location_why, listOf(P + "ACCESS_FINE_LOCATION", P + "ACCESS_COARSE_LOCATION")),
        Group(R.string.permission_location_background, R.string.permission_location_background_why, listOf(P + "ACCESS_BACKGROUND_LOCATION"), after = P + "ACCESS_FINE_LOCATION"),
        Group(R.string.permission_contacts, R.string.permission_contacts_why, listOf(P + "READ_CONTACTS", P + "WRITE_CONTACTS", P + "GET_ACCOUNTS")),
        Group(R.string.permission_calendar, R.string.permission_calendar_why, listOf(P + "READ_CALENDAR", P + "WRITE_CALENDAR")),
        Group(R.string.permission_phone, R.string.permission_phone_why, listOf(P + "READ_PHONE_STATE", P + "READ_PHONE_NUMBERS", P + "CALL_PHONE",
            P + "ANSWER_PHONE_CALLS", P + "ADD_VOICEMAIL", P + "USE_SIP", P + "ACCEPT_HANDOVER")),
        Group(R.string.permission_call_log, R.string.permission_call_log_why, listOf(P + "READ_CALL_LOG", P + "WRITE_CALL_LOG")),
        Group(R.string.permission_sms, R.string.permission_sms_why, listOf(P + "RECEIVE_SMS", P + "READ_SMS", P + "RECEIVE_MMS", P + "RECEIVE_WAP_PUSH")),
        if (sdk >= 31) Group(R.string.permission_nearby, R.string.permission_nearby_why,
            listOf(P + "BLUETOOTH_SCAN", P + "BLUETOOTH_CONNECT", P + "BLUETOOTH_ADVERTISE", P + "UWB_RANGING") +
                if (sdk >= 33) listOf(P + "NEARBY_WIFI_DEVICES") else emptyList()) else null,
        Group(R.string.permission_media, R.string.permission_media_why,
            (if (sdk >= 33) listOf(P + "READ_MEDIA_IMAGES", P + "READ_MEDIA_VIDEO", P + "READ_MEDIA_AUDIO") else listOf(P + "READ_EXTERNAL_STORAGE")) +
                listOf(P + "ACCESS_MEDIA_LOCATION")),
        Group(R.string.permission_body_sensors, R.string.permission_body_sensors_why, listOf(if (sdk >= 36) "android.permission.health.READ_HEART_RATE" else P + "BODY_SENSORS")),
        when {
            sdk >= 36 -> Group(R.string.permission_body_sensors_background, R.string.permission_body_sensors_background_why,
                listOf("android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"), after = "android.permission.health.READ_HEART_RATE")
            sdk >= 33 -> Group(R.string.permission_body_sensors_background, R.string.permission_body_sensors_background_why,
                listOf(P + "BODY_SENSORS_BACKGROUND"), after = P + "BODY_SENSORS")
            else -> null
        },
        Group(R.string.permission_activity, R.string.permission_activity_why, listOf(P + "ACTIVITY_RECOGNITION")),
    )

    fun pending(groups: List<Group>, granted: (String) -> Boolean): List<Group> =
        groups.filter { g -> g.perms.any { !granted(it) } && (g.after == null || granted(g.after)) }
}
