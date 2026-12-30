package com.showcase.checkout

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CheckoutReducerTest {
    @Test
    fun applyCouponClampsDiscountAndNormalizesCode() {
        val initial = CheckoutUiState(
            items = listOf(CartItem("sku-1", "KMP Pro Hoodie", 12900, 1)),
            errorMessage = "NETWORK_TIMEOUT",
        )
        val next = CheckoutReducer.reduce(initial, CheckoutIntent.ApplyCoupon("save20", 2000))
        assertEquals("SAVE20", next.couponCode)
        assertEquals(10900L, next.totalCents)
        assertNull(next.errorMessage)
    }

    @Test
    fun couponExceedingSubtotalNeverProducesNegativeTotal() {
        val initial = CheckoutUiState(
            items = listOf(CartItem("sku-1", "Sticker Pack", 500, 1)),
        )
        val next = CheckoutReducer.reduce(initial, CheckoutIntent.ApplyCoupon("EXTRA10", 10000))
        assertEquals(0L, next.totalCents)
    }

    @Test
    fun duplicateSubmitIsIdempotent() {
        val initial = CheckoutUiState(
            items = listOf(CartItem("sku-1", "KMP Pro Hoodie", 12900, 1)),
            isSubmitting = true,
        )
        val next = CheckoutReducer.reduce(initial, CheckoutIntent.SubmitOrder)
        assertEquals(initial, next)
    }

    @Test
    fun stateSnapshotRoundTripsDeterministicallyForInspectorSdk() {
        val state = CheckoutUiState(
            items = listOf(CartItem("sku-1", "KMP Pro Hoodie", 12900, 2)),
            couponCode = "WELCOME",
            discountCents = 1500,
        )
        val encoded = Json.encodeToString(state)
        val decoded = Json.decodeFromString<CheckoutUiState>(encoded)
        assertEquals(state, decoded)
        assertTrue(decoded.totalCents == 24300L)
    }
}
