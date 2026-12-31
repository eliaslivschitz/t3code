package com.t3tools.assistant

import android.annotation.TargetApi
import android.app.Activity
import android.app.KeyguardManager
import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import expo.modules.t3voicetranscription.R

/** The assistant over the app in use. The call itself belongs to JavaScript, as it does in T3. */
class AssistantActivity : ReactActivity() {
  private val main = Handler(Looper.getMainLooper())
  private val leave = Runnable { finishAndRemoveTask() }
  /** A restored window would show an old session, and a locked phone shows none. */
  private var dropped = false
  private var left = false
  /** A press that JavaScript has not answered yet. */
  @Volatile private var press: Long? = null

  override fun getMainComponentName() = "T3Assistant"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : ReactActivityDelegate(this, mainComponentName) {
      override fun getMainComponentName() = if (dropped) null else super.getMainComponentName()
    }

  override fun onCreate(savedInstanceState: Bundle?) {
    dropped = savedInstanceState != null || isPhoneLocked()
    val given = AssistPress.take(intent.getStringExtra(AssistPress.ID))
    super.onCreate(null)
    if (dropped) return finishAndRemoveTask()
    press = given
    current = this
    // React Native sends Back to JavaScript only for apps that target Android 16, on Android 16.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        isEnabled = false
        @Suppress("DEPRECATION")
        onBackPressed()
        isEnabled = true
      }
    })
  }

  override fun invokeDefaultOnBackPressed() = finishAndRemoveTask()

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    press = AssistPress.take(intent.getStringExtra(AssistPress.ID)) ?: return
    again?.invoke()
  }

  override fun onStart() {
    super.onStart()
    main.removeCallbacks(leave)
  }

  override fun onResume() {
    super.onResume()
    left = false
  }

  /** The user went somewhere else. Android does not call it when the phone folds. */
  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    left = true
  }

  override fun onStop() {
    super.onStop()
    // Folding the phone stops the window for a moment. The call ends with the window, so with the leaving.
    if (left || isPhoneLocked()) leave.run() else main.postDelayed(leave, FOLD_MS)
  }

  override fun onDestroy() {
    main.removeCallbacks(leave)
    if (current === this) current = null
    super.onDestroy()
  }

  companion object {
    private const val FOLD_MS = 2000L
    @Volatile private var current: AssistantActivity? = null

    /** A further press while the window is open. JavaScript reads it with takePress. */
    internal var again: (() -> Unit)? = null

    /** With a press the window listens at once. Without one it waits for a tap. */
    internal fun intent(context: Context, press: Long?): Intent =
      Intent(context, AssistantActivity::class.java)
        .apply { if (press != null) putExtra(AssistPress.ID, AssistPress.pass(press)) }

    /** When the user pressed the button, on JavaScript's clock. Each press is given once. */
    internal fun takePress(): Double? {
      val window = current ?: return null
      val at = window.press ?: return null
      window.press = null
      if (window.isPhoneLocked()) return null
      return (System.currentTimeMillis() - (SystemClock.elapsedRealtime() - at)).toDouble()
    }

    /** Closes the session. A link opens in this app first, never in another T3 on the phone. */
    internal fun close(context: Context, link: String?) {
      if (link != null) {
        val open = if (link.isEmpty()) context.packageManager.getLaunchIntentForPackage(context.packageName)
        else Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName)
        open?.let { (current ?: context).startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
      }
      current?.finishAndRemoveTask()
    }
  }
}

/** Shows only Android's own unlock screen. The press is answered after it, once the phone is as it was. */
@TargetApi(31)
class AssistantUnlockActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private val leave = Runnable { finishAndRemoveTask() }
  private var asked = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState != null) return finishAndRemoveTask()
    main.postDelayed(leave, AssistPress.LIMIT_MS)
  }

  /** Pressed again while it waits: that press counts, and Android asks again. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    asked = false
    main.removeCallbacks(leave)
    main.postDelayed(leave, AssistPress.LIMIT_MS)
  }

  override fun onResume() {
    super.onResume()
    if (asked || isFinishing) return
    asked = true
    // A fingerprint can open the phone before this window is up.
    if (!isPhoneLocked()) return unlocked()
    Toast.makeText(this, R.string.t3_assistant_unlock, Toast.LENGTH_LONG).show()
    getSystemService(KeyguardManager::class.java).requestDismissKeyguard(
      this,
      object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() = unlocked()

        override fun onDismissCancelled() = finishAndRemoveTask()

        // Android also answers this when there is nothing left to unlock.
        override fun onDismissError() = unlocked()
      },
    )
  }

  override fun onStop() {
    super.onStop()
    // The screen went off. Nothing of this may wait on the lock screen for a later unlock.
    if (asked && getSystemService(PowerManager::class.java)?.isInteractive == false) leave.run()
  }

  override fun onDestroy() {
    main.removeCallbacks(leave)
    super.onDestroy()
  }

  private fun unlocked() {
    if (isFinishing) return
    val press = if (isPhoneLocked()) null else AssistPress.take(intent.getStringExtra(AssistPress.ID))
    finishAndRemoveTask()
    // Not at once: the text field and its keyboard come back only after this window has gone.
    if (press != null) main.postDelayed({ AssistantService.answerAgain(press) }, SETTLE_MS)
  }

  companion object {
    private const val SETTLE_MS = 600L

    internal fun intent(context: Context, press: Long): Intent =
      Intent(context, AssistantUnlockActivity::class.java).putExtra(AssistPress.ID, AssistPress.pass(press))
  }
}

/** Windows that come and go by themselves. Closing one is not the user closing T3. */
internal fun isAssistantWindow(task: Intent?): Boolean = when (task?.component?.className) {
  AssistantActivity::class.java.name, AssistantUnlockActivity::class.java.name, AssistIntentActivity::class.java.name -> true
  else -> false
}

/** Android has no dialog that asks for this role. The user picks the assistant in system settings. */
internal object DefaultAssistant {
  fun state(context: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return "unsupported"
    val roles = context.getSystemService(RoleManager::class.java)
    return when {
      roles?.isRoleAvailable(RoleManager.ROLE_ASSISTANT) != true -> "unsupported"
      roles.isRoleHeld(RoleManager.ROLE_ASSISTANT) -> "chosen"
      else -> "other"
    }
  }

  fun openSettings(context: Context): Boolean =
    listOf(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS).any { action ->
      try {
        context.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
      } catch (_: ActivityNotFoundException) {
        false
      }
    }
}
