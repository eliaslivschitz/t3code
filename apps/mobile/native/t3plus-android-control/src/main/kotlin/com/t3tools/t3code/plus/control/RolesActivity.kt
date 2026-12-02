package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.role.RoleManager
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

class RolesActivity : Activity() {
    private lateinit var list: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32) }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.parseColor("#0B0E14")); addView(list) }.padForSystemBars())
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    private fun render() {
        list.removeAllViews()
        val roles = getSystemService(RoleManager::class.java)
        roleRow(roles, "Home", "Pressing Home opens T3Code+.", AndroidBridge.ROLES.getValue("home"))

        row("Permissions", "Grant runtime permissions and Android special access for T3Code+.")
        button("Permissions wizard") { startActivity(Intent(this, PermissionsActivity::class.java)) }

        row("Apps", "Open the built-in app drawer (escape hatch when T3Code+ is set as Home).")
        button("Open App Drawer") { startActivity(Intent(this, AppsActivity::class.java)) }

        row("Web Apps", "Manage offline and live-preview web apps (multi-window screens & Home shortcuts).")
        button("Manage Web Apps") { startActivity(Intent(this, WebAppsActivity::class.java)) }

        val homePage = EntryPages.stored(this, "home")
        row("Home entry page", "Home currently shows ${EntryPages.describe(homePage)}.")
        if (homePage != null) {
            button("Home: show T3Code+ instead") { EntryPages.store(this, "home", null); render() }
        }
    }

    private fun roleRow(roles: RoleManager, name: String, what: String, role: AndroidBridge.Role) {
        val held = roles.isRoleHeld(role.androidRole)
        row("$name: ${if (held) "on" else "off"}", what)
        button(if (held) "Change in Settings" else "Set as default $name") { startActivity(RoleRequestActivity.intent(this, role)) }
    }

    private fun row(title: String, body: String) {
        list.addView(TextView(this).apply { text = title; setTextColor(Color.WHITE); textSize = 16f; setPadding(0, 24, 0, 4) })
        list.addView(TextView(this).apply { text = body; setTextColor(Color.parseColor("#C9D1D9")); textSize = 13f; setTextIsSelectable(true) })
    }

    private fun button(label: String, onClick: () -> Unit) {
        list.addView(Button(this).apply { text = label; setOnClickListener { onClick() } })
    }
}
