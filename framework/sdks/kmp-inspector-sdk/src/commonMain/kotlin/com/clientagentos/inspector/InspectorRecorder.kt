package com.clientagentos.inspector

/**
 * In-memory ring-buffer recorder embedded in Debug/QA builds across Android, iOS, and HarmonyOS.
 * Sanitizes auth headers/tokens before exporting a deterministic ReproBundle to ClientAgentOS.
 */
class InspectorRecorder(
    private val platform: TargetPlatform,
    private val osVersion: String,
    private val deviceModel: String,
    private val maxIntents: Int = 50,
    private val maxHarEntries: Int = 30,
) {
    private val intents = ArrayDeque<RecordedIntent>()
    private val harEntries = ArrayDeque<HarEntry>()
    private val logs = ArrayDeque<String>()

    fun recordIntent(name: String, payload: Map<String, String> = emptyMap(), offsetMs: Long) {
        if (intents.size >= maxIntents) intents.removeFirst()
        intents.addLast(RecordedIntent(name = name, payload = payload, offsetMs = offsetMs))
    }

    fun recordNetwork(entry: HarEntry) {
        if (harEntries.size >= maxHarEntries) harEntries.removeFirst()
        harEntries.addLast(sanitizeHarEntry(entry))
    }

    fun recordLog(line: String) {
        if (logs.size >= 100) logs.removeFirst()
        logs.addLast(line)
    }

    fun exportBundle(
        bundleId: String,
        kind: String,
        title: String,
        description: String,
        route: String,
        stateSnapshot: Map<String, String>,
        uiNodeRef: UiNodeRef? = null,
        figmaFrameUrl: String? = null,
        crashTrace: String? = null,
    ): ReproBundle = ReproBundle(
        bundleId = bundleId,
        kind = kind,
        title = title,
        description = description,
        platform = platform,
        osVersion = osVersion,
        deviceModel = deviceModel,
        route = route,
        stateSnapshot = stateSnapshot,
        recentIntents = intents.toList(),
        networkHar = harEntries.toList(),
        uiNodeRef = uiNodeRef,
        figmaFrameUrl = figmaFrameUrl,
        logs = logs.toList(),
        crashTrace = crashTrace,
    )

    private fun sanitizeHarEntry(entry: HarEntry): HarEntry {
        val redactedRegex = Regex("\"(token|authorization|password|secret)\"\\s*:\\s*\"[^\"]+\"", RegexOption.IGNORE_CASE)
        return entry.copy(
            requestBody = entry.requestBody?.replace(redactedRegex, "\"$1\":\"[REDACTED]\""),
            responseBody = entry.responseBody?.replace(redactedRegex, "\"$1\":\"[REDACTED]\""),
        )
    }
}
