# kmp-inspector-sdk

Lightweight Kotlin Multiplatform Debug/QA Inspector SDK for **Android, iOS, and HarmonyOS (OHOS)**.

- **Zero Release Footprint**: Wired only into `debug` / `staging` / walkthrough builds.
- **Deterministic Repro Bundles**: Captures serializable MVI `UiState`, recent `UiIntent` trail, sanitized 60s HAR network recordings, semantic `testTag` + source-file attribution, and device/theme/font-scale metadata matching `@client-agent-os/core-types` `ReproBundleSchema` (`1.0`).
- **Direct Control Plane HTTP Intake**: Ships recorded `ReproBundle` JSON directly to `POST /api/inspector/ingest`, automatically routing Designer UI Walkthrough issues and QA Bug tickets into the matching Requirement Inbox & AI auto-repair loop.

## Quick Usage (KMP Common Code)

```kotlin
val recorder = InspectorRecorder(
    platform = TargetPlatform.harmonyos,
    osVersion = "HarmonyOS NEXT 5.0",
    deviceModel = "HUAWEI Mate 70 Pro",
)

recorder.recordIntent("ApplyCoupon", mapOf("code" to "SAVE20"), offsetMs = 1200)
val bundle = recorder.exportBundle(
    bundleId = "rb-ohos-001",
    kind = "bug", // or "ui_walkthrough"
    title = "大额优惠券抵扣后总价未清零报错",
    description = "输入过期券后再换有效券，页面残留旧错误提示",
    route = "/checkout",
    stateSnapshot = mapOf("reqId" to "REQ-CHECKOUT", "couponCode" to "SAVE20"),
)

val client = InspectorClient(
    config = InspectorClientConfig(controlPlaneBaseUrl = "http://127.0.0.1:4310"),
    transport = InspectorJvmTransport(), // or NSURLSession / HarmonyOS @ohos.net.http transport
)
val result = client.submitBundle(bundle)
```

## CLI / Curl Smoke Test

```bash
pnpm aos ingest-bundle --bundle examples/kmp-showcase-app/fixtures/bug-repro-bundle.json --url http://127.0.0.1:4310
```
