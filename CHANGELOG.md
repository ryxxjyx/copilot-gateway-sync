## 0.4.17

- 保存冲突解决后自动续接当前 Profile 已确认的模型写入，无需重复应用；继续保护未保存编辑与其他配置。

## 0.4.16

- 记录原生安全组创建进度；保存冲突解决后，可重新应用并继续写入模型。旧版遗留空组可保留并在确认后另建安全组。

## 0.4.15

- 直接应用时自动检测新增或待恢复模型，无需先同步目录；没有通过检测的新增模型不写入配置。
- 在本机和 Remote-SSH 窗口均按当前 VS Code Profile 定位模型文件，切换目标时停止写入。

## 0.4.14

- 模型名称前显示目录状态：在最新网关目录中标 `+`，已下架的模型单独列出并标 `-`。不改变检测、应用或移除规则。

## 0.4.13

- 成功同步后只展示最新网关目录，应用时按需检测新模型；确认后才清理当前 Profile 的下架受管条目。

## 0.4.12

- 新建供应商默认勾选自动刷新和模板确认；单项检测超时默认 10 秒。保留已保存的开关和超时。

## 0.4.11

- 修正 Remote-SSH 窗口使用其他本地 Profile 时仍沿用旧模型文件的行为；显式应用按目标配置文件隔离绑定。

## 0.4.10

- 创建 Copilot 组后等待磁盘或编辑器更新；若仅本次新组待保存，保存当前模型文档并核对安全引用后再写入模型列表。其他未保存更改和磁盘冲突不会被覆盖，不改变全局保存设置。

## 0.4.9

- 点击应用时，若模型配置为空，先自动备份并从本地记录重建，再应用本次选择；不影响后台同步。

## 0.4.8

- 迁移结果通知不再阻塞面板；安装助手后的重载提示不再占用操作队列。

## 0.4.7

- 主包内置已校验的旧 ID 迁移助手，面板可直接启动。
- 新增当前 profile 空模型文件的预览与原子重建，不改变常规同步的严格解析。

# 0.4.6

支持已绑定连接原地轮换、分阶段恢复，以及单独安装的旧 ID 迁移助手。

# Changelog

## 0.4.5

- Set Marketplace publisher to jiangyx and add repository, homepage and issue links.
- Update the host-test extension ID to jiangyx.copilot-gateway-sync and add publication metadata regression coverage.
- Document that the publisher change creates a separate extension identity: old globalState and SecretStorage are not automatically migrated. No storage migration or runtime/default changes are included.
- Preserve earlier release packages under their original versioned filenames.

## 0.4.4

- Add an Open Gateway Model Management command link to the native extension settings description; reuse the existing single panel and retain the command-palette entry.
- Clarify that the retained legacy interval setting is not consumed; actual automatic refresh is configured per provider in the panel.
- Preserve provider data, templates, SecretStorage and startup/refresh behavior; opening the entry adds no detection or apply action.
- Add manifest and isolated-host single-panel regressions, and synchronize the host version assertion.

## 0.4.3

- Prefill new providers with messages, 1000000 context and 256000 output tokens; leave maximum input and default effort unset.
- Enable tool, vision and thinking template switches with low/medium/high/xhigh/max effort candidates, without claiming verified support.
- Preserve saved templates/overrides and explicit template confirmation; add default, persistence and UI regression coverage.

## 0.4.2

- Append /v1 to base URLs when missing; avoid duplication and normalize trailing slashes.
- Use the same normalization for discovery, probing, generated Copilot URLs and saved-provider address comparisons.
- Add loopback HTTP and URL normalization regression tests.

## 0.4.1

- Lower the installation engine range to VS Code ^1.80.0, including 1.135.0; older host versions are not all individually certified.
- Build for Node 16.17 and bundle HTTP/structured-clone fallbacks for missing extension-host globals.
- Preserve Webview progress/cancellation when native progress notifications are unavailable.
- Check Copilot native group commands before creating configuration, without plaintext-key fallback.
- Add compatibility range, HTTP redirect-safety and missing-command/progress regression tests.

## 0.4.0

- Recover extension-owned Copilot entries after remote refresh/restart when their endpoint matches the bound gateway.
- Keep true same-ID manual entries with a different endpoint protected from overwrite.
- Report concrete conflicting model IDs instead of a generic sync failure.
- Add endpoint ownership recovery regressions.

## 0.3.8

- Treat an already-removed managed Copilot group as clean during provider deletion.
- Continue rejecting same-name ambiguity and changed secret references.
- Add regression coverage for missing-group cleanup.

## 0.3.7

