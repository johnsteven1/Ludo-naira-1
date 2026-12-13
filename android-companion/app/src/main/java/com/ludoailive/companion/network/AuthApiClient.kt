package com.ludoailive.companion.network

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class AuthResult(
    val token: String,
    val userEmail: String,
    val displayName: String,
    val expiresAt: Long
)

class AuthApiClient {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    suspend fun login(baseUrl: String, email: String, password: String): AuthResult =
        withContext(Dispatchers.IO) {
            val normalizedBase = baseUrl.trimEnd('/')
            val payload = JSONObject().apply {
                put("email", email.trim())
                put("password", password)
                put("clientType", "android")
            }

            val request = Request.Builder()
                .url("$normalizedBase/api/auth/login")
                .post(payload.toString().toRequestBody(jsonMediaType))
                .build()

            client.newCall(request).execute().use { response ->
                val rawBody = response.body?.string().orEmpty()
                val json = JSONObject(rawBody.ifBlank { "{}" })
                if (!response.isSuccessful) {
                    throw IllegalStateException(json.optString("error", "Login failed (${response.code})"))
                }
                val userObj = json.getJSONObject("user")
                AuthResult(
                    token = json.getString("token"),
                    userEmail = userObj.getString("email"),
                    displayName = userObj.getString("displayName"),
                    expiresAt = json.getLong("expiresAt")
                )
            }
        }

    suspend fun register(
        baseUrl: String,
        email: String,
        displayName: String,
        password: String
    ): AuthResult = withContext(Dispatchers.IO) {
        val normalizedBase = baseUrl.trimEnd('/')
        val payload = JSONObject().apply {
            put("email", email.trim())
            put("displayName", displayName.trim())
            put("password", password)
            put("clientType", "android")
        }

        val request = Request.Builder()
            .url("$normalizedBase/api/auth/register")
            .post(payload.toString().toRequestBody(jsonMediaType))
            .build()

        client.newCall(request).execute().use { response ->
            val rawBody = response.body?.string().orEmpty()
            val json = JSONObject(rawBody.ifBlank { "{}" })
            if (!response.isSuccessful) {
                throw IllegalStateException(json.optString("error", "Registration failed (${response.code})"))
            }
            val userObj = json.getJSONObject("user")
            AuthResult(
                token = json.getString("token"),
                userEmail = userObj.getString("email"),
                displayName = userObj.getString("displayName"),
                expiresAt = json.getLong("expiresAt")
            )
        }
    }
}
