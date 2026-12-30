package com.clientagentos.inspector

import kotlinx.serialization.Serializable

@Serializable
enum class TargetPlatform {
    android,
    ios,
    harmonyos,
}

@Serializable
data class HarEntry(
    val method: String,
    val url: String,
    val status: Int,
    val durationMs: Long,
    val requestBody: String? = null,
    val responseBody: String? = null,
)

@Serializable
data class RecordedIntent(
    val name: String,
    val payload: Map<String, String> = emptyMap(),
    val offsetMs: Long,
)

@Serializable
data class UiNodeRef(
    val testTag: String,
    val composableName: String? = null,
    val sourceFile: String? = null,
    val sourceLine: Int? = null,
    val tokensUsed: List<String> = emptyList(),
)

@Serializable
data class ReproBundle(
    val schemaVersion: String = "1.0",
    val bundleId: String,
    val kind: String, // "bug" | "ui_walkthrough"
    val title: String,
    val description: String,
    val platform: TargetPlatform,
    val osVersion: String,
    val deviceModel: String,
    val theme: String = "light",
    val fontScale: Double = 1.0,
    val route: String,
    val moduleHint: String? = null,
    val stateSnapshot: Map<String, String> = emptyMap(),
    val recentIntents: List<RecordedIntent> = emptyList(),
    val networkHar: List<HarEntry> = emptyList(),
    val uiNodeRef: UiNodeRef? = null,
    val figmaFrameUrl: String? = null,
    val logs: List<String> = emptyList(),
    val crashTrace: String? = null,
)
