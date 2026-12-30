# KMP Showcase App — Agent Architecture Contract (AGENTS.md)

## Target Platforms
- Shipped targets: **Android**, **iOS**, **HarmonyOS (ohosArm64 / ArkUI-ovCompose)**
- Fast verification harness: **JVM / Skiko** (`:shared:jvmTest`)

## Strict Module Invariants (Machine-Enforced)
1. **Pure MVI in `commonMain`**: Every screen uses `@Serializable` `UiState`, sealed `UiIntent`, and a pure `reduce(state, intent)` function.
2. **85%+ Shared Code**: Business logic, state, networking, tokens, and Compose UI MUST live in `commonMain`. `androidMain`, `iosMain`, and `ohosMain` may ONLY host thin platform adapters.
3. **Design Tokens Only**: Never hardcode `Color(0x...)` or magic `.dp` numbers in `*Screen.kt`. Always reference `DesignTokens.*` synced from `design-tokens.json`.
4. **Semantic `testTag`**: Every interactive or design-reviewed composable MUST specify `Modifier.testTag("<module>.<screen>.<element>")`.
5. **Deterministic Replay**: Network calls and time queries MUST route through `NetworkReplayProvider` and `AppClock` so Repro-First tests never hit live staging backends.
6. **Anti-Reward-Hacking**: Never delete/weaken assertions, never add `@Ignore`, and never introduce empty `catch` blocks.
