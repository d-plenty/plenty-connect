package org.plentysoftware.connect.app

import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import org.plentysoftware.PlentyApps
import org.plentysoftware.connect.ConnectAutoJoinActivity
import org.plentysoftware.share.PlentyScanActivity
import org.plentysoftware.theme.PlentyTheme
import org.plentysoftware.ui.PlentyTopBar
import org.plentysoftware.ui.PlentyUi
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.fossify.commons.activities.BaseSimpleActivity
import org.fossify.commons.extensions.getProperBackgroundColor
import org.fossify.commons.extensions.getProperPrimaryColor
import org.fossify.commons.extensions.setNavigationBarAppearance
import org.fossify.commons.extensions.setStatusBarAppearance
import org.fossify.commons.extensions.toast

/**
 * Plenty Connect on the phone: join the household server once, then join every other Plenty app from here, sign
 * in to the web page by scanning its code, and (for admins) run the server.
 */
class MainActivity : ConnectBaseActivity() {
    private lateinit var top: PlentyTopBar
    private lateinit var list: LinearLayout
    private var hello: kotlinx.serialization.json.JsonObject? = null
    private var problem: String? = null
    private var checking = false

    /** Join once: what happened to each app, by package. */
    private val appState = LinkedHashMap<String, String>()
    private var queue = ArrayList<Pair<String, String>>() // package to its join link
    private var joinedNow = 0
    private var alreadyNow = 0

