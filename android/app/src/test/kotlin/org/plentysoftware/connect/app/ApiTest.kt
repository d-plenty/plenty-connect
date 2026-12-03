package org.plentysoftware.connect.app

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the app sends the server, and how it reads the answers (people, devices, calendar links…). */
class ApiTest {
    @Test
    fun requestsAreWrittenAsTheServerReadsThem() {
        val body = Api.obj(
            "name" to "Sam",
            "admin" to true,
            "count" to 3,
            "share" to mapOf("kind" to "people", "people" to listOf("per_a", "per_b")),
            "nothing" to null,
        )
        assertEquals(
            """{"name":"Sam","admin":true,"count":3,"share":{"kind":"people","people":["per_a","per_b"]},"nothing":null}""",
            body.toString(),
        )
    }

    @Test
    fun answersAreReadSafely() {
        val o = Json.parseToJsonElement(
            """{"name":"Sam","admin":true,"devices":[{"id":"dev_1"},{"id":"dev_2"},"odd"],"added":1700000000000,"n":"2","house":{"name":"Home"}}""",
        ) as JsonObject
        assertEquals("Sam", o.str("name"))
        assertTrue(o.bool("admin"))
        assertFalse(o.bool("missing"))
        assertEquals(1_700_000_000_000L, o.long("added"))
        assertEquals(2, o.int("n"))
        assertEquals("Home", o.obj("house").str("name"))
        // anything that isn't a device is skipped, not a crash
        assertEquals(listOf("dev_1", "dev_2"), o.list("devices").map { it.str("id") })
        assertEquals(emptyList<JsonObject>(), o.list("people"))
        // a wrong shape reads as nothing
        assertNull(o.str("devices"))
        assertNull((null as JsonObject?).str("name"))
    }
}
