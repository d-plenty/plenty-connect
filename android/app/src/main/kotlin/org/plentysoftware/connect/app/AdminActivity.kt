package org.plentysoftware.connect.app

import android.app.Activity
import android.os.Bundle
import android.text.format.DateUtils
import android.text.format.Formatter
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.activity.result.contract.ActivityResultContracts
import org.plentysoftware.settings.PlentySettingsScreen
import org.plentysoftware.settings.SettingsPage
import org.plentysoftware.settings.SettingsRow
import org.plentysoftware.settings.SettingsSection
import org.plentysoftware.settings.SharedPages
import org.plentysoftware.share.SendOnce
import org.plentysoftware.ui.PlentyDialogs
import org.plentysoftware.ui.PlentyUi
import org.plentysoftware.ui.ask
import org.plentysoftware.ui.choose
import org.plentysoftware.ui.showPlenty
import kotlinx.serialization.json.JsonObject
import org.fossify.commons.extensions.toast
import org.fossify.commons.helpers.ensureBackgroundThread
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Running the server from the phone: everything the web page does, for admins. The pages are the same Plenty
 * settings pages as everywhere else; what's on them comes from the server (the web page's own routes, signed by
 * this phone), and every change goes straight back to it.
 */
class AdminActivity : ConnectBaseActivity() {
    private lateinit var screen: PlentySettingsScreen
    private val data = HashMap<String, JsonObject>()
    private val loading = HashSet<String>()
    private val problems = HashMap<String, String>()
    private var pendingDownload: ByteArray? = null
    /** Whose data Download gets: a person's id, or null for everyone. */
    private var downloadWho: String? = null
    private var whoPicked = false

