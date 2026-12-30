package com.clientagentos.inspector

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class InspectorIngestRequest(
    val reqId: String? = null,
    val driverMode: String? = null,
    val runLiveTier0Gradle: Boolean? = null,
    val requestId: String? = null,
    val bundle: ReproBundle,
)

data class InspectorHttpResponse(
    val statusCode: Int,
    val body: String,
)

interface InspectorHttpTransport {
    fun postJson(
        url: String,
        body: String,
        headers: Map<String, String> = emptyMap(),
    ): InspectorHttpResponse
}

data class InspectorClientConfig(
    val controlPlaneBaseUrl: String = "http://127.0.0.1:4310",
    val defaultReqId: String? = null,
    val driverMode: String? = null,
    val runLiveTier0Gradle: Boolean? = null,
)

data class InspectorIngestResult(
    val ok: Boolean,
    val statusCode: Int,
    val endpointUrl: String,
    val responseBody: String,
)

/**
 * Multiplatform HTTP intake client that ships Debug/QA ReproBundles directly from
 * Android, iOS, and HarmonyOS devices to ClientAgentOS (`POST /api/inspector/ingest`).
 */
class InspectorClient(
    private val config: InspectorClientConfig,
    private val transport: InspectorHttpTransport,
    private val json: Json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
        explicitNulls = false
    },
) {
    fun buildIngestEndpoint(): String =
        "${config.controlPlaneBaseUrl.trimEnd('/')}/api/inspector/ingest"

    fun serializePayload(
        bundle: ReproBundle,
        reqId: String? = config.defaultReqId,
        requestId: String? = null,
    ): String = json.encodeToString(
        InspectorIngestRequest(
            reqId = reqId,
            driverMode = config.driverMode,
            runLiveTier0Gradle = config.runLiveTier0Gradle,
            requestId = requestId,
            bundle = bundle,
        ),
    )

    fun submitBundle(
        bundle: ReproBundle,
        reqId: String? = config.defaultReqId,
        requestId: String? = null,
    ): InspectorIngestResult {
        val url = buildIngestEndpoint()
        val payload = serializePayload(bundle = bundle, reqId = reqId, requestId = requestId)
        val res = transport.postJson(
            url = url,
            body = payload,
            headers = mapOf("Content-Type" to "application/json; charset=utf-8"),
        )
        return InspectorIngestResult(
            ok = res.statusCode in 200..299,
            statusCode = res.statusCode,
            endpointUrl = url,
            responseBody = res.body,
        )
    }
}
