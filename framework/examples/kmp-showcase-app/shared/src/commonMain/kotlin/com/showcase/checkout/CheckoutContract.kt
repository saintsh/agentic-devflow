package com.showcase.checkout

import kotlinx.serialization.Serializable

@Serializable
data class CartItem(
    val skuId: String,
    val title: String,
    val unitPriceCents: Long,
    val quantity: Int,
)

@Serializable
data class CheckoutUiState(
    val items: List<CartItem> = emptyList(),
    val couponCode: String = "",
    val discountCents: Long = 0L,
    val isSubmitting: Boolean = false,
    val errorMessage: String? = null,
) {
    val subtotalCents: Long
        get() = items.sumOf { it.unitPriceCents * it.quantity }

    val totalCents: Long
        get() = (subtotalCents - discountCents).coerceAtLeast(0L)
}

sealed interface CheckoutIntent {
    data class UpdateQuantity(val skuId: String, val delta: Int) : CheckoutIntent
    data class ApplyCoupon(val code: String, val discountCents: Long) : CheckoutIntent
    data object SubmitOrder : CheckoutIntent
    data class SubmitFailed(val message: String) : CheckoutIntent
    data object DismissError : CheckoutIntent
}

object CheckoutReducer {
    fun reduce(state: CheckoutUiState, intent: CheckoutIntent): CheckoutUiState = when (intent) {
        is CheckoutIntent.UpdateQuantity -> {
            val updated = state.items.mapNotNull { item ->
                if (item.skuId != intent.skuId) {
                    item
                } else {
                    val nextQty = item.quantity + intent.delta
                    if (nextQty <= 0) null else item.copy(quantity = nextQty)
                }
            }
            state.copy(items = updated, errorMessage = null)
        }

        is CheckoutIntent.ApplyCoupon -> state.copy(
            couponCode = intent.code.trim().uppercase(),
            discountCents = intent.discountCents.coerceAtLeast(0L),
            errorMessage = null,
        )

        CheckoutIntent.SubmitOrder -> {
            if (state.isSubmitting || state.items.isEmpty()) {
                state
            } else {
                state.copy(isSubmitting = true, errorMessage = null)
            }
        }

        is CheckoutIntent.SubmitFailed -> state.copy(
            isSubmitting = false,
            errorMessage = intent.message,
        )

        CheckoutIntent.DismissError -> state.copy(errorMessage = null)
    }
}
