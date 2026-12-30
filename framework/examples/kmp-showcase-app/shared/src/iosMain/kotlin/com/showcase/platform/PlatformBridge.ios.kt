package com.showcase.platform

actual object PlatformBridge {
    actual val platformName: String = "ios"
    actual fun safeAreaBottomPx(): Int = 34
    actual fun triggerHapticConfirm() {}
}
