import type { EvidenceCard, ReproBundle } from "@client-agent-os/core-types";
import type {
  CanaryRolloutRecord,
  CrashAlertEvent,
} from "@client-agent-os/release-guardian";

export interface IssueTrackerAdapter {
  readonly providerName: string;
  fetchPendingTickets(projectKey: string): Promise<ReproBundle[]>;
  postEvidenceCardComment(ticketId: string, card: EvidenceCard): Promise<void>;
}

export interface NotificationAdapter {
  readonly providerName: string;
  sendEvidenceCard(channelId: string, card: EvidenceCard): Promise<void>;
  sendCanaryCircuitBreakerAlert(
    channelId: string,
    rollout: CanaryRolloutRecord,
    breachReasons: string[],
  ): Promise<void>;
}

export interface GrayReleaseAdapter {
  readonly providerName: string;
  setRolloutPercentage(version: string, stagePct: number): Promise<void>;
  disableFeatureFlag(flagKey: string, reason: string): Promise<void>;
}

export interface TelemetryWebhookNormalizer {
  readonly providerName: "bugly" | "sentry" | "firebase_crashlytics" | string;
  normalizeWebhookPayload(rawPayload: Record<string, unknown>): CrashAlertEvent;
}

export interface EnterpriseAdapterPack {
  readonly companyId: string;
  readonly issueTracker?: IssueTrackerAdapter;
  readonly notifier?: NotificationAdapter;
  readonly grayRelease?: GrayReleaseAdapter;
  readonly telemetryNormalizers?: TelemetryWebhookNormalizer[];
  readonly internalGateway?: {
    baseUrl: string;
    apiKeyEnvVar: string;
    zeroDataRetention: boolean;
  };
}

/**
 * Reference example implementing a Bugly + Feishu + Internal Gray Release adapter pack
 * without touching a single line of ClientAgentOS core.
 */
export function createSampleEnterpriseAdapterPack(
  companyId = "acme-mobile",
): EnterpriseAdapterPack {
  return {
    companyId,
    internalGateway: {
      baseUrl: "https://llm-gateway.internal.example.com/v1",
      apiKeyEnvVar: "CORP_LLM_GATEWAY_KEY",
      zeroDataRetention: true,
    },
    telemetryNormalizers: [
      {
        providerName: "bugly",
        normalizeWebhookPayload(raw) {
          return {
            alertId: String(raw.issueId ?? `bugly-${Date.now()}`),
            source: "bugly",
            severity: (raw.severity as "P0" | "P1" | "P2") ?? "P1",
            platform: (raw.platform as "android" | "ios" | "harmonyos") ?? "android",
            appVersion: String(raw.appVersion ?? "1.0.0"),
            osVersion: String(raw.osVersion ?? "Android 15"),
            deviceModel: String(raw.deviceModel ?? "Generic Device"),
            exceptionType: String(raw.exceptionType ?? "IllegalStateException"),
            message: String(raw.message ?? "Crash reported via Bugly"),
            stackTrace: String(raw.stackTrace ?? ""),
            affectedUsers: Number(raw.affectedUsers ?? 1),
            crashCount: Number(raw.crashCount ?? 1),
            featureFlagHint: raw.featureFlag ? String(raw.featureFlag) : undefined,
          };
        },
      },
    ],
  };
}
