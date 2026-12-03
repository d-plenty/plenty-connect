package org.plentysoftware.connect.app

import android.app.Activity
import android.content.Context
import org.plentysoftware.connect.Connect
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import org.fossify.commons.helpers.ensureBackgroundThread

/**
 * Talking to the server from the app. Every request is signed with this phone's key and goes over the encrypted
 * link (ConnectClient). The admin side uses the same routes as the web page: the server lets an admin's phone
 * use them, and nobody else's.
 */
object Api {
    fun client(context: Context) = Connect.client(context)

    /** Runs [path] in the background; [done] gets the answer or the problem in words, on the main thread. */
    fun call(activity: Activity, method: String, path: String, body: JsonElement? = null, done: (JsonObject?, String?) -> Unit) {
        ensureBackgroundThread {
            val (out, problem) = try {
                (client(activity).call(method, path, body) as? JsonObject ?: JsonObject(emptyMap())) to null
            } catch (e: Exception) {
                null to (e.message ?: activity.getString(R.string.cn_failed, "?"))
            }
            activity.runOnUiThread {
                if (!activity.isDestroyed) done(out, problem)
            }
        }
    }

    fun obj(vararg pairs: Pair<String, Any?>) = JsonObject(pairs.associate { (k, v) -> k to json(v) })

    @Suppress("UNCHECKED_CAST")
    fun json(v: Any?): JsonElement = when (v) {
        null -> JsonNull
        is JsonElement -> v
        is String -> JsonPrimitive(v)
        is Number -> JsonPrimitive(v)
        is Boolean -> JsonPrimitive(v)
        is Map<*, *> -> JsonObject((v as Map<String, Any?>).mapValues { json(it.value) })
        is List<*> -> JsonArray(v.map { json(it) })
        else -> JsonPrimitive(v.toString())
    }
}

fun JsonObject?.str(k: String): String? = (this?.get(k) as? JsonPrimitive)?.contentOrNull
fun JsonObject?.bool(k: String): Boolean = (this?.get(k) as? JsonPrimitive)?.booleanOrNull ?: false
fun JsonObject?.long(k: String): Long? = (this?.get(k) as? JsonPrimitive)?.longOrNull
fun JsonObject?.int(k: String): Int? = (this?.get(k) as? JsonPrimitive)?.intOrNull
fun JsonObject?.obj(k: String): JsonObject? = this?.get(k) as? JsonObject
fun JsonObject?.list(k: String): List<JsonObject> = (this?.get(k) as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()
fun JsonElement.asObj(): JsonObject? = this as? JsonObject
