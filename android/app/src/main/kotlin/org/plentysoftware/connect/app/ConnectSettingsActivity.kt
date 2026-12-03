package org.plentysoftware.connect.app

import android.content.Intent
import android.os.Bundle
import org.plentysoftware.settings.ConnectPage
import org.plentysoftware.settings.PlentySettingsScreen
import org.plentysoftware.settings.SettingsPage
import org.plentysoftware.settings.SettingsRow
import org.plentysoftware.settings.SettingsSection
import org.plentysoftware.settings.SharedPages

/** Plenty Connect's settings: the same layout, names and defaults as every Plenty app. */
class ConnectSettingsActivity : ConnectBaseActivity() {
    private lateinit var screen: PlentySettingsScreen

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        screen = PlentySettingsScreen(this, ::page) { row -> if (SharedPages.changesLook(row, this)) recreate() }
        screen.onCreate()
    }

    override fun onResume() {
        super.onResume()
        screen.onResume()
    }

    private fun s(id: Int) = getString(id)

    private fun page(id: String): SettingsPage? = when (id) {
        PlentySettingsScreen.MAIN -> main()
        ABOUT -> about()
        ConnectPage.ID -> ConnectPage.page(activity = this, kinds = emptyList(), syncNow = {}, redraw = { screen.draw() })
        else -> SharedPages.shared(this, id) { screen.draw() }
    }

    private fun main(): SettingsPage {
        SharedPages.issuesUrl = "$REPO/issues"
        SharedPages.usesHomeAssistant = false
        return SharedPages.main(
            context = this,
            icon = org.fossify.commons.R.drawable.plenty_ic_sync,
            description = s(R.string.cn_settings_desc),
            appSections = listOf(
                SettingsSection(
                    s(R.string.cn_app_label), listOf(
                        SettingsRow.Action(s(R.string.cn_admin), s(R.string.cn_admin_desc), icon = org.fossify.commons.R.drawable.plenty_ic_home, visible = { Api.client(this).isJoined }) {
                            startActivity(Intent(it, AdminActivity::class.java))
                        },
                    )
                ),
            ),
            bin = false,
            moveData = false,
            // the Plenty Connect app shows no notifications
            notifications = false,
            helpUrl = "$REPO#readme",
            aboutPage = ABOUT,
        )
    }

    private fun about() = SettingsPage(
        ABOUT, s(R.string.cn_about), org.fossify.commons.R.drawable.plenty_ic_about, s(R.string.cn_about_desc), listOf(
            SettingsSection(
                null, listOf(
                    SettingsRow.Action(s(R.string.cn_version), value = { BuildConfig.VERSION_NAME }) {},
                    SettingsRow.Action(s(R.string.cn_licence), value = { s(R.string.cn_licence_value) }) { SharedPages.openLink(it, "$REPO/blob/main/LICENSE") },
                    SettingsRow.Action(s(R.string.cn_source), value = { REPO.removePrefix("https://") }) { SharedPages.openLink(it, REPO) },
                )
            ),
            SettingsSection(null, listOf(SettingsRow.Note(s(R.string.cn_privacy_note)))),
        )
    )

    companion object {
        const val ABOUT = "about"
        const val REPO = "https://github.com/plentysoftware/plenty-connect"
    }
}
