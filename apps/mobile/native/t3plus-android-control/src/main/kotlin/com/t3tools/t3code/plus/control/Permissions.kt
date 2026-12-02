package com.t3tools.t3code.plus.control

object Permissions {
    data class Group(val title: String, val why: String, val perms: List<String>, val after: String? = null)

    private const val P = "android.permission."

    fun runtimeGroups(sdk: Int): List<Group> = listOfNotNull(
        if (sdk >= 33) Group("Notifications", "Shows T3Code+ alerts and agent status.", listOf(P + "POST_NOTIFICATIONS")) else null,
        Group("Camera", "Lets T3Code+ scan QR codes and capture photos.", listOf(P + "CAMERA")),
        Group("Microphone", "Voice input inside T3Code+.", listOf(P + "RECORD_AUDIO")),
        Group("Location", "Lets T3Code+ integrations read device location.", listOf(P + "ACCESS_FINE_LOCATION", P + "ACCESS_COARSE_LOCATION")),
        Group("Location all the time", "Choose \"Allow all the time\".", listOf(P + "ACCESS_BACKGROUND_LOCATION"), after = P + "ACCESS_FINE_LOCATION"),
        Group("Contacts", "Read and edit contacts.", listOf(P + "READ_CONTACTS", P + "WRITE_CONTACTS", P + "GET_ACCOUNTS")),
        Group("Calendar", "Read and edit calendar events.", listOf(P + "READ_CALENDAR", P + "WRITE_CALENDAR")),
        Group("Phone", "Make and manage calls.", listOf(P + "READ_PHONE_STATE", P + "READ_PHONE_NUMBERS", P + "CALL_PHONE",
            P + "ANSWER_PHONE_CALLS", P + "ADD_VOICEMAIL", P + "USE_SIP", P + "ACCEPT_HANDOVER")),
        Group("Call log", "Read and edit the call log.", listOf(P + "READ_CALL_LOG", P + "WRITE_CALL_LOG")),
        Group("SMS", "Read text messages.", listOf(P + "RECEIVE_SMS", P + "READ_SMS", P + "RECEIVE_MMS", P + "RECEIVE_WAP_PUSH")),
        if (sdk >= 31) Group("Nearby devices", "Find and connect to Bluetooth, Wi-Fi and UWB devices.",
            listOf(P + "BLUETOOTH_SCAN", P + "BLUETOOTH_CONNECT", P + "BLUETOOTH_ADVERTISE", P + "UWB_RANGING") +
                if (sdk >= 33) listOf(P + "NEARBY_WIFI_DEVICES") else emptyList()) else null,
        Group("Photos, videos and music", "Read the phone's media.",
            (if (sdk >= 33) listOf(P + "READ_MEDIA_IMAGES", P + "READ_MEDIA_VIDEO", P + "READ_MEDIA_AUDIO") else listOf(P + "READ_EXTERNAL_STORAGE")) +
                listOf(P + "ACCESS_MEDIA_LOCATION")),
        Group("Body sensors", "Heart rate and other body sensors.", listOf(if (sdk >= 36) "android.permission.health.READ_HEART_RATE" else P + "BODY_SENSORS")),
        when {
            sdk >= 36 -> Group("Body sensors all the time", "Body sensors while T3Code+ is in the background.",
                listOf("android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"), after = "android.permission.health.READ_HEART_RATE")
            sdk >= 33 -> Group("Body sensors all the time", "Body sensors while T3Code+ is in the background.",
                listOf(P + "BODY_SENSORS_BACKGROUND"), after = P + "BODY_SENSORS")
            else -> null
        },
        Group("Physical activity", "Steps and activity recognition.", listOf(P + "ACTIVITY_RECOGNITION")),
    )

    fun pending(groups: List<Group>, granted: (String) -> Boolean): List<Group> =
        groups.filter { g -> g.perms.any { !granted(it) } && (g.after == null || granted(g.after)) }
}
