package org.example.devflow.checkout

import android.app.Activity
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.showcase.checkout.CartItem
import com.showcase.checkout.CheckoutIntent
import com.showcase.checkout.CheckoutReducer
import com.showcase.checkout.CheckoutScreen
import com.showcase.checkout.CheckoutUiState
import com.showcase.design.DesignTokens

class MainActivity : Activity() {
    private var state = CheckoutUiState(
        items = listOf(
            CartItem(
                skuId = "sku-kmp-01",
                title = "ClientAgentOS KMP Three-Platform Developer Edition",
                unitPriceCents = 25800,
                quantity = 1,
            ),
        ),
        couponCode = "DEMO123",
        discountCents = 2000,
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        renderState()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun renderState() {
        val layoutSpec = CheckoutScreen.buildLayoutSpec(state)
        val cardSpec = layoutSpec.first { it.testTag == "checkout.screen.summary_card" }
        val buttonSpec = layoutSpec.first { it.testTag == "checkout.screen.submit_button" }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(DesignTokens.Colors.surfacePrimary.toInt())
            val pad = dp(cardSpec.tokenPadding)
            setPadding(pad, dp(24), pad, pad)
        }

        val cardBg = GradientDrawable().apply {
            setColor(cardSpec.tokenColor.toInt())
            cornerRadius = dp(cardSpec.tokenRadius).toFloat()
            setStroke(dp(1), Color.parseColor("#E2E8F0"))
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg
            val pad = dp(cardSpec.tokenPadding)
            setPadding(pad, pad, pad, pad)
            contentDescription = cardSpec.testTag
        }

        val titleView = TextView(this).apply {
            text = state.items.firstOrNull()?.title ?: "Checkout Summary"
            setTextColor(DesignTokens.Colors.textPrimary.toInt())
            textSize = DesignTokens.Typography.titleMediumSp.toFloat()
            maxLines = cardSpec.maxLines
            if (cardSpec.ellipsis) {
                ellipsize = TextUtils.TruncateAt.END
            }
        }

        val priceView = TextView(this).apply {
            val yuan = state.totalCents / 100
            val cents = (state.totalCents % 100).toString().padStart(2, '0')
            text = "Total: ¥$yuan.$cents (Coupon: ${state.couponCode ?: "NONE"})"
            setTextColor(DesignTokens.Colors.textSecondary.toInt())
            textSize = DesignTokens.Typography.bodyMediumSp.toFloat()
            setPadding(0, dp(DesignTokens.Spacing.sm), 0, 0)
        }

        card.addView(titleView)
        card.addView(priceView)

        val btnBg = GradientDrawable().apply {
            setColor(buttonSpec.tokenColor.toInt())
            cornerRadius = dp(buttonSpec.tokenRadius).toFloat()
        }

        val submitBtn = Button(this).apply {
            text = if (state.isSubmitting) "Submitting Order..." else "Submit Order"
            setTextColor(Color.WHITE)
            background = btnBg
            gravity = Gravity.CENTER
            contentDescription = buttonSpec.testTag
            setOnClickListener {
                state = CheckoutReducer.reduce(state, CheckoutIntent.SubmitOrder)
                renderState()
            }
        }

        val btnParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply {
            topMargin = dp(DesignTokens.Spacing.lg)
        }

        root.addView(card)
        root.addView(submitBtn, btnParams)
        setContentView(root)
    }
}
