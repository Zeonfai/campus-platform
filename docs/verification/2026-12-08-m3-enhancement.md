# 2026-12-08：M3 物业报修切片 1 + 切片 2 真实验证

本记录仅列出本轮实际执行并通过的自动化测试、隔离破坏实验与浏览器端到端验证。用户于 2026-12-08 观看浏览器慢节奏全流程实时演示后，明确授权创建任务分支 `feat/m3-enhancements` 并提交推送；实际提交、推送与 GitHub Actions 平台结果以 GitHub 记录为准，不自动合并 `main`，亦不代表全组 PR 评审或云部署已完成。

## 本轮变更范围

- **切片 1（M3 前端完善与运维文档）**：
  - 新增 [MaintenancePolicyPanel.vue](../../apps/web/src/modules/m3/MaintenancePolicyPanel.vue)，对接既有 `GET/PUT /api/v1/maintenance-policies`，提供新建与版本化编辑（`expectedRevision`、UUID `Idempotency-Key`、409 冲突草稿失效冻结与历史快照提示）。
  - 升级 [WorkOrderPage.vue](../../apps/web/src/modules/m3/WorkOrderPage.vue)：新增 5 阶段流程进度条、工单版本号与冻结政策快照展示、`syncError` 中文诊断与恢复引导、`BLOCK_PENDING`/`RELEASE_PENDING` 轻量自动轮询、409 冲突操作锁保护、具备 `d.users.read` 时的候选账号下拉辅助、维修封锁保留既有 M1/M2 记录提醒及完整事件历史（含 `notification.delivered` / `notification.failed`）。
  - 更新 [apps/web/src/modules/m3/README.md](../../apps/web/src/modules/m3/README.md) 与 [NotificationsPage.vue](../../apps/web/src/modules/d/NotificationsPage.vue) 文案，新增 [M3 验收与运维恢复指引](../experience-m3-operations.md)。
- **切片 2（M3 → D 跨服务站内通知持久化投递）**：
  - 在 `packages/contracts/openapi.json` 新增 `POST /internal/v1/notifications`（`dispatchInternalNotifications`，全项目增至 64 操作：D 30、M1 16、M2 7、M3 11），在 `ResourceCoreClient` 新增 `dispatchNotifications` 并扩展 SDK HTTP 测试至 16 项。
  - 在 `resource-core` D 模块实现 `POST /internal/v1/notifications`：严格绑定 `sourceModule` 与 `M3_SERVICE_TOKEN`/`M2_SERVICE_TOKEN` 独立服务身份，校验 `eventKey` 命名空间前缀，跳过停用或不存在账号，按 `(userId, eventKey)` 幂等 `upsert` 写入 `d_notifications`。
  - 在 `workflow` 追加第 4 条迁移 `20261208000100_m3_notification_outbox`（SHA-256：`08eecf5c2e1b467dc66d65b61baf6ef5c08f5dcdeae9f8c005d651e6024fdbda`），新增 `m3_notification_outbox` 表（`workflow` 共 4 迁移 / 15 表，历史迁移未改写）；在报修创建、派单、完工、验收驳回、关闭与 SLA 超时升级同事务入队，由 `M3Worker` 在事务外经租约 + `leaseToken` fence + 退避重试投递并写入审计事件。

## 实际检查结果

| 检查 | 实际结果 |
| --- | --- |
| `bash tools/ci-check.sh` | 退出 0：全仓 10 组数据库与双服务测试套件及 `pnpm check` 全部通过 |
| `pnpm check` | 通过：64 操作全部实现且路由/schema 匹配、ESLint 0 警告、4 包严格类型检查、16 项 SDK 真实 HTTP 测试、全量构建及烟测通过（含修复 `MaintenancePolicyPanel.vue` 后的最终复跑） |
| `prettier --check`（本轮修改文件） | 通过：全部符合 Prettier 风格 |
| `pnpm test:workorders` | 14 组真实 PostgreSQL + 双服务 HTTP 验收全部通过（原 12 组 + 新增第 13 组生命周期通知与安全校验、第 14 组 SLA 通知断网重试/丢响应/重启去重） |
| `pnpm test:workflow:data` / `pnpm test:workorders:data` | 通过：4 条 workflow 迁移空 schema 重放形成 15 张表，重复 seed 保持 M2 与全部 15 张 M2/M3 表快照不变 |
| `pnpm test:database` / `identity` / `scheduling` / `workflow` / `booking-lifecycle` / `admin-management` | 全部回归通过（`identity:data` 5 迁移 22 表、`identity` 8 组、`scheduling` 7 组、`workflow` 8 组、`booking-lifecycle` 9 组、`admin-management` 11 组） |
| `prisma migrate diff` | `resource-core` 与 `workflow` 实际库与 schema 均为 `No difference detected.` |

## 隔离破坏实验（ENG-006）

- 目标产物：仅修改 Git 忽略的编译产物 `apps/resource-core/dist/modules/d/d.controller.js`（原 SHA-256：`9e0e6ddd958b4122d8adfa99ccc0dab1cd4f5c94b6583a529acb1448de2423d1`），临时将 `dispatchInternalNotifications` 中按 `sourceModule` 校验独立 `requireM3`/`requireM2` 的守卫放宽为 `requireWorkflow`。
- 结果：`pnpm test:workorders` 在第 13 组立即失败——`AssertionError [ERR_ASSERTION]: M2 service credential cannot spoof M3 notifications (200 !== 401)`，退出码 `1`。
- 恢复：`EXIT trap` 逐字节恢复备份，校验恢复后 SHA-256 为 `9e0e6ddd958b4122d8adfa99ccc0dab1cd4f5c94b6583a529acb1448de2423d1`（与原值一致），重跑 `bash tools/ci-check.sh` 全部通过。源码未做破坏性修改。

## 真实浏览器端到端验收与缺陷修复

在本地临时启动 `pnpm dev`（`http://localhost:5173`，使用隔离一次性测试账号并测试结束后定向清理）验证：

1. SLA 政策新建（`v1`）→ 编辑升版（`v2`）→ 报修表单加载新政策。
2. 报修提交（5 步进度条、`冻结快照 v2`、`版本 v1`）→ 下拉选人派单 → 维修员在 `/notifications` 收到“新维修任务已派发”并标记已读 → 开始维修封锁确认（自动刷新为 `维修中`，显示保留既有预约说明）→ 完工待验（维修员界面无验收表单）→ 管理员在 `/notifications` 收到“维修工单已完工，待验收” → 验收通过释放并自动变为 `已关闭` → 提交 5 分评价并核对处理历史含 `站内通知已送达` → `/notifications` 收到“报修工单已验收关闭”。
3. **实测发现并修复缺陷**：初测发现 `MaintenancePolicyPanel.vue` 保存成功后先赋值 `notice.value` 再调用 `beginEdit(result)`，导致成功提示条被 `beginEdit` 立即清空。调整执行顺序后在浏览器复验编辑生成 `v3`，确认绿色提示条（`政策“E2E 测试政策 V3”已保存为版本 v3...`）正常展示，且既有工单仍保持 `冻结快照 v2`。

## 已知边界与待办

- 本轮通知仅打通 D 站内通知（`/notifications`），真实外部投递渠道（邮件/微信等）仍待配置外部凭据与授权，不构成需求豁免。
- `RELEASE_PENDING` 遇原执行人永久停用/撤权仍保持挂起与 `syncError`，须恢复合法资格后由系统自动补偿。
- 用户本人人工体验验收、任务分支提交/PR 评审、GitHub Actions 平台运行及云部署仍待执行。
