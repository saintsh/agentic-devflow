package com.showcase.checkout

import com.showcase.design.DesignTokens

/**
 * Platform-agnostic declarative UI descriptor representing the shared Compose Multiplatform
 * screen contract across Android, iOS, and HarmonyOS (ovCompose/ArkUI).
 */
data class SemanticElement(
    val testTag: String,
    val tokenColor: Long,
    val tokenRadius: Int,
    val tokenPadding: Int,
    val maxLines: Int = 2,
    val ellipsis: Boolean = true,
)

object CheckoutScreen {
    fun testTag(name: String): String = "checkout.screen.$name"

    fun buildLayoutSpec(state: CheckoutUiState): List<SemanticElement> = listOf(
        SemanticElement(
            testTag = testTag("summary_card"),
            tokenColor = DesignTokens.Colors.surfaceCard,
            tokenRadius = DesignTokens.Radius.md,
            tokenPadding = DesignTokens.Spacing.lg,
            maxLines = 2,
            ellipsis = true,
        ),
        SemanticElement(
            testTag = testTag("submit_button"),
            tokenColor = if (state.errorMessage != null) {
                DesignTokens.Colors.dangerPrimary
            } else {
                DesignTokens.Colors.brandPrimary
            },
            tokenRadius = DesignTokens.Radius.md,
            tokenPadding = DesignTokens.Spacing.md,
            maxLines = 1,
            ellipsis = true,
        ),
    )
}
