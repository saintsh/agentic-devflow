package com.showcase.platform

/**
 * JVM/Skiko Tier-0 fast verification bridge (mirrors Android/iOS/HarmonyOS thin actual adapters).
 */
actual object PlatformBridge {
    actual val platformName: String = "jvm-skiko-tier0"
    actual fun safeAreaBottomPx(): Int = 28
    actual fun triggerHapticConfirm() {}
}
