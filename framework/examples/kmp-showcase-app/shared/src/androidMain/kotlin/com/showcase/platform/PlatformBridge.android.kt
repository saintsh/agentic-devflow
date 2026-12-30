package com.showcase.platform

actual object PlatformBridge {
    actual val platformName: String = "android"
    actual fun safeAreaBottomPx(): Int = 0
    actual fun triggerHapticConfirm() {}
}
