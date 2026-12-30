# Project configuration · 工程配置

## 先确定工程入口

KMP 工程使用 [agentic.config.example.yaml](../agentic.config.example.yaml)。JavaScript 和 Android 项目也可通过根目录 DevFlow CLI 生成本地检查清单。下列设置仅供定制 React Native 参考适配器的团队使用。

## React Native reference adapter

Copy [reference.example.json](reference.example.json) outside both the framework and the checkout being evaluated. Set `AOS_REFERENCE_PROFILE` to its absolute path for the control plane and every participating worker before startup. Keep the file under the control of the operator. The same values are used when preparing and checking signed artifacts. A profile cannot provide commands, executable paths or credentials.

| Field | Meaning |
| --- | --- |
| `appId` | Shared app identifier expected by the Android and iOS reference targets |
| `androidActivity` | Qualified Android launcher activity |
| `iosProduct` | Xcode project and workspace stem, app directory and executable stem |
| `iosScheme` | Xcode build scheme |
| `shared` | Optional approved source and test SHA-256 pairs, keyed by `client`, `media`, `numeric`, `command` or `campaign` |
| `pods` | Optional complete lock, spec and archive digests for the supported RN dependency set |

Use [the strict schema](../packages/core-types/src/reference-target.ts) for accepted fields. Without independently reviewed fingerprints, dependent shared-code checks fail closed. Without a registered Pod lock, the iOS build requires an unchanged lockfile. Pin files from an approved baseline only. No app registry, signing identity, client repository or prior release evidence ships here.

参考适配器约定目录 `apps/reference/RN`、`apps/reference/Android` 和 `apps/reference/iOS`，使用 Android developDebug、iOS Debug 及通知扩展。配置应用标识只改变目标身份。模块规则、测试入口、通知扩展和构建脚本仍需按工程审核适配。不要把签名材料或真实配置提交到本仓库。KMP 示例独立运行。