- Add confirmed deletion of the active provider, disable refresh before cleanup and remove extension-owned model entries and stored key.
- Preserve unowned models, unrelated settings, Copilot groups and their independent secret references.
- Retain disabled records on failure with stage-specific errors and retry support; choose another active provider after deletion.
- Add deletion, restart, failure, scoped cleanup and UI regression coverage.

## 0.3.6

- Remove discovery source and provider ID controls; consistently use OpenAI-compatible /models discovery, including legacy stored sources.
- Merge Detect/Cancel into one state-aware toolbar button; retain cancellation when reopening the panel or running per-model detection.
- Preserve individual model API protocols, user limits and existing detection behavior.
- Add UI toggle and legacy discovery migration regressions.

## 0.3.5

- Preserve completed model results when another model triggers batch cancellation, authentication failure or rate limiting.
- Apply eligible models independently; preview skipped models and reasons instead of aborting the entire batch.
- Keep stale/incomplete/default-effort safeguards, and display persistent application outcomes beside the model list.
- Add batch-detect-to-top/row-apply regression tests using loopback HTTP and isolated Copilot JSON files.

## 0.3.4

- Unified per-model pipelined detection: reuse current protocol checks, compare alternatives only when needed, run efforts once.
- New numeric preferences: global concurrency 1–128 (default 32), per-model 1–32 (default 8), timeout 1–600 seconds; preserve saved preferences.
- Reduce main actions to Sync / Detect / Cancel / Apply / Remove; apply and remove respect filter scope and explicit confirmations.
- Distinguish policy-omitted checks from failures/skips; incremental indexed result rendering and throttled progress notifications.
- Add same-coverage loopback performance benchmark, unified runner and five-action UI regressions.

## 0.3.3

- Opt-in three-protocol comparison with nine bounded text/tool/image requests per model and isolated result matrices.
- Share per-model concurrency across protocols, preserve text gates, cancellation and no-retry rate-limit handling.
- Recommend capability-complete protocols before latency; retain current protocol within 20% and never auto-apply incomplete comparisons.
- Confirm protocol-only application, preserve limits, reject stale configuration and unverified explicit reasoning defaults.
- Add protocol scoring, loopback HTTP, scheduler and Webview regressions and isolated host verification.

## 0.3.2

- Keep limit edits on save/sync failure; explicit acknowledgements, inline errors and draft protection.
- Persist local model/template settings before Copilot sync and expose pending sync errors and retry.
- Save templates independently of model discovery; accept K/M token units and display effective input budget.
- Preserve partial gateway limit metadata; preview and apply all available gateway maxima without guessing unknown limits.
- Add limit persistence/restart, isolated JSON write and Webview regression tests; show active version in panel.

## 0.3.1

- Fair bounded request scheduler: default global concurrency 4, per-model cap 2, text-first gate and configurable timeouts.
- Incremental Webview results, real processed/skipped progress, local elapsed timers and cancellable VS Code notifications.
- Wire local detection preferences; preserve forms and expanded result details during progress updates.
- Stop new requests on authentication/rate-limit errors without retry; cancellation also aborts in-flight work after a rate limit.
- Add xhigh/max candidates without asserting verified support or automatically changing reasoning settings.
- Add scheduler, cancellation, timeout, DOM regression tests and loopback HTTP benchmark; isolated VS Code host harness.

## 0.3.0

- Default full probes for text, function-call structure, synthetic image recognition and each declared/candidate reasoning effort.
- Per-capability results, bounded probe budgets, cancellation and opt-in application of positive tool/vision results.
- Reasoning effort defaults via native model settings; preserve independent input/output/context metadata.
- One-click full detection, add-all and remove-all with explicit filter scope.
- Mock protocol tests and real-host batch/default-setting verification.

## 0.2.0

- Fixed extension activation: statically bundle the jsonc-parser ESM implementation.
- Default to general /models discovery without OpenCode dependencies.
- Add multiple gateways, user templates and per-model capability overrides.
- Add explicit model selection/removal; refresh never re-adds removed models.
- Locate the active VS Code profile using its native model configuration document.
- Add secure group ownership, JSONC updates, locks, bounded backups and Windows file-busy retries.
- Verify real extension-host panel creation and model selection/removal against a local mock gateway.

## 0.1.0

- Added a VS Code Webview for `url_base`, API Key, provider source and sync interval.
- Added OpenCode metadata conversion and OpenAI-compatible `/models` fallback.
- Added incremental Copilot custom endpoint synchronization with SecretStorage-backed setup.
- Added manual, fee-warning model probes with per-model status.
