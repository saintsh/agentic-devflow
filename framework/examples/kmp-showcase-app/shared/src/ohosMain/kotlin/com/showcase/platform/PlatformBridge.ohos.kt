package com.showcase.platform

/**
 * HarmonyOS Next (ohosArm64) thin platform bridge via Kotlin/Native C-Interop / NAPI.
 */
actual object PlatformBridge {
    actual val platformName: String = "harmonyos"
    actual fun safeAreaBottomPx(): Int = 28
    actual fun triggerHapticConfirm() {}
}
