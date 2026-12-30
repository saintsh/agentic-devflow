package com.clientagentos.inspector

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

/**
 * Zero-dependency JVM/Android transport backed by JDK HttpClient.
 * Pair with `InspectorClient` inside Debug/QA builds or instrumented device tests.
 */
class InspectorJvmTransport(
    private val timeoutSeconds: Long = 30,
) : InspectorHttpTransport {
    private val httpClient: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(timeoutSeconds))
        .build()

    override fun postJson(
        url: String,
        body: String,
        headers: Map<String, String>,
    ): InspectorHttpResponse {
        val builder = HttpRequest.newBuilder()
            .uri(URI.create(url))
            .timeout(Duration.ofSeconds(timeoutSeconds))
            .POST(HttpRequest.BodyPublishers.ofString(body))
        headers.forEach { (k, v) -> builder.header(k, v) }
        val response = httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString())
        return InspectorHttpResponse(
            statusCode = response.statusCode(),
            body = response.body(),
        )
    }
}
