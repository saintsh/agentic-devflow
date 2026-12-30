package com.showcase.core

interface AppClock {
    fun nowEpochMs(): Long
}

class FakeClock(private var currentMs: Long = 1_700_000_000_000L) : AppClock {
    override fun nowEpochMs(): Long = currentMs
    fun advanceBy(deltaMs: Long) {
        currentMs += deltaMs
    }
}

data class ReplayHttpResponse(
    val status: Int,
    val body: String,
)

/**
 * Deterministic HAR network replay provider injected in commonTest & UI E2E runs
 * to eliminate staging environment flakiness across Android, iOS, and HarmonyOS.
 */
interface NetworkReplayProvider {
    suspend fun request(method: String, path: String, body: String? = null): ReplayHttpResponse
}
