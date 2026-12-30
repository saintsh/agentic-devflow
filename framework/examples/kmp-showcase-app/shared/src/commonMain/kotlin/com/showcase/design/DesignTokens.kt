package com.showcase.design

/**
 * Auto-synced single source of truth generated from design-tokens.json (Figma Variables).
 * Feature UI screens MUST reference these tokens instead of raw Color(0x...) or magic dp values.
 */
object DesignTokens {
    object Colors {
        const val surfacePrimary: Long = 0xFFFFFFFF
        const val surfaceCard: Long = 0xFFF7F8FA
        const val textPrimary: Long = 0xFF111827
        const val textSecondary: Long = 0xFF6B7280
        const val brandPrimary: Long = 0xFF2563EB
        const val dangerPrimary: Long = 0xFFDC2626
    }

    object Spacing {
        const val xs: Int = 4
        const val sm: Int = 8
        const val md: Int = 12
        const val lg: Int = 16
        const val xl: Int = 24
    }

    object Radius {
        const val sm: Int = 8
        const val md: Int = 12
        const val lg: Int = 16
    }

    object Typography {
        const val titleMediumSp: Int = 16
        const val bodyMediumSp: Int = 14
        const val priceLargeSp: Int = 20
    }
}