    private val joinOne = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val pkg = queue.removeFirstOrNull()?.first
        if (pkg != null) {
            val already = r.data?.getBooleanExtra(ConnectAutoJoinActivity.EXTRA_ALREADY, false) == true
            appState[pkg] = when {
                r.resultCode == RESULT_OK && already -> getString(R.string.cn_app_already).also { alreadyNow++ }
                r.resultCode == RESULT_OK -> getString(R.string.cn_app_joined).also { joinedNow++ }
                else -> getString(R.string.cn_app_failed, r.data?.getStringExtra(ConnectAutoJoinActivity.EXTRA_PROBLEM) ?: getString(R.string.cn_app_old))
            }
        }
        draw()
        nextJoin()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        top = PlentyTopBar(this)
        top.setTitle(getString(R.string.app_name))
        top.addAction(org.fossify.commons.R.drawable.plenty_ic_sync, getString(R.string.cn_refresh)) { check() }
        top.addAction(org.fossify.commons.R.drawable.ic_settings_cog_vector, getString(R.string.cn_settings)) {
            startActivity(Intent(this, ConnectSettingsActivity::class.java))
        }
        root.addView(top)
        list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(PlentyUi.dp(context, 16), PlentyUi.dp(context, 12), PlentyUi.dp(context, 16), PlentyUi.dp(context, 32))
        }
        root.addView(ScrollView(this).apply { addView(list) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        TwoStep.reset()
        // first open: the same welcome as every Plenty app (its last step is joining the server)
        org.plentysoftware.welcome.PlentyWelcome.maybeShow(this)
    }

    override fun onResume() {
        super.onResume()
        top.colour()
        val bar = PlentyTheme.shownBarColor(this)
        window.setStatusBarAppearance(bar)
        window.setNavigationBarAppearance(bar)
        window.decorView.setBackgroundColor(getProperBackgroundColor())
        draw()
        check()
    }

    private fun check() {
        if (!Api.client(this).isJoined || checking) return
        checking = true
        // the shared hello: this phone's group (so the server shows this app on the same device as the phone's other
        // Plenty apps) and which install this is (a reinstall takes over from the old one)
        org.fossify.commons.helpers.ensureBackgroundThread {
            val (out, p) = try {
                Api.client(this).hello() to null
            } catch (e: Exception) {
                null to (e.message ?: getString(R.string.cn_failed, "?"))
            }
            runOnUiThread {
                checking = false
                if (out != null) hello = out
                problem = p
                if (!isDestroyed) draw()
            }
        }
    }

    private val admin get() = hello.obj("you").obj("person").bool("admin")

    // ------------------------------------------------------------------ drawing

    private fun draw() {
        list.removeAllViews()
        val client = Api.client(this)
        if (!client.isJoined) {
            card(getString(R.string.cn_start_title), getString(R.string.cn_start_body)) {
                button(it, getString(R.string.cn_start_scan), true) { PlentyScanActivity.start(this, PlentyScanActivity.JOIN) }
                it.addView(small(getString(R.string.cn_start_no_server)))
            }
            return
        }

        // the server
        card(getString(R.string.cn_status_title, client.serverName ?: "Plenty Connect"), null) { c ->
            val you = client.personName ?: ""
            c.addView(PlentyUi.text(this, getString(R.string.cn_status_you, you) + if (admin) "  ·  " + getString(R.string.cn_status_admin) else "", 0.95f))
            val status = when {
                problem != null -> getString(R.string.cn_status_problem, problem)
                hello == null -> getString(R.string.cn_status_checking)
                else -> {
                    val people = (hello?.get("people") as? JsonArray)?.size ?: 0
                    getString(R.string.cn_status_ok_short, hello.str("version") ?: "?") + if (people > 0) " · " + resources.getQuantityString(R.plurals.cn_status_people, people, people) else ""
                }
            }
            c.addView(small(status + if (client.isEncrypted) "  ·  " + getString(R.string.cn_status_encrypted) else ""))
            val where = listOfNotNull(client.home, client.away).joinToString("\n")
            if (where.isNotEmpty()) c.addView(small(where))
        }

        // join once
        val apps = installedApps()
        // the apps on this phone that are joined already (the server's list, from hello)
        val joinedHere = hello.obj("you").list("apps").mapNotNull { it.str("app") }.toSet()
        card(getString(R.string.cn_apps_title), getString(R.string.cn_apps_body)) { c ->
            if (apps.isEmpty()) {
                c.addView(small(getString(R.string.cn_apps_none)))
                return@card
            }
            apps.forEach { (pkg, label) ->
                val row = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, PlentyUi.dp(context, 6), 0, PlentyUi.dp(context, 6))
                }
                row.addView(PlentyUi.text(this, label, 1f).apply { layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f) })
                val key = PlentyApps.id(pkg).substringAfterLast('.')
                row.addView(PlentyUi.text(this, appState[pkg] ?: getString(if (key in joinedHere) R.string.cn_app_already else R.string.cn_app_waiting), 0.85f).apply { alpha = 0.8f })
                c.addView(row)
            }
            // only the ones that aren't joined yet (joining one that is just says so)
            val waiting = apps.map { it.first }.filter { PlentyApps.id(it).substringAfterLast('.') !in joinedHere }
            if (waiting.isNotEmpty() || appState.isNotEmpty()) button(c, getString(R.string.cn_apps_join), true) { joinAll(waiting.ifEmpty { apps.map { it.first } }) }
        }

        // the web page
        card(getString(R.string.cn_web_title), getString(if (admin || hello == null) R.string.cn_web_body else R.string.cn_web_not_admin)) { c ->
            if (admin) button(c, getString(R.string.cn_web_scan), false) { PlentyScanActivity.start(this, PlentyScanActivity.SIGNIN) }
        }

        // running the server
        if (admin) {
            card(getString(R.string.cn_admin_title), getString(R.string.cn_admin_body)) { c ->
                button(c, getString(R.string.cn_admin_open), false) { startActivity(Intent(this, AdminActivity::class.java)) }
            }
        }
    }

    private fun card(title: String, body: String?, fill: (LinearLayout) -> Unit) {
        val c = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(PlentyUi.dp(context, 18), PlentyUi.dp(context, 16), PlentyUi.dp(context, 18), PlentyUi.dp(context, 16))
            PlentyUi.card(this, 20)
        }
        c.addView(PlentyUi.text(this, title, 1.15f, bold = true).apply { androidx.core.view.ViewCompat.setAccessibilityHeading(this, true) })
        if (body != null) c.addView(PlentyUi.text(this, body, 0.92f).apply { alpha = 0.85f; setPadding(0, PlentyUi.dp(context, 4), 0, PlentyUi.dp(context, 6)) })
        fill(c)
        list.addView(c, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = PlentyUi.dp(this@MainActivity, 12) })
    }

    private fun small(t: String) = PlentyUi.text(this, t, 0.85f).apply { alpha = 0.75f; setPadding(0, PlentyUi.dp(context, 4), 0, 0) }

    private fun button(holder: LinearLayout, label: String, main: Boolean, onClick: () -> Unit) {
        val fill = PlentyTheme.buttonColor(this)
        val accent = getProperPrimaryColor()
        holder.addView(TextView(this).apply {
            text = label
            gravity = Gravity.CENTER
            setTypeface(typeface, Typeface.BOLD)
            textSize = 16f
            minHeight = PlentyUi.dp(context, if (PlentyTheme.bigTouch(context)) 60 else 50)
            setTextColor(if (main) PlentyTheme.onColor(fill) else accent)
            background = if (main) PlentyUi.rounded(context, fill, 24) else PlentyUi.rounded(context, 0, 24, stroke = accent)
            isClickable = true
            isFocusable = true
            contentDescription = label
            setOnClickListener { onClick() }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = PlentyUi.dp(this@MainActivity, 10) })
    }

    // ------------------------------------------------------------------ join once

    /** The other Plenty apps on this phone (debug builds go with a debug build of this app). */
    private fun installedApps(): List<Pair<String, String>> {
        val debug = packageName.endsWith(".debug")
        return PlentyApps.SYNCING.mapNotNull { id ->
            val pkg = if (debug) "$id.debug" else id
            try {
                val info = packageManager.getApplicationInfo(pkg, 0)
                pkg to packageManager.getApplicationLabel(info).toString()
            } catch (_: PackageManager.NameNotFoundException) {
                null
            }
        }
    }

    private fun joinAll(packages: List<String>) {
        if (queue.isNotEmpty()) return
        packages.forEach { appState[it] = getString(R.string.cn_app_joining) }
        joinedNow = 0
        alreadyNow = 0
        draw()
        Api.call(this, "POST", "/api/v1/join-codes", Api.obj("apps" to JsonArray(packages.map { JsonPrimitive(PlentyApps.id(it)) }))) { out, p ->
            if (out == null) {
                packages.forEach { appState[it] = getString(R.string.cn_app_failed, p ?: "?") }
                draw()
                return@call
            }
            val codes = out.obj("codes")
            queue = ArrayList(packages.mapNotNull { pkg -> codes.str(PlentyApps.id(pkg))?.let { pkg to it } })
            nextJoin()
        }
    }

    private fun nextJoin() {
        val (pkg, link) = queue.firstOrNull() ?: run {
            if (joinedNow + alreadyNow > 0) toast(getString(R.string.cn_apps_done, joinedNow, alreadyNow))
            return
        }
        val intent = Intent(ConnectAutoJoinActivity.ACTION).setPackage(pkg)
            .putExtra(ConnectAutoJoinActivity.EXTRA_LINK, link)
            .putExtra(ConnectAutoJoinActivity.EXTRA_DEVICE_NAME, org.plentysoftware.connect.Connect.deviceName())
        try {
            joinOne.launch(intent)
        } catch (_: Exception) {
            queue.removeFirstOrNull()
            appState[pkg] = getString(R.string.cn_app_old)
            draw()
            nextJoin()
        }
    }
}

/** Every Plenty Connect screen: Fossify's base screen with Plenty Connect's name and icon. */
abstract class ConnectBaseActivity : BaseSimpleActivity() {
    override fun getAppIconIDs() = arrayListOf(R.mipmap.ic_launcher)
    override fun getAppLauncherName() = getString(R.string.app_launcher_name)
    override fun getRepositoryName() = null

    /** Whether this screen asks about two-step sign-ins while it's open (the see-through sign-in screen doesn't). */
    protected open val asksTwoStep = true

    override fun onResume() {
        super.onResume()
        if (asksTwoStep) TwoStep.resumed(this)
    }

    override fun onPause() {
        TwoStep.paused(this)
        super.onPause()
    }
}

