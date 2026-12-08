# M3 物业报修前端模块

本目录承载 M3 物业报修与 SLA 政策管理前端页面及局部组件：

- `WorkOrderPage.vue`：路由 `/work-orders`，覆盖故障上报、本人/管理范围/指派给我的工单列表筛选、工单详情与阶段进度、政策快照与版本号、派单/转派（具备 `d.users.read` 时辅助选人，同时保留手动输入账号 ID）、开始维修与封锁确认、完工、独立验收（通过释放/拒绝回维修）、封锁前安全取消、关闭后一次评分、409 冲突刷新保护、`syncError` 诊断与完整处理历史（含站内通知投递记录）。
- `MaintenancePolicyPanel.vue`：嵌入 `/work-orders` 的维修 SLA 政策管理面板，对接 `GET/PUT /api/v1/maintenance-policies`，支持新建与版本化编辑（`expectedRevision`、UUID `Idempotency-Key`、409 草稿失效冻结与历史快照提示）。

约束：
- 业务 DTO 统一从 `@campus/contracts/api` 导入，不手写复制契约类型。
- 前端按钮展示仅用于交互引导，权限、管理范围与状态机合法性全部由后端二次验证。
- `BLOCK_PENDING` / `RELEASE_PENDING` / `SYNC_FAILED`、409 与 503 必须如实展示，未确认资源变更前不得显示最终成功。
