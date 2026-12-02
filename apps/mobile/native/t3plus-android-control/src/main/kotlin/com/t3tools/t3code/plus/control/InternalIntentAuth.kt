package com.t3tools.t3code.plus.control

import android.content.Intent
import java.util.UUID

object InternalIntentAuth {
    const val EXTRA_INTERNAL_TOKEN = "com.t3tools.t3code.plus.control.INTERNAL_TOKEN"
    private val processToken: String = UUID.randomUUID().toString()

    fun stamp(intent: Intent): Intent = intent.putExtra(EXTRA_INTERNAL_TOKEN, processToken)

    fun verify(intent: Intent?): Boolean =
        isInternalCall(intent?.getStringExtra(EXTRA_INTERNAL_TOKEN), processToken)

    private fun isInternalCall(intentToken: String?, expectedToken: String): Boolean =
        !intentToken.isNullOrEmpty() && intentToken == expectedToken
}
