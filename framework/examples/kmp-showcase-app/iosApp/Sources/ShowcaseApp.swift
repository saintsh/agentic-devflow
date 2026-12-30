import SwiftUI
import ShowcaseShared

private func colorFromArgb(_ argb: Int64) -> Color {
    let r = Double((argb >> 16) & 0xFF) / 255.0
    let g = Double((argb >> 8) & 0xFF) / 255.0
    let b = Double(argb & 0xFF) / 255.0
    return Color(red: r, green: g, blue: b)
}

@main
struct ShowcaseApp: App {
    var body: some Scene {
        WindowGroup {
            CheckoutContentView()
        }
    }
}

struct CheckoutContentView: View {
    @State private var state: CheckoutUiState = CheckoutUiState(
        items: [
            CartItem(
                skuId: "sku-kmp-ios-01",
                title: "ClientAgentOS KMP Three-Platform Developer Edition Super Long Title",
                unitPriceCents: 25800,
                quantity: 1
            )
        ],
        couponCode: "DEMO123",
        discountCents: 2000,
        isSubmitting: false,
        errorMessage: nil
    )

    var body: some View {
        let specs = CheckoutScreen.shared.buildLayoutSpec(state: state)
        let cardSpec = specs.first(where: { $0.testTag == "checkout.screen.summary_card" })
        let buttonSpec = specs.first(where: { $0.testTag == "checkout.screen.submit_button" })

        let cardRadius = CGFloat(cardSpec?.tokenRadius ?? 12)
        let cardPadding = CGFloat(cardSpec?.tokenPadding ?? 16)
        let cardBg = colorFromArgb(cardSpec?.tokenColor ?? 0xFFF7F8FA)
        let buttonBg = colorFromArgb(buttonSpec?.tokenColor ?? 0xFF2563EB)
        let totalYuan = state.totalCents / 100
        let totalCentsRem = abs(state.totalCents % 100)

        ZStack {
            Color(red: 0.965, green: 0.973, blue: 0.984).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    Text("KMP · \(PlatformBridge.shared.platformName.uppercased())")
                        .font(.caption.bold())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color(red: 0.31, green: 0.275, blue: 0.898))
                        .foregroundColor(.white)
                        .clipShape(Capsule())
                    Spacer()
                    Text("ClientAgentOS Live Shell")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }

                VStack(alignment: .leading, spacing: 10) {
                    Text(state.items.first?.title ?? "Checkout Summary")
                        .font(.headline)
                        .foregroundColor(Color(red: 0.067, green: 0.094, blue: 0.153))
                        .lineLimit(Int(cardSpec?.maxLines ?? 2))
                        .truncationMode(.tail)

                    Text(String(format: "Total: ¥%lld.%02lld", totalYuan, totalCentsRem))
                        .font(.title2.bold())
                        .foregroundColor(Color(red: 0.067, green: 0.094, blue: 0.153))

                    HStack(spacing: 8) {
                        Text("COUPON \(state.couponCode) -¥\(state.discountCents / 100).00")
                            .font(.caption.bold())
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(Color(red: 0.925, green: 0.992, blue: 0.961))
                            .foregroundColor(Color(red: 0.024, green: 0.373, blue: 0.275))
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        Spacer()
                        Text("Radius \(Int(cardRadius))dp")
                            .font(.caption2)
                            .foregroundColor(.secondary)
                    }
                }
                .padding(cardPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(cardBg)
                .overlay(
                    RoundedRectangle(cornerRadius: cardRadius)
                        .stroke(Color(red: 0.886, green: 0.910, blue: 0.941), lineWidth: 1)
                )
                .clipShape(RoundedRectangle(cornerRadius: cardRadius))
                .accessibilityIdentifier(cardSpec?.testTag ?? "checkout.screen.summary_card")

                if let err = state.errorMessage {
                    Text(err)
                        .font(.footnote)
                        .foregroundColor(.red)
                }

                Button(action: {
                    state = CheckoutReducer.shared.reduce(
                        state: state,
                        intent: CheckoutIntentSubmitOrder.shared
                    )
                }) {
                    Text(state.isSubmitting ? "Order Submitted ✓" : "Submit Order")
                        .font(.headline)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(buttonBg)
                        .clipShape(RoundedRectangle(cornerRadius: cardRadius))
                }
                .accessibilityIdentifier(buttonSpec?.testTag ?? "checkout.screen.submit_button")

                Spacer()
            }
            .padding(20)
        }
    }
}
