package com.showcase.platform

/**
 * Ultra-thin expect/actual platform capability bridge.
 * Implementations exist strictly for Android, iOS, and HarmonyOS (OHOS).
 */
expect object PlatformBridge {
    val platformName: String
    fun safeAreaBottomPx(): Int
    fun triggerHapticConfirm()
}
