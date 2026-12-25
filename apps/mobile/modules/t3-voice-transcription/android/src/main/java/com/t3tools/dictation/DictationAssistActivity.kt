package com.t3tools.dictation

import android.annotation.TargetApi
import android.app.Activity
import android.app.KeyguardManager
import android.app.role.RoleManager
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

@TargetApi(33)
class DictationAssistActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Never use assist content, caller extras or a restored task to choose an editor.
    if (savedInstanceState == null && intent.action == Intent.ACTION_ASSIST &&
      getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true &&
      getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false &&
      !DictationService.startFromAssist()) {
      Toast.makeText(this, DictationStrings.t3_dictation_choose, Toast.LENGTH_LONG).show()
    }
    finish()
  }
}
