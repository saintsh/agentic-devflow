# Enterprise Zero-Fork Adapter Template

When integrating **ClientAgentOS** into your company's internal engineering infrastructure, **do not fork the open-source core**. Instead, clone this package into a private repository (e.g. `@your-company/client-agent-adapters`) and implement the `EnterpriseAdapterPack` SPI:

- **Issue & PM Sync**: Feishu Project / Tapd / Jira / Linear
- **Telemetry Ingestion**: Bugly / Sentry / Internal APM
- **Gray Release & Feature Flags**: Internal Staged Rollout & Kill-Switch platform
- **IM Card Notifications**: Feishu / DingTalk / Slack Evidence Cards
- **Corporate Model Gateway**: Internal OpenAI/Anthropic-compatible endpoint routing (Zero Data Retention)

## Recommended 3-Phase Enterprise Rollout
1. **Month 1 (Shadow + L2)**: Pilot on 1 well-bounded KMP module; human R&D reviews Evidence Cards while distilling team-specific pitfalls into `context-memory`.
2. **Month 2 (UI Walkthrough L3/L4)**: Designers validate Token/Layout walkthrough fixes directly on preview builds (Zero-Dev-Touch).
3. **Month 3+ (QA Bugs L3 + Canary Circuit Breaker)**: QA bugs passing Repro-First `RED -> GREEN` & Anti-Hack gates deliver directly to QA preview builds; Release Guardian enables L3 automatic canary halt on P0 SLO breach.