    private val pickMap = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) uploadMap(uri) }

    private val saveFile = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val bytes = pendingDownload
        pendingDownload = null
        if (uri != null && bytes != null) {
            ensureBackgroundThread {
                val ok = try {
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) } != null
                } catch (_: Exception) {
                    false
                }
                runOnUiThread { toast(if (ok) getString(R.string.cn_download_saved) else getString(R.string.cn_failed, "?")) }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        screen = PlentySettingsScreen(this, ::page) { row -> if (SharedPages.changesLook(row, this)) recreate() }
        screen.onCreate()
    }

    override fun onResume() {
        super.onResume()
        // fresh from the server each time a page is shown
        data.clear()
        problems.clear()
        screen.onResume()
    }

    private fun s(id: Int) = getString(id)
    private fun s(id: Int, vararg a: Any) = getString(id, *a)

    // ------------------------------------------------------------------ loading

    /** The server's answer for [key] (a GET path), loading it first if need be (the page redraws when it comes). */
    private fun get(key: String): JsonObject? {
        data[key]?.let { return it }
        if (key !in loading && key !in problems) {
            loading.add(key)
            Api.call(this, "GET", key) { out, p ->
                loading.remove(key)
                if (out != null) data[key] = out else problems[key] = p ?: "?"
                screen.draw()
            }
        }
        return null
    }

    /** A change: sends it, then reloads what it touched and redraws. */
    private fun change(method: String, path: String, body: JsonObject? = null, reload: List<String> = listOf(OVERVIEW), then: (JsonObject) -> Unit = {}) {
        Api.call(this, method, path, body) { out, p ->
            if (out == null) {
                PlentyDialogs.show(this, s(R.string.cn_admin), s(R.string.cn_failed, p ?: "?"), s(org.fossify.commons.R.string.ok), {})
            } else {
                then(out)
            }
            reload.forEach { data.remove(it); problems.remove(it) }
            screen.draw()
        }
    }

    /** A note while a page waits for the server, or what went wrong. */
    private fun waiting(key: String): List<SettingsSection> =
        listOf(SettingsSection(null, listOf(SettingsRow.Note(problems[key]?.let { s(R.string.cn_failed, it) } ?: s(R.string.cn_loading)))))

    private fun ago(ms: Long?): String = if (ms == null || ms <= 0) s(R.string.cn_never)
    else DateUtils.getRelativeTimeSpanString(ms, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()

    // ------------------------------------------------------------------ pages

    private fun page(id: String): SettingsPage? = when {
        id == PlentySettingsScreen.MAIN -> main()
        id == PEOPLE -> people()
        id.startsWith(PERSON) -> person(id.removePrefix(PERSON))
        id == BIN -> bin()
        id.startsWith(BIN_PERSON) -> binPerson(id.removePrefix(BIN_PERSON))
        id == PHONES -> phones()
        id.startsWith(PHONE) -> phone(id.removePrefix(PHONE))
        id.startsWith(HOUSE) -> house(id.removePrefix(HOUSE))
        id.startsWith(ITEM) -> item(id.removePrefix(ITEM))
        id == HA -> ha()
        id == LINKS -> links()
        id.startsWith(LINK) -> link(id.removePrefix(LINK))
        id == BACKUPS -> backups()
        id == DELETED -> deleted()
        id == MAPS -> maps()
        id == ADDRESSES -> addresses()
        id == DOWNLOAD -> download(id)
        id.startsWith("$DOWNLOAD:") -> {
            if (!whoPicked) downloadWho = id.removePrefix("$DOWNLOAD:")
            whoPicked = true
            download(id)
        }
        else -> null
    }

    private fun main(): SettingsPage {
        val o = get(OVERVIEW)
        val sections = if (o == null) waiting(OVERVIEW) else listOf(
            SettingsSection(
                s(R.string.cn_people_label), listOf(
                    SettingsRow.Page(s(R.string.cn_people), org.fossify.commons.R.drawable.plenty_ic_person, PEOPLE, summary = { o.list("people").size.toString() }),
                    SettingsRow.Page(s(R.string.cn_phones), org.fossify.commons.R.drawable.plenty_ic_call, PHONES, summary = { o.list("users").sumOf { it.list("devices").size }.toString() }),
                    SettingsRow.Action(s(R.string.cn_add_phone), s(R.string.cn_add_phone_info), icon = org.fossify.commons.R.drawable.plenty_ic_send) { addPhone(null) },
                )
            ),
            SettingsSection(
                s(R.string.cn_household_label), listOf(
                    SettingsRow.Page(s(R.string.cn_house_calendars), org.fossify.commons.R.drawable.plenty_ic_home, HOUSE + "calendars"),
                    SettingsRow.Page(s(R.string.cn_house_notes), org.fossify.commons.R.drawable.plenty_ic_home, HOUSE + "notes"),
                    SettingsRow.Page(s(R.string.cn_house_lists), org.fossify.commons.R.drawable.plenty_ic_home, HOUSE + "todo"),
                    SettingsRow.Page(s(R.string.cn_house_contacts), org.fossify.commons.R.drawable.plenty_ic_person, HOUSE + "contacts"),
                )
            ),
            SettingsSection(
                s(R.string.cn_server_things), listOf(
                    SettingsRow.Page(s(R.string.cn_ha), org.fossify.commons.R.drawable.plenty_ic_home, HA),
                    SettingsRow.Page(s(R.string.cn_links), org.fossify.commons.R.drawable.plenty_ic_globe, LINKS),
                    SettingsRow.Page(s(R.string.cn_deleted), org.fossify.commons.R.drawable.plenty_ic_bin, DELETED),
                    SettingsRow.Page(s(R.string.cn_backups), org.fossify.commons.R.drawable.plenty_ic_backup, BACKUPS),
                    SettingsRow.Page(s(R.string.cn_maps), org.fossify.commons.R.drawable.plenty_ic_globe, MAPS),
                    SettingsRow.Page(s(R.string.cn_download), org.fossify.commons.R.drawable.plenty_ic_data, DOWNLOAD),
                )
            ),
            SettingsSection(
                s(R.string.cn_server_label), listOf(updateRow()),
            ),
            twoStepSection(o),
            SettingsSection(
                s(R.string.cn_addresses), listOf(
                    SettingsRow.Page(s(R.string.cn_addresses), org.fossify.commons.R.drawable.plenty_ic_sync, ADDRESSES),
                    SettingsRow.Action(s(R.string.cn_your_pass), s(R.string.cn_your_pass_info), icon = org.fossify.commons.R.drawable.plenty_ic_key) { a ->
                        PlentyDialogs.ask(a, s(R.string.cn_your_pass), s(R.string.cn_set_pass_hint), password = true, note = s(R.string.cn_set_pass_info)) { pass ->
                            change("POST", "/api/v1/web/passphrase", Api.obj("passphrase" to pass)) { toast(s(R.string.cn_done)) }
                        }
                    },
                )
            ),
        )
        return SettingsPage(PlentySettingsScreen.MAIN, o.str("house") ?: s(R.string.cn_admin), org.fossify.commons.R.drawable.plenty_ic_home, s(R.string.cn_admin_desc), sections)
    }

    /** Two-step sign-in for the web page (servers 0.13 and newer say how it's set in the overview). */
    private fun twoStepSection(o: JsonObject): SettingsSection {
        val ts = o.obj("twoStep") ?: return SettingsSection(s(R.string.cn_ts_section), listOf(SettingsRow.Note(s(R.string.cn_ts_old_server))))
        val path = "/api/v1/web/two-step"
        val without = (ts["adminsWithout"] as? kotlinx.serialization.json.JsonArray)?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content } ?: emptyList()
        val on = ts.bool("on")
        return SettingsSection(s(R.string.cn_ts_section), listOfNotNull(
            SettingsRow.Toggle(s(R.string.cn_ts_setting), s(R.string.cn_ts_setting_info), get = { ts.bool("on") }, set = { want ->
                change("PUT", path, Api.obj("on" to want, "away" to true))
            }),
            if (on) SettingsRow.Toggle(s(R.string.cn_ts_away), s(R.string.cn_ts_away_info), get = { ts.bool("away") }, set = { want ->
                change("PUT", path, Api.obj("away" to want))
            }) else null,
            if (on) SettingsRow.Toggle(s(R.string.cn_ts_home), s(R.string.cn_ts_home_info), get = { ts.bool("home") }, set = { want ->
                change("PUT", path, Api.obj("home" to want))
            }) else null,
            if (on && without.isNotEmpty()) SettingsRow.Note(s(R.string.cn_ts_without, without.joinToString(", "))) else null,
        ))
    }

    // ---- people
    private fun people(): SettingsPage {
        val o = get(OVERVIEW)
        val sections = if (o == null) waiting(OVERVIEW) else {
            val me = o.obj("me").str("id")
            val users = o.list("users").associateBy { it.str("id") }
            listOf(
                SettingsSection(null, o.list("people").map { p ->
                    val id = p.str("id") ?: ""
                    val count = users[id].list("devices").size
                    SettingsRow.Page(
                        (p.str("name") ?: "?") + if (id == me) " (you)" else "",
                        org.fossify.commons.R.drawable.plenty_ic_person, PERSON + id,
                        summary = { listOfNotNull(if (p.bool("admin")) s(R.string.cn_admin_yes) else null, resources.getQuantityString(R.plurals.cn_devices_count, count, count)).joinToString(" · ") },
                    )
                }),
                SettingsSection(null, listOf(
                    SettingsRow.Action(s(R.string.cn_add_person), icon = org.fossify.commons.R.drawable.plenty_ic_person) { a ->
                        PlentyDialogs.ask(a, s(R.string.cn_add_person), s(R.string.cn_add_person_hint)) { name ->
                            change("POST", "/api/v1/web/people", Api.obj("name" to name))
                        }
                    },
                    SettingsRow.Page(s(R.string.cn_bin), org.fossify.commons.R.drawable.plenty_ic_bin, BIN,
                        summary = { o.list("removed").size.takeIf { it > 0 }?.toString() }),
                )),
            )
        }
        return SettingsPage(PEOPLE, s(R.string.cn_people), org.fossify.commons.R.drawable.plenty_ic_person, s(R.string.cn_people_desc), sections)
    }

    private fun person(id: String): SettingsPage {
        val o = get(OVERVIEW)
        val p = o.list("people").firstOrNull { it.str("id") == id }
        val name = p.str("name") ?: "?"
        val isMe = o.obj("me").str("id") == id
        val sections = if (o == null) waiting(OVERVIEW) else if (p == null) listOf(SettingsSection(null, listOf(SettingsRow.Note(s(R.string.cn_failed, "?"))))) else listOf(
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_rename), value = { name }) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_rename), s(R.string.cn_name_hint), initial = name) { n ->
                        change("PATCH", "/api/v1/web/people/$id", Api.obj("name" to n))
                    }
                },
                SettingsRow.Toggle(s(R.string.cn_is_admin), s(R.string.cn_is_admin_info), get = { p.bool("admin") }, set = { on ->
                    if (on) {
                        PlentyDialogs.show(this, s(R.string.cn_is_admin), s(R.string.cn_make_admin_sure, name), s(R.string.cn_is_admin), {
                            change("PATCH", "/api/v1/web/people/$id", Api.obj("admin" to true))
                        }, s(org.fossify.commons.R.string.cancel), { screen.draw() })
                    } else {
                        change("PATCH", "/api/v1/web/people/$id", Api.obj("admin" to false))
                    }
                }, visible = { !isMe }),
                SettingsRow.Action(s(R.string.cn_set_pass), s(R.string.cn_set_pass_info),
                    value = { s(if (p.bool("hasPassphrase")) R.string.cn_pass_set else R.string.cn_pass_not_set) },
                    visible = { p.bool("admin") && !isMe }) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_set_pass), s(R.string.cn_set_pass_hint), password = true, note = s(R.string.cn_set_pass_info)) { pass ->
                        change("PATCH", "/api/v1/web/people/$id", Api.obj("passphrase" to pass)) { toast(s(R.string.cn_done)) }
                    }
                },
                SettingsRow.Action(s(R.string.cn_add_phone_for, name), s(R.string.cn_add_phone_info)) { addPhone(id) },
                SettingsRow.Action(s(R.string.cn_download_theirs), icon = org.fossify.commons.R.drawable.plenty_ic_data) { a ->
                    PlentySettingsScreen.open(a, AdminActivity::class.java, "$DOWNLOAD:$id")
                },
            )),
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_remove_person), s(R.string.cn_remove_person_info), danger = true, visible = { !isMe }) { a ->
                    removePerson(a, id, name)
                },
            )),
            SettingsSection(s(R.string.cn_their_phones), o.list("users").firstOrNull { it.str("id") == id }.list("devices").map { d ->
                SettingsRow.Page(d.str("name") ?: "?", org.fossify.commons.R.drawable.plenty_ic_call, PHONE + (d.str("id") ?: ""),
                    summary = { d.list("apps").mapNotNull { appName(it.str("app")) }.joinToString(", ") + " · " + ago(d.long("synced")) })
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
        )
        return SettingsPage(PERSON + id, name, org.fossify.commons.R.drawable.plenty_ic_person, s(R.string.cn_person_desc), sections)
    }

    /** Taking someone off: keep their data, or have it deleted in 30 days (with a last warning). Either way, to the recycle bin. */
    private fun removePerson(a: android.app.Activity, id: String, name: String) {
        PlentyDialogs.choose(a, s(R.string.cn_remove_person_title, name), s(R.string.cn_remove_person_sure, name), listOf(
            org.plentysoftware.ui.PlentyChoice(s(R.string.cn_remove_keep), s(R.string.cn_remove_keep_info)) {
                change("DELETE", "/api/v1/web/people/$id?data=keep") { finishPage() }
            },
            org.plentysoftware.ui.PlentyChoice(s(R.string.cn_remove_delete), s(R.string.cn_remove_delete_info), danger = true) {
                PlentyDialogs.show(a, s(R.string.cn_are_you_sure), s(R.string.cn_remove_delete_sure, name), s(R.string.cn_remove_delete), {
                    change("DELETE", "/api/v1/web/people/$id?data=delete") { finishPage() }
                }, s(org.fossify.commons.R.string.cancel))
            },
        ))
    }

    /** The recycle bin: people who left or were removed, with their data kept or waiting to be deleted. */
    private fun bin(): SettingsPage {
        val o = get(OVERVIEW)
        val removed = o.list("removed")
        val sections = if (o == null) waiting(OVERVIEW) else listOf(
            SettingsSection(null, removed.map { p ->
                val pid = p.str("id") ?: ""
                val pname = p.str("name") ?: "?"
                val at = p.long("deleteAt")
                SettingsRow.Page(pname, org.fossify.commons.R.drawable.plenty_ic_person, BIN_PERSON + pid,
                    summary = { if (at != null && at > 0) s(R.string.cn_bin_deleted_on, android.text.format.DateFormat.getMediumDateFormat(this).format(java.util.Date(at))) else s(R.string.cn_bin_kept) })
            }.ifEmpty { listOf(SettingsRow.Note(s(R.string.cn_bin_empty))) }),
            SettingsSection(null, listOf(SettingsRow.Note(s(R.string.cn_bin_note)))),
        )
        return SettingsPage(BIN, s(R.string.cn_bin), org.fossify.commons.R.drawable.plenty_ic_bin, s(R.string.cn_bin_desc), sections)
    }

    private fun binPerson(id: String): SettingsPage {
        val o = get(OVERVIEW)
        val p = o.list("removed").firstOrNull { it.str("id") == id }
        val name = p.str("name") ?: "?"
        val at = p.long("deleteAt")?.takeIf { it > 0 }
        val reload = listOf(OVERVIEW)
        val sections = if (o == null) waiting(OVERVIEW) else if (p == null) listOf(SettingsSection(null, listOf(SettingsRow.Note(s(R.string.cn_bin_empty))))) else listOf(
            SettingsSection(null, listOf(
                SettingsRow.Note(if (at != null) s(R.string.cn_bin_deleted_on, android.text.format.DateFormat.getMediumDateFormat(this).format(java.util.Date(at))) else s(R.string.cn_bin_kept)),
                SettingsRow.Action(s(R.string.cn_download_theirs), icon = org.fossify.commons.R.drawable.plenty_ic_data) { a ->
                    PlentySettingsScreen.open(a, AdminActivity::class.java, "$DOWNLOAD:$id")
                },
                SettingsRow.Action(s(R.string.cn_bin_back), s(R.string.cn_bin_back_info)) { a ->
                    PlentyDialogs.show(a, s(R.string.cn_bin_back), s(R.string.cn_bin_back_sure, name), s(R.string.cn_bin_back), {
                        change("POST", "/api/v1/web/people/$id/back", reload = reload) { finishPage(); addPhone(id) }
                    }, s(org.fossify.commons.R.string.cancel))
                },
                if (at != null) SettingsRow.Action(s(R.string.cn_bin_keep)) { _ ->
                    change("POST", "/api/v1/web/people/$id/keep", reload = reload)
                } else SettingsRow.Action(s(R.string.cn_bin_delete_later)) { a ->
                    PlentyDialogs.show(a, s(R.string.cn_bin_delete_later), s(R.string.cn_bin_delete_later_sure, name), s(R.string.cn_bin_delete_later), {
                        change("POST", "/api/v1/web/people/$id/delete-later", reload = reload)
                    }, s(org.fossify.commons.R.string.cancel))
                },
            )),
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_bin_delete_now), danger = true) { a ->
                    PlentyDialogs.show(a, s(R.string.cn_are_you_sure), s(R.string.cn_bin_delete_now_sure, name), s(R.string.cn_bin_delete_now), {
                        change("DELETE", "/api/v1/web/people/$id?now=1", reload = reload) { finishPage() }
                    }, s(org.fossify.commons.R.string.cancel))
                },
            )),
        )
        return SettingsPage(BIN_PERSON + id, name, org.fossify.commons.R.drawable.plenty_ic_person, s(R.string.cn_bin_person_desc), sections)
    }

    // ---- phones
    private fun phones(): SettingsPage {
        val o = get(OVERVIEW)
        val sections = if (o == null) waiting(OVERVIEW) else {
            listOf(
                SettingsSection(null, o.list("users").flatMap { u -> u.list("devices").map { u to it } }.map { (u, d) ->
                    SettingsRow.Page(d.str("name") ?: "?", org.fossify.commons.R.drawable.plenty_ic_call, PHONE + (d.str("id") ?: ""),
                        summary = { (u.str("name") ?: "") + " · " + d.list("apps").mapNotNull { appName(it.str("app")) }.joinToString(", ") })
                }.ifEmpty { listOf(SettingsRow.Note("—")) }),
                SettingsSection(null, listOf(SettingsRow.Action(s(R.string.cn_add_phone), s(R.string.cn_add_phone_info), icon = org.fossify.commons.R.drawable.plenty_ic_send) { addPhone(null) })),
            )
        }
        return SettingsPage(PHONES, s(R.string.cn_phones), org.fossify.commons.R.drawable.plenty_ic_call, s(R.string.cn_phones_desc), sections)
    }

    private fun phone(id: String): SettingsPage {
        val o = get(OVERVIEW)
        val d = o.list("users").flatMap { it.list("devices") }.firstOrNull { it.str("id") == id }
        val name = d.str("name") ?: "?"
        // the phone you're holding (the server says, by any of its apps): not offered for removing
        val mine = d.bool("here") || d.list("apps").any { it.str("device") == Api.client(this).deviceId }
        val sections = if (o == null) waiting(OVERVIEW) else if (d == null) listOf(SettingsSection(null, listOf(SettingsRow.Note(s(R.string.cn_failed, "?"))))) else listOf(
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_last_seen), value = { ago(d.long("seen")) }) {},
                SettingsRow.Action(s(R.string.cn_rename), value = { name }) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_rename), s(R.string.cn_name_hint), initial = name) { n ->
                        change("PATCH", "/api/v1/web/devices/$id", Api.obj("name" to n))
                    }
                },
                SettingsRow.Action(s(R.string.cn_remove_phone), danger = true, visible = { !mine }) { a ->
                    PlentyDialogs.show(a, s(R.string.cn_remove_phone), s(R.string.cn_remove_phone_sure, name), s(R.string.cn_remove_phone), {
                        change("DELETE", "/api/v1/web/devices/$id") { finishPage() }
                    }, s(org.fossify.commons.R.string.cancel))
                },
            )),
            SettingsSection(s(R.string.cn_apps_on_it), d.list("apps").map { a ->
                SettingsRow.Note(s(R.string.cn_app_synced, appName(a.str("app")) ?: "?", a.str("version") ?: "", ago(a.long("synced"))))
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
        )
        return SettingsPage(PHONE + id, name, org.fossify.commons.R.drawable.plenty_ic_call, s(R.string.cn_phone_desc), sections)
    }

    private fun finishPage() {
        if (intent.getStringExtra(PlentySettingsScreen.EXTRA_PAGE) != null) finish()
    }

    /** Shows a join QR code for [person] (or someone new), the same as the web page's Add a phone. */
    private fun addPhone(person: String?) {
        val o = get(OVERVIEW)
        if (person == null && o != null) {
            val people = o.list("people")
            val names = (people.map { it.str("name") ?: "?" } + s(R.string.cn_someone_new)).toTypedArray()
            androidx.appcompat.app.AlertDialog.Builder(this).setTitle(s(R.string.cn_add_phone_who))
                .setItems(names) { _, i -> invite(people.getOrNull(i)?.str("id")) }
                .setNegativeButton(org.fossify.commons.R.string.cancel, null)
                .showPlenty(this@AdminActivity)
            return
        }
        invite(person)
    }

    private fun invite(person: String?) {
        change("POST", "/api/v1/web/invite", Api.obj("person" to person), reload = emptyList()) { out ->
            val link = out.str("link") ?: return@change
            val size = PlentyUi.dp(this, 260)
            val qr = SendOnce.qr(link, size) ?: return@change
            val box = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(PlentyUi.dp(context, 24), PlentyUi.dp(context, 8), PlentyUi.dp(context, 24), 0)
                addView(ImageView(context).apply {
                    setImageBitmap(qr)
                    contentDescription = s(R.string.cn_qr_title)
                    adjustViewBounds = true
                }, LinearLayout.LayoutParams(size, size).apply { gravity = android.view.Gravity.CENTER_HORIZONTAL })
                addView(PlentyUi.text(context, s(R.string.cn_qr_body), 0.9f).apply { setPadding(0, PlentyUi.dp(context, 12), 0, 0) })
            }
            androidx.appcompat.app.AlertDialog.Builder(this).setTitle(s(R.string.cn_qr_title)).setView(box)
                .setPositiveButton(R.string.cn_done) { _, _ -> data.remove(OVERVIEW); screen.draw() }
                .showPlenty(this@AdminActivity)
        }
    }

    // ---- Home Assistant
    private fun ha(): SettingsPage {
        val h = get(HA_PATH)
        val sections = when {
            h == null -> waiting(HA_PATH)
            !h.bool("connected") -> listOf(SettingsSection(null, listOf(
                SettingsRow.Note(s(R.string.cn_ha_desc)),
                SettingsRow.Action(s(R.string.cn_ha_connect), icon = org.fossify.commons.R.drawable.plenty_ic_home) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_ha_connect), s(R.string.cn_ha_url_hint), initial = "http://homeassistant.local:8123") { url ->
                        PlentyDialogs.ask(a, s(R.string.cn_ha_connect), s(R.string.cn_ha_token_hint), password = true, note = s(R.string.cn_ha_token_note)) { token ->
                            change("PUT", HA_PATH, Api.obj("url" to url, "token" to token, "auto" to true), reload = listOf(HA_PATH))
                        }
                    }
                },
            )))
            else -> listOf(
                SettingsSection(null, listOf(
                    SettingsRow.Note(h.str("error") ?: (h.str("url") + " · " + ago(h.long("lastOk")))),
                    SettingsRow.Action(s(R.string.cn_ha_sync), icon = org.fossify.commons.R.drawable.plenty_ic_sync) {
                        change("POST", "$HA_PATH/sync", reload = listOf(HA_PATH)) { toast(s(R.string.cn_done)) }
                    },
                )),
                haAccess(h),
                SettingsSection(s(R.string.cn_ha_lists), listOf<SettingsRow>(
                    SettingsRow.Toggle(s(R.string.cn_ha_auto), s(R.string.cn_ha_auto_info), get = { h.bool("auto") }, set = { on ->
                        change("PATCH", HA_PATH, Api.obj("auto" to on), reload = listOf(HA_PATH))
                    }),
                ) + h.list("lists").map { l ->
                    val e = l.str("entity") ?: ""
                    SettingsRow.Toggle(l.str("name") ?: e, e, get = { l.bool("on") }, set = { on ->
                        change("PATCH", HA_PATH, Api.obj("lists" to mapOf(e to on)), reload = listOf(HA_PATH))
                    })
                }),
                SettingsSection(s(R.string.cn_ha_calendars), listOf<SettingsRow>(
                    SettingsRow.Toggle(s(R.string.cn_ha_calendar_sync), s(R.string.cn_ha_calendar_sync_info), get = { h.bool("calendarSync") }, set = { on ->
                        change("PATCH", HA_PATH, Api.obj("calendarSync" to on), reload = listOf(HA_PATH)) {
                            if (on) change("POST", "$HA_PATH/sync", reload = listOf(HA_PATH))
                        }
                    }),
                ) + (if (h.bool("calendarSync")) h.list("calendars").map { c ->
                    val e = c.str("entity") ?: ""
                    SettingsRow.Toggle(c.str("name") ?: e, "$e · ${c.int("count") ?: 0}", get = { c.bool("on") }, set = { on ->
                        change("PATCH", HA_PATH, Api.obj("calendars" to mapOf(e to on)), reload = listOf(HA_PATH))
                    })
                } else emptyList()) + listOf(SettingsRow.Note(s(R.string.cn_ha_notes)))),
                SettingsSection(null, listOf(
                    SettingsRow.Action(s(R.string.cn_ha_disconnect), danger = true) { a ->
                        PlentyDialogs.show(a, s(R.string.cn_ha_disconnect), s(R.string.cn_ha_disconnect_sure), s(R.string.cn_ha_disconnect), {
                            change("DELETE", HA_PATH, reload = listOf(HA_PATH))
                        }, s(org.fossify.commons.R.string.cancel))
                    },
                )),
            )
        }
        return SettingsPage(HA, s(R.string.cn_ha), org.fossify.commons.R.drawable.plenty_ic_home, s(R.string.cn_ha_desc), sections)
    }

    /** Who gets Home Assistant: everyone, or the people picked (and whether new people get it). */
    private fun haAccess(h: JsonObject): SettingsSection {
        val a = h.obj("access")
        val everyone = a?.let { it.bool("everyone") } ?: true
        val picked = (a?.get("people") as? kotlinx.serialization.json.JsonArray)?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }.orEmpty()
        val people = get(OVERVIEW).list("people")
        fun save(vararg x: Pair<String, Any?>) = change("PATCH", HA_PATH, Api.obj("access" to mapOf(*x)), reload = listOf(HA_PATH))
        val rows = ArrayList<SettingsRow>()
        rows.add(SettingsRow.Toggle(s(R.string.cn_ha_everyone), s(R.string.cn_ha_everyone_info), get = { everyone }, set = { on ->
            save("everyone" to on, "people" to if (!on && picked.isEmpty()) people.mapNotNull { it.str("id") } else picked)
        }))
        if (!everyone) {
            people.forEach { p ->
                val id = p.str("id") ?: return@forEach
                rows.add(SettingsRow.Toggle(p.str("name") ?: "?", get = { id in picked }, set = { on -> save("people" to if (on) picked + id else picked - id) }))
            }
            rows.add(SettingsRow.Toggle(s(R.string.cn_ha_new_users), get = { a.bool("newUsers") }, set = { on -> save("newUsers" to on) }))
        }
        return SettingsSection(s(R.string.cn_ha_access), rows)
    }

    // ---- updating the server (through the updater container next to it)
    private var updating = false

    private fun updateRow(): SettingsRow {
        val u = get(UPDATE_PATH)
        val now = u.str("version") ?: ""
        val latest = u.str("latest")
        val available = u.bool("available")
        return SettingsRow.Action(
            s(R.string.cn_update), s(R.string.cn_update_info),
            value = {
                when {
                    updating -> s(R.string.cn_updating)
                    u == null -> s(R.string.cn_loading)
                    available && latest != null -> s(R.string.cn_update_to, latest)
                    else -> s(R.string.cn_update_latest, now)
                }
            },
            icon = org.fossify.commons.R.drawable.plenty_ic_sync,
        ) { a ->
            when {
                updating || u == null -> {}
                u.bool("canUpdate") != true -> PlentyDialogs.show(a, s(R.string.cn_update), s(R.string.cn_update_no_updater), s(org.fossify.commons.R.string.ok), {})
                else -> PlentyDialogs.show(a, s(R.string.cn_update),
                    if (available && latest != null) s(R.string.cn_update_sure, now, latest) else s(R.string.cn_update_sure_same, now),
                    s(R.string.cn_update_now), {
                        change("POST", UPDATE_PATH, reload = emptyList()) {
                            updating = true
                            screen.draw()
                            waitForServer(now, System.currentTimeMillis())
                        }
                    }, s(org.fossify.commons.R.string.cancel))
            }
        }
    }

    /** Asks the server for its version every few seconds until it's back (a new version, or the same one restarted). */
    private fun waitForServer(was: String, since: Long) {
        android.os.Handler(mainLooper).postDelayed({
            if (isDestroyed) return@postDelayed
            Api.call(this, "GET", "/api/v1/health") { out, _ ->
                val v = out.str("version")
                val gone = System.currentTimeMillis() - since
                when {
                    v != null && (v != was || gone > 60_000) -> {
                        updating = false
                        data.remove(UPDATE_PATH)
                        data.remove(OVERVIEW)
                        screen.draw()
                        PlentyDialogs.show(this, s(R.string.cn_update), if (v != was) s(R.string.cn_update_done, v) else s(R.string.cn_update_same, v), s(org.fossify.commons.R.string.ok), {})
                    }
                    gone > 5 * 60_000 -> {
                        updating = false
                        screen.draw()
                        PlentyDialogs.show(this, s(R.string.cn_update), s(R.string.cn_update_slow), s(org.fossify.commons.R.string.ok), {})
                    }
                    else -> waitForServer(was, since)
                }
            }
        }, 4000)
    }

    // ---- the household's own things: calendars, notes, to-do lists, family contacts
    private fun houseTitle(coll: String) = s(when (coll) {
        "calendars" -> R.string.cn_house_calendars
        "notes" -> R.string.cn_house_notes
        "todo" -> R.string.cn_house_lists
        else -> R.string.cn_house_contacts
    })

    private fun shareChoices() = listOf("private" to s(R.string.cn_share_private), "household:view" to s(R.string.cn_share_view), "household" to s(R.string.cn_share_edit))

    /** Recently deleted (server 0.11.1): everything deleted in the last 30 days, each with Put back. */
    private fun deleted(): SettingsPage {
        val key = "/api/v1/web/deleted"
        val l = get(key)
        val sections = if (l == null) waiting(key) else listOf(
            SettingsSection(null, listOf(SettingsRow.Note(s(R.string.cn_deleted_info)))),
            SettingsSection(null, l.list("items").map { it2 ->
                val name = it2.str("name") ?: "?"
                val by = it2.str("by")?.let { s(R.string.cn_deleted_by, it) } ?: ""
                val old = if (it2.bool("oldInstall")) " · " + s(R.string.cn_deleted_old) else ""
                SettingsRow.Action(name, "${it2.str("kind") ?: ""} · ${it2.str("owner") ?: ""} · ${s(R.string.cn_deleted_when, ago(it2.long("deleted")))}$by$old") { a ->
                    PlentyDialogs.show(a, s(R.string.cn_deleted_back), s(R.string.cn_deleted_back_sure, name), s(R.string.cn_deleted_back), {
                        change("POST", "/api/v1/web/deleted/restore", Api.obj("c" to (it2.str("c") ?: ""), "id" to (it2.str("id") ?: "")), reload = listOf(key))
                    }, s(org.fossify.commons.R.string.cancel))
                }
            }.ifEmpty { listOf(SettingsRow.Note(s(R.string.cn_deleted_none))) }),
        )
        return SettingsPage(DELETED, s(R.string.cn_deleted), org.fossify.commons.R.drawable.plenty_ic_bin, s(R.string.cn_deleted_desc), sections)
    }

    private fun house(coll: String): SettingsPage {
        val key = "/api/v1/web/list/$coll"
        val l = get(key)
        val sections = if (l == null) waiting(key) else listOf(
            SettingsSection(null, l.list("items").filter { it.bool("household") && (coll != "todo" || it.str("kind") == "list") && it.str("kind") != "link" }.map { it2 ->
                SettingsRow.Page(it2.str("label") ?: "?", org.fossify.commons.R.drawable.plenty_ic_home, ITEM + coll + ":" + (it2.str("id") ?: ""), summary = { it2.str("share") })
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_house_new), icon = org.fossify.commons.R.drawable.plenty_ic_home) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_house_new), s(if (coll == "notes") R.string.cn_house_title else R.string.cn_house_name)) { name ->
                        val body = if (coll == "notes") Api.obj("title" to name, "text" to "", "share" to "household") else Api.obj("name" to name, "share" to if (coll == "todo") "household" else "household:view")
                        change("POST", "/api/v1/web/items/$coll", body, reload = listOf(key)) { out ->
                            out.str("id")?.let { PlentySettingsScreen.open(this, AdminActivity::class.java, "$ITEM$coll:$it") }
                        }
                    }
                },
            )),
        )
        return SettingsPage(HOUSE + coll, houseTitle(coll), org.fossify.commons.R.drawable.plenty_ic_home, s(R.string.cn_house_desc), sections)
    }

    private fun item(ref: String): SettingsPage {
        val coll = ref.substringBefore(':')
        val id = ref.substringAfter(':')
        val key = "/api/v1/web/items/$coll/$id"
        val it0 = get(key)
        val d = it0.obj("data")
        val label = d.str("name") ?: d.str("title") ?: "?"
        val reload = listOf(key, "/api/v1/web/list/$coll")
        fun patch(vararg x: Pair<String, Any?>) = change("PATCH", key, Api.obj(*x), reload = reload)
        val rows = ArrayList<SettingsRow>()
        if (it0 != null) {
            rows.add(SettingsRow.Action(s(if (coll == "notes") R.string.cn_house_title else R.string.cn_house_name), value = { label }) { a ->
                PlentyDialogs.ask(a, s(R.string.cn_rename), s(R.string.cn_name_hint), initial = label) { n -> patch((if (coll == "notes") "title" else "name") to n) }
            })
            if (coll == "calendars" || coll == "todo") rows.add(SettingsRow.Action(s(R.string.cn_house_colour), value = { d.str("color") ?: "" }) { a ->
                PlentyDialogs.ask(a, s(R.string.cn_house_colour), s(R.string.cn_house_colour_hint), initial = d.str("color") ?: "#3A8F5C") { c -> patch("color" to c.trim()) }
            })
            if (coll == "notes") rows.add(SettingsRow.Action(s(R.string.cn_house_text), value = { d.str("text")?.take(40) }) { a ->
                PlentyDialogs.ask(a, s(R.string.cn_house_text), s(R.string.cn_house_text), initial = d.str("text") ?: "") { t -> patch("text" to t) }
            })
            if (coll == "contacts") rows.add(SettingsRow.Action(s(R.string.cn_house_phones), value = { (d?.get("phones") as? kotlinx.serialization.json.JsonArray)?.joinToString(", ") { e -> (e as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "" } }) { a ->
                val now = (d?.get("phones") as? kotlinx.serialization.json.JsonArray)?.joinToString(", ") { e -> (e as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "" }.orEmpty()
                PlentyDialogs.ask(a, s(R.string.cn_house_phones), s(R.string.cn_house_phones), initial = now) { t -> patch("phones" to t.split(',').map { x -> x.trim() }.filter { x -> x.isNotEmpty() }) }
            })
            rows.add(SettingsRow.Choice(title = s(R.string.cn_house_share), options = { shareChoices() }, get = { it0.str("share")?.takeIf { sh -> shareChoices().any { c -> c.first == sh } } ?: "household:view" }, set = { v -> patch("share" to v) }))
        }
        val sections = if (it0 == null) waiting(key) else listOf(
            SettingsSection(null, rows),
            SettingsSection(null, listOf(SettingsRow.Action(s(R.string.cn_house_delete), danger = true) { a ->
                PlentyDialogs.show(a, s(R.string.cn_house_delete), s(R.string.cn_house_delete_sure, label), s(R.string.cn_house_delete), {
                    change("DELETE", key, reload = reload) { finishPage() }
                }, s(org.fossify.commons.R.string.cancel))
            })),
        )
        return SettingsPage(ITEM + ref, label, org.fossify.commons.R.drawable.plenty_ic_home, s(R.string.cn_house_desc), sections)
    }

    private fun appName(app: String?) = when (app) {
        null -> null
        "talk" -> "Plenty Talk"
        "phone" -> "Plenty Phone"
        "messages" -> "Plenty Messages"
        "contacts" -> "Plenty Contacts"
        "calendar" -> "Plenty Calendar"
        "notes" -> "Plenty Notes"
        "todo" -> "Plenty To Do"
        "maps" -> "Plenty Maps"
        "clock" -> "Plenty Clock"
        "recorder" -> "Plenty Voice Recorder"
        "wallet" -> "Plenty Wallet"
        "recipes" -> "Plenty Recipes"
        "warranty" -> "Plenty Warranty"
        "gallery" -> "Plenty Gallery"
        "plants" -> "Plenty Plants"
        "connect" -> "Plenty Connect"
        else -> app
    }

    // ---- calendar links
    private fun links(): SettingsPage {
        val l = get(LINKS_LIST)
        val st = get(LINKS_PATH)
        val sections = if (l == null) waiting(LINKS_LIST) else listOf(
            SettingsSection(null, l.list("items").filter { it.str("kind") == "link" }.map { c ->
                val state = st.obj("status").obj(c.str("id") ?: "")
                SettingsRow.Page(c.str("label") ?: "?", org.fossify.commons.R.drawable.plenty_ic_globe, LINK + (c.str("id") ?: ""),
                    summary = { state.str("error") ?: s(R.string.cn_link_count, state.int("count") ?: 0, ago(state.long("at"))) })
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_link_add), icon = org.fossify.commons.R.drawable.plenty_ic_globe) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_link_add), s(R.string.cn_link_name_hint)) { name ->
                        PlentyDialogs.ask(a, s(R.string.cn_link_add), s(R.string.cn_link_url_hint)) { url ->
                            change("POST", LINKS_PATH, Api.obj("name" to name, "url" to url), reload = listOf(LINKS_LIST, LINKS_PATH))
                        }
                    }
                },
            )),
        )
        return SettingsPage(LINKS, s(R.string.cn_links), org.fossify.commons.R.drawable.plenty_ic_globe, s(R.string.cn_links_desc), sections)
    }

    private fun link(id: String): SettingsPage {
        val l = get(LINKS_LIST)
        val st = get(LINKS_PATH)
        val c = l.list("items").firstOrNull { it.str("id") == id }
        val name = c.str("label") ?: "?"
        val state = st.obj("status").obj(id)
        val reload = listOf(LINKS_LIST, LINKS_PATH)
        val sections = if (l == null) waiting(LINKS_LIST) else if (c == null) listOf(SettingsSection(null, listOf(SettingsRow.Note("—")))) else listOf(
            SettingsSection(null, listOf(
                SettingsRow.Note(state.str("error")?.let { s(R.string.cn_failed, it) } ?: s(R.string.cn_link_count, state.int("count") ?: 0, ago(state.long("at")))),
                SettingsRow.Action(s(R.string.cn_link_check), icon = org.fossify.commons.R.drawable.plenty_ic_sync) {
                    change("POST", "$LINKS_PATH/$id/refresh", reload = reload)
                },
                SettingsRow.Choice(
                    title = s(R.string.cn_link_often),
                    options = { listOf("hourly" to s(R.string.cn_hourly), "daily" to s(R.string.cn_daily), "weekly" to s(R.string.cn_weekly)) },
                    get = { c.str("refresh") ?: "daily" },
                    set = { v -> change("PATCH", "$LINKS_PATH/$id", Api.obj("refresh" to v), reload = reload) },
                ),
                // who sees it: everyone by default, or just some people (always view only: its events come from the website)
                SettingsRow.Action(s(R.string.cn_link_who), s(R.string.cn_link_who_info), value = { c.str("share") ?: "" }) { a ->
                    val raw = c.str("shareRaw") ?: "household:view"
                    org.plentysoftware.share.ShareSheet.show(a, s(R.string.cn_link_who), raw, org.plentysoftware.share.ShareSheet.Place.FAMILY, allowDevice = false) { share, place ->
                        val want = if (place == org.plentysoftware.share.ShareSheet.Place.FAMILY) share else "private"
                        change("PATCH", "$LINKS_PATH/$id", Api.obj("share" to want), reload = reload)
                    }
                },
                SettingsRow.Action(s(R.string.cn_rename), value = { name }) { a ->
                    PlentyDialogs.ask(a, s(R.string.cn_rename), s(R.string.cn_link_name_hint), initial = name) { n ->
                        change("PATCH", "$LINKS_PATH/$id", Api.obj("name" to n), reload = reload)
                    }
                },
            )),
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_link_remove), danger = true) { a ->
                    PlentyDialogs.show(a, s(R.string.cn_link_remove), s(R.string.cn_link_remove_sure, name), s(R.string.cn_link_remove), {
                        change("DELETE", "$LINKS_PATH/$id", reload = reload) { finishPage() }
                    }, s(org.fossify.commons.R.string.cancel))
                },
            )),
        )
        return SettingsPage(LINK + id, name, org.fossify.commons.R.drawable.plenty_ic_globe, s(R.string.cn_links_desc), sections)
    }

    // ---- backups
    private fun backups(): SettingsPage {
        val b = get(BACKUPS_PATH)
        val sections = if (b == null) waiting(BACKUPS_PATH) else listOf(
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_backup_now), icon = org.fossify.commons.R.drawable.plenty_ic_backup) {
                    change("POST", BACKUPS_PATH, reload = listOf(BACKUPS_PATH)) { toast(s(R.string.cn_done)) }
                },
                SettingsRow.Choice(
                    title = s(R.string.cn_keep),
                    info = s(R.string.cn_keep_info),
                    options = { listOf(1, 3, 6, 12, 0).map { m -> m to (if (m == 0) s(R.string.cn_forever) else if (m == 1) s(R.string.cn_month) else s(R.string.cn_months, m)) } },
                    get = { b.int("keepMonths") ?: 3 },
                    set = { m -> change("PUT", BACKUPS_PATH, Api.obj("keepMonths" to m), reload = listOf(BACKUPS_PATH)) },
                ),
            )),
            SettingsSection(s(R.string.cn_server_backups), b.list("server").map { x ->
                val date = x.str("date") ?: "?"
                SettingsRow.Action(date, s(R.string.cn_restore_info), value = { Formatter.formatShortFileSize(this, x.long("size") ?: 0) }) { a ->
                    PlentyDialogs.show(a, s(R.string.cn_restore), s(R.string.cn_restore_sure, date), s(R.string.cn_restore), {
                        change("POST", "$BACKUPS_PATH/restore", Api.obj("date" to date, "confirm" to date), reload = listOf(BACKUPS_PATH)) {
                            PlentyDialogs.show(this, s(R.string.cn_restore), s(R.string.cn_restoring), s(org.fossify.commons.R.string.ok), {})
                        }
                    }, s(org.fossify.commons.R.string.cancel))
                }
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
            SettingsSection(s(R.string.cn_phone_backups), b.list("phones").map { x ->
                SettingsRow.Note((x.str("phone") ?: "?") + " · " + (x.str("app") ?: "") + " · " + date(x.long("made")) + " · " + Formatter.formatShortFileSize(this, x.long("size") ?: 0))
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
        )
        return SettingsPage(BACKUPS, s(R.string.cn_backups), org.fossify.commons.R.drawable.plenty_ic_backup, s(R.string.cn_backups_desc), sections)
    }

    private fun date(ms: Long?) = if (ms == null) "" else SimpleDateFormat("d MMM yyyy", Locale.getDefault()).format(Date(ms))

    // ---- maps
    private fun maps(): SettingsPage {
        val m = get(MAPS_PATH)
        val sections = if (m == null) waiting(MAPS_PATH) else listOf(
            SettingsSection(null, listOf(
                SettingsRow.Toggle(s(R.string.cn_maps_prefer), s(R.string.cn_maps_prefer_info), get = { m.bool("preferServer") }, set = { on ->
                    change("PUT", MAPS_PATH, Api.obj("preferServer" to on), reload = listOf(MAPS_PATH))
                }),
            )),
            SettingsSection(null, m.list("regions").map { r ->
                val name = r.str("name") ?: "?"
                SettingsRow.Action(name.removeSuffix(".mwm"), value = { Formatter.formatShortFileSize(this, r.long("size") ?: 0) }) { a ->
                    PlentyDialogs.show(a, name, s(R.string.cn_map_remove_sure, name), s(org.fossify.commons.R.string.delete), {
                        change("DELETE", "$MAPS_PATH/" + android.net.Uri.encode(name), reload = listOf(MAPS_PATH))
                    }, s(org.fossify.commons.R.string.cancel))
                }
            }.ifEmpty { listOf(SettingsRow.Note("—")) }),
            SettingsSection(null, listOf(
                SettingsRow.Action(s(R.string.cn_map_add), s(R.string.cn_map_add_info), icon = org.fossify.commons.R.drawable.plenty_ic_globe) {
                    try {
                        pickMap.launch(arrayOf("application/octet-stream", "*/*"))
                    } catch (_: Exception) {
                        toast(s(R.string.cn_failed, "?"))
                    }
                },
            )),
        )
        return SettingsPage(MAPS, s(R.string.cn_maps), org.fossify.commons.R.drawable.plenty_ic_globe, s(R.string.cn_maps_desc), sections)
    }

    // ---- addresses
    private fun addresses(): SettingsPage {
        val o = get(OVERVIEW)
        val a = o.obj("addresses")
        val home = a.str("home")
        val away = a.str("away")
        fun edit(which: String, hint: String, current: String?) = { act: Activity ->
            PlentyDialogs.ask(act, s(if (which == "home") R.string.cn_home else R.string.cn_away), hint, initial = current ?: "") { v ->
                val body = if (which == "home") Api.obj("home" to v, "away" to (away ?: "")) else Api.obj("home" to (home ?: ""), "away" to v)
                change("PUT", "/api/v1/web/addresses", body)
            }
            Unit
        }
        val sections = if (o == null) waiting(OVERVIEW) else listOf(SettingsSection(null, listOf(
            SettingsRow.Action(s(R.string.cn_home), value = { home ?: s(R.string.cn_not_set) }, onClick = edit("home", s(R.string.cn_home_hint), home)),
            SettingsRow.Action(s(R.string.cn_away), value = { away ?: s(R.string.cn_not_set) }, onClick = edit("away", s(R.string.cn_away_hint), away)),
        )))
        return SettingsPage(ADDRESSES, s(R.string.cn_addresses), org.fossify.commons.R.drawable.plenty_ic_sync, s(R.string.cn_addresses_desc), sections)
    }

    /** Sends a map region file (.mwm) to the server, streamed, checked by its sha256. */
    private fun uploadMap(uri: android.net.Uri) {
        val name = try {
            contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        } catch (_: Exception) {
            null
        }.orEmpty().substringAfterLast('/')
        if (!Regex("^[A-Za-z0-9_.-]+\\.mwm$").matches(name)) {
            PlentyDialogs.show(this, s(R.string.cn_map_add), s(R.string.cn_map_not_map), s(org.fossify.commons.R.string.ok), {})
            return
        }
        toast(s(R.string.cn_map_sending, name))
        ensureBackgroundThread {
            val problem = try {
                // read once for the checksum, then again to send
                val md = java.security.MessageDigest.getInstance("SHA-256")
                var size = 0L
                contentResolver.openInputStream(uri)!!.use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        md.update(buf, 0, n)
                        size += n
                    }
                }
                val sha = android.util.Base64.encodeToString(md.digest(), android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP)
                Api.client(this).uploadStream("$MAPS_PATH/" + android.net.Uri.encode(name), size, sha) { contentResolver.openInputStream(uri)!! }
                null
            } catch (e: Exception) {
                e.message ?: "?"
            }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (problem != null) PlentyDialogs.show(this, s(R.string.cn_map_add), s(R.string.cn_failed, problem), s(org.fossify.commons.R.string.ok), {})
                else toast(s(R.string.cn_done))
                data.remove(MAPS_PATH)
                screen.draw()
            }
        }
    }

    // ---- downloads
    private fun download(pageId: String): SettingsPage {
        val o = get(OVERVIEW)
        val sections = if (o == null) waiting(OVERVIEW) else {
            val counts = o.obj("counts")
            val people = o.list("people") + o.list("removed")
            listOf(
                SettingsSection(null, listOf(
                    SettingsRow.Choice(
                        title = s(R.string.cn_download_whose),
                        options = { listOf<Pair<String?, String>>(null to s(R.string.cn_download_everyone)) + people.map { it.str("id") to (it.str("name") ?: "?") } },
                        get = { downloadWho },
                        set = { downloadWho = it },
                    ),
                )),
                SettingsSection(null, (o.obj("collections")?.entries ?: emptySet()).map { (coll, label) ->
                    val name = (label as? kotlinx.serialization.json.JsonPrimitive)?.content ?: coll
                    SettingsRow.Action(name, value = { if (downloadWho == null) (counts.int(coll) ?: 0).toString() else null }) { downloadOne(coll) }
                }),
            )
        }
        return SettingsPage(pageId, s(R.string.cn_download), org.fossify.commons.R.drawable.plenty_ic_data, s(R.string.cn_download_desc), sections)
    }

    private fun downloadOne(coll: String) {
        toast(s(R.string.cn_loading))
        ensureBackgroundThread {
            val bytes = try {
                Api.client(this).download("/api/v1/web/download/$coll" + (downloadWho?.let { "?person=" + android.net.Uri.encode(it) } ?: ""))
            } catch (e: Exception) {
                runOnUiThread { toast(s(R.string.cn_failed, e.message ?: "?")) }
                null
            } ?: return@ensureBackgroundThread
            val ext = when (coll) {
                "contacts" -> "vcf"
                "events" -> "ics"
                "calls", "todo" -> "csv"
                "notes" -> "zip"
                else -> "json"
            }
            runOnUiThread {
                pendingDownload = bytes
                saveFile.launch("plenty-$coll-" + SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date()) + ".$ext")
            }
        }
    }

    companion object {
        const val OVERVIEW = "/api/v1/web/overview"
        const val UPDATE_PATH = "/api/v1/web/update"
        const val HA_PATH = "/api/v1/web/ha"
        const val LINKS_PATH = "/api/v1/web/links"
        const val LINKS_LIST = "/api/v1/web/list/calendars"
        const val BACKUPS_PATH = "/api/v1/web/backups"
        const val MAPS_PATH = "/api/v1/web/maps"
        const val PEOPLE = "people"
        const val PERSON = "person:"
        const val BIN = "bin"
        const val DELETED = "deleted"
        const val BIN_PERSON = "binperson:"
        const val PHONES = "phones"
        const val PHONE = "phone:"
        const val HA = "ha"
        const val LINKS = "links"
        const val LINK = "link:"
        const val BACKUPS = "backups"
        const val MAPS = "maps"
        const val ADDRESSES = "addresses"
        const val DOWNLOAD = "download"
        const val HOUSE = "house:"
        const val ITEM = "item:"
    }
}
