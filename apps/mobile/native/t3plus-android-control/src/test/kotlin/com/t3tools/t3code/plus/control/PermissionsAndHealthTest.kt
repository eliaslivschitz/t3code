package com.t3tools.t3code.plus.control

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PermissionsAndHealthTest {
    private val steps = HealthTypes.PERMISSIONS.getValue("steps")
    private val background = HealthTypes.BACKGROUND

    @Test
    fun backgroundHealthReadsAreAskedOnlyWhenRequestedAndSupported() {
        assertEquals(setOf(steps), resolveRequestedPermissions(setOf(steps), backgroundAvailable = true))
        assertEquals(setOf(steps, background), resolveRequestedPermissions(setOf(steps, background), backgroundAvailable = true))
        assertEquals(setOf(steps), resolveRequestedPermissions(setOf(steps, background), backgroundAvailable = false))
    }

    @Test
    fun onlyRationaleActionsAreRationaleIntents() {
        assertTrue(isHealthRationaleIntent(Intent("androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE")))
        assertTrue(isHealthRationaleIntent(Intent("android.intent.action.VIEW_PERMISSION_USAGE")))
        assertFalse(isHealthRationaleIntent(Intent(Intent.ACTION_MAIN)))
        assertFalse(isHealthRationaleIntent(null))
    }

    @Test
    fun theRationaleLaunchExplainsAccessWithoutStartingTheWizard() {
        val intent = Intent("androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE")
        val activity = Robolectric.buildActivity(PermissionsActivity::class.java, intent).setup().get()
        val texts = texts(activity.findViewById(android.R.id.content))
        assertEquals(
            listOf(R.string.health_rationale_title, R.string.health_rationale_body, R.string.health_rationale_close).map(activity::getString),
            texts,
        )
        assertNull(shadowOf(activity).lastRequestedPermission)
        assertFalse(activity.isFinishing)
    }

    @Test
    fun theBridgeAcceptsStartIntent() {
        val request = AndroidBridge.parse("""{"id":"1","method":"startIntent","params":{}}""", emptySet())
        assertTrue(request is AndroidBridge.StartIntent)
    }

    @Test
    fun removedPermissionsAreNoLongerOffered() {
        assertFalse(SpecialAccess.all(35).any { it.name == "exactAlarms" })
        assertFalse(Permissions.runtimeGroups(35).any { "android.permission.ACTIVITY_RECOGNITION" in it.perms })
    }

    private fun texts(root: View): List<String> =
        (if (root is TextView) listOf(root.text.toString()) else emptyList()) +
            ((root as? ViewGroup)?.let { g -> (0 until g.childCount).flatMap { texts(g.getChildAt(it)) } }.orEmpty())
}
