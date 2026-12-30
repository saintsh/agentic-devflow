import type { PlatformTarget, ReproBundle } from "@client-agent-os/core-types";

export type TelemetrySource = "sentry" | "bugly" | "firebase_crashlytics";

export interface CrashAlertEvent {
  alertId: string;
  source: TelemetrySource;
  severity: "P0" | "P1" | "P2";
  platform: PlatformTarget;
  appVersion: string;
  osVersion: string;
  deviceModel: string;
  exceptionType: string;
  message: string;
  stackTrace: string;
  affectedUsers: number;
  crashCount: number;
  featureFlagHint?: string;
  breadcrumbs?: string[];
}

export interface SymbolicatedCrashAnalysis {
  alertId: string;
  source: TelemetrySource;
  severity: "P0" | "P1" | "P2";
  suspectedSourceFile: string;
  suspectedModule: string;
  reproBundle: ReproBundle;
  recommendedAction: "HALT_CANARY_AND_HOTFIX" | "AUTO_DISPATCH_BUG_FIX";
}

export interface UserFeedbackItem {
  id: string;
  channel: "app_store" | "google_play" | "huawei_appgallery" | "support_ticket";
  platform: PlatformTarget;
  appVersion: string;
  rating: number;
  text: string;
}

export interface FeedbackClusterProposal {
  clusterId: string;
  theme: string;
  platforms: PlatformTarget[];
  ticketCount: number;
  avgRating: number;
  suggestedPriority: "P0" | "P1" | "P2";
  sampleQuotes: string[];
  proposedSpecTitle: string;
}

/**
 * Symbolicates raw Sentry/Bugly/Firebase crash stacks back to KMP shared or platform source files
 * and converts the telemetry event into a canonical ReproBundle ready for Bug2VerifiedPR!
 */
export function correlateCrashToReproBundle(
  event: CrashAlertEvent,
): SymbolicatedCrashAnalysis {
  const stack = event.stackTrace;
  let suspectedSourceFile =
    "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt";
  let suspectedModule = "shared/checkout";

  if (/CheckoutScreen|Compose|Surface|ArkUI/i.test(stack)) {
    suspectedSourceFile =
      "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt";
  } else if (/PlatformBridge\.ohos|ohosMain|NAPI/i.test(stack)) {
    suspectedSourceFile =
      "shared/src/ohosMain/kotlin/com/showcase/platform/PlatformBridge.ohos.kt";
    suspectedModule = "shared/platform";
  } else if (/PlatformBridge\.ios|iosMain|Swift/i.test(stack)) {
    suspectedSourceFile =
      "shared/src/iosMain/kotlin/com/showcase/platform/PlatformBridge.ios.kt";
    suspectedModule = "shared/platform";
  }

  const reproBundle: ReproBundle = {
    schemaVersion: "1.0",
    bundleId: `telemetry-${event.source}-${event.alertId}`,
    kind: "bug",
    title: `[${event.source.toUpperCase()} ${event.severity}] ${event.exceptionType}: ${event.message}`,
    description: `Online crash alert affecting ${event.affectedUsers} user(s) (${event.crashCount} events) on ${event.platform} ${event.appVersion}. Auto-converted from ${event.source} telemetry into a deterministic Repro Bundle.`,
    platform: event.platform,
    osVersion: event.osVersion,
    deviceModel: event.deviceModel,
    theme: "light",
    fontScale: 1.0,
    route: "checkout/summary",
    moduleHint: suspectedModule,
    stateSnapshot: {
      appVersion: event.appVersion,
      affectedUsers: event.affectedUsers,
      featureFlag: event.featureFlagHint ?? "default",
    },
    recentIntents: (event.breadcrumbs ?? ["SubmitOrder"]).map((b, i) => ({
      name: b,
      offsetMs: -((i + 1) * 500),
    })),
    networkHar: [],
    uiNodeRef: {
      testTag: "checkout.screen.submit_button",
      sourceFile: suspectedSourceFile,
      tokensUsed: [],
    },
    logs: event.breadcrumbs ?? [],
    crashTrace: `${event.exceptionType}: ${event.message}\n${event.stackTrace}`,
  };

  return {
    alertId: event.alertId,
    source: event.source,
    severity: event.severity,
    suspectedSourceFile,
    suspectedModule,
    reproBundle,
    recommendedAction:
      event.severity === "P0"
        ? "HALT_CANARY_AND_HOTFIX"
        : "AUTO_DISPATCH_BUG_FIX",
  };
}

/**
 * Clusters multi-store reviews (App Store / Google Play / Huawei AppGallery) and support tickets
 * into actionable Backlog Spec Proposals.
 */
export function clusterFeedbackToBacklog(
  items: UserFeedbackItem[],
): FeedbackClusterProposal[] {
  const buckets = new Map<
    string,
    { theme: string; specTitle: string; items: UserFeedbackItem[] }
  >();

  const classify = (text: string): { key: string; theme: string; specTitle: string } => {
    if (/优惠券|coupon|折扣|价格|总价/i.test(text)) {
      return {
        key: "checkout_coupon",
        theme: "结算与优惠券计算体验",
        specTitle: "优化三端结算页优惠券叠加规则与错误态清晰反馈",
      };
    }
    if (/卡顿|慢|发热|闪退|白屏|崩溃|crash|lag/i.test(text)) {
      return {
        key: "stability_perf",
        theme: "稳定性、冷启动与流畅度劣化",
        specTitle: "三端高频场景内存与渲染帧率专项治理（含鸿蒙/iOS 滚动优化）",
      };
    }
    if (/字体|暗黑|深色|遮挡|圆角|截断|布局|dark|font/i.test(text)) {
      return {
        key: "ui_accessibility",
        theme: "大字体/深色模式与多机型适配",
        specTitle: "补齐三端 1.3x 系统大字体与全面屏底部安全区适配契约",
      };
    }
    return {
      key: "general_ux",
      theme: "通用交互体验改进",
      specTitle: "客户端高频交互细节体验迭代",
    };
  };

  for (const item of items) {
    const cat = classify(item.text);
    const existing = buckets.get(cat.key) ?? {
      theme: cat.theme,
      specTitle: cat.specTitle,
      items: [],
    };
    existing.items.push(item);
    buckets.set(cat.key, existing);
  }

  return [...buckets.entries()]
    .map(([key, bucket]) => {
      const avgRating = Number(
        (
          bucket.items.reduce((s, i) => s + i.rating, 0) /
          Math.max(1, bucket.items.length)
        ).toFixed(1),
      );
      const platforms = [...new Set(bucket.items.map((i) => i.platform))];
      const suggestedPriority: "P0" | "P1" | "P2" =
        key === "stability_perf" || avgRating <= 2.0
          ? "P0"
          : bucket.items.length >= 2
            ? "P1"
            : "P2";

      return {
        clusterId: `cluster-${key}`,
        theme: bucket.theme,
        platforms,
        ticketCount: bucket.items.length,
        avgRating,
        suggestedPriority,
        sampleQuotes: bucket.items.slice(0, 3).map((i) => `[${i.channel}] ${i.text}`),
        proposedSpecTitle: bucket.specTitle,
      };
    })
    .sort((a, b) => b.ticketCount - a.ticketCount || a.avgRating - b.avgRating);
}
