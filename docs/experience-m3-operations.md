# M3 物业报修验收与运维恢复指引

本文档覆盖 `/work-orders`（含 SLA 维护政策管理）、M3 → D 站内通知联动以及异常同步场景的排查与安全恢复规范。所有规则与 [M3 维修方案](implementation/task-007-m3-workorders.md)、[M3 设计说明](../apps/workflow/M3-DESIGN.md) 及根规则 [AGENTS.md](../AGENTS.md) 保持一致。

## 1. 启动与测试账号分工

在 WSL 项目目录执行 `pnpm dev` 后打开 `http://localhost:5173/login`，按本机 `.local/demo-accounts.json` 查看密码（严禁外发密码或截入图片）：

| 演示账号 | M3 职责 |
| --- | --- |
| `demo-student-a` | 提交报修、封锁前本人取消、关闭后一次 1～5 分评价、查看报修关闭站内通知 |
| `demo-manager-a` | 管理 `demo-room-a`、派单/转派、独立验收（通过/拒绝）、查看新报修/待验收/SLA 升级站内通知 |
| `demo-department-a` | 维修人员样本：接受派单、开始维修（触发整室封锁）、提交完工、查看派单/验收驳回站内通知 |
| `demo-admin` | 全域管理与 SLA 政策维护（`m3.policies.write` ALL 范围） |

换账号前先点击侧栏“退出登录”；会话令牌仅保存在浏览器内存中，刷新后需重新登录。

## 2. 端到端业务与界面验收清单

1. **SLA 维护政策管理（`demo-admin`）**
   - 进入 `/work-orders` 下方“维修 SLA 处理政策”面板，点击“新建政策”创建独立体验政策（如 `demo-urgent`，响应/维修/验收时限均为 `1..43200` 分钟整数），确认保存后版本号为 `v1`，且提交报修表单的“处理时限”下拉立即可见。
   - 点击“编辑”修改该政策名称或时限，保存后版本号升至 `v2`，并确认已有工单详情仍展示创建时冻结的快照版本（`policyRevision` 不被改写）。
   - **并发 409 草稿冻结**：在两个标签页同时点击同一政策的“编辑”，先在标签页 A 保存生成 `v3`，再在标签页 B 点击保存；标签页 B 必须提示 409 版本冲突、保留当前输入供对照并**停用保存按钮**，直到重新点击列表“编辑”载入 `v3` 后才能再次提交。
2. **主流程与站内通知联动**
   - `demo-student-a` 对 `demo-room-a` 提交报修 → 切至 `demo-manager-a`，进入 `/notifications` 确认收到“收到新的物业报修工单”站内通知并可标记已读。
   - `demo-manager-a` 在 `/work-orders`（“管理范围内工单”）派单给 `demo-department-a` → 切至 `demo-department-a`，在 `/notifications` 确认收到“新维修任务已派发”。
   - `demo-department-a` 在“指派给我的工单”点击“请求封锁并开始维修”，观察状态从 `正在确认维修封锁` 自动刷新为 `维修中`；同时在 `/bookings` 验证该教室新预约被阻止，但既有个人预约保持原状并显示维修影响提示。
   - `demo-department-a` 提交完工（状态变为 `待验收`，教室仍保持封锁）；核对 `demo-department-a` 自身不能验收自己的维修。
   - `demo-manager-a` 在 `/notifications` 确认收到“维修工单已完工，待验收”；在 `/work-orders` 先测试**验收不通过**（状态回到 `维修中`、封锁不解除、`demo-department-a` 收到“维修验收未通过，请继续维修”通知）。
   - `demo-department-a` 再次完工后，`demo-manager-a` 点击“验收通过并申请恢复”，观察状态经 `验收通过，正在确认恢复` 变为 `已关闭`（确认 M1 来源已 `RELEASED`）。
   - `demo-student-a` 在 `/notifications` 收到“报修工单已验收关闭”，在 `/work-orders` 提交一次 1～5 分评价；再次进入详情确认无法重复评价，处理历史展示完整事件与 `站内通知已送达` 记录。
3. **封锁前安全取消与 409 冲突保护**
   - `demo-student-a` 新建一条工单后在 `等待派单` 或 `已派单` 状态执行取消，确认进入 `已取消` 终态；一旦进入 `维修中`/`待验收`，页面与后端均不允许普通取消绕过安全验收。
   - 在两个窗口打开同一工单详情，先在一个窗口完成操作推进版本号，再在旧窗口提交操作，确认触发 409 冲突并停用提交按钮，点击“刷新详情”后恢复一致状态。

## 3. 异常同步与运维恢复规范

### 3.1 `BLOCK_PENDING`（封锁同步未确认）
- **原因**：`workflow` 与 `resource-core` 之间出现瞬时超时、连接中断或服务重启。
- **系统行为**：`m3_outbox` 以固定 `operationId`、固定 `blockStartsAt` 与 `workOrderRevision` 退避重试，并查询 `/internal/v1/maintenance-blocks/{workOrderId}` 核对 `ACTIVE` 事实；超过 30 秒过期租约由 worker 自动接管。
- **运维处置**：检查 `resource-core` `/health/ready`、`M3_SERVICE_TOKEN` 两端配置一致性及 `RESOURCE_CORE_URL`，待依赖恢复后等待自动收敛；**禁止**为绕过等待而手工改库或要求用户重新建单。

### 3.2 `SYNC_FAILED`（封锁明确失败）
- **原因**：`resource-core` 明确返回 4xx 业务拒绝（例如维修人员在 `start` 提交后、封锁确认前被停用或撤销教室范围权限）。
- **系统行为**：`m3_outbox` 标记 `FAILED`，原失败命令与审计永久保留，工单进入 `SYNC_FAILED` 并显示脱敏 `syncError`。
- **运维处置**：管理员按 `syncError` 修复原因（如在 `/admin` 恢复维修人员合法资格）后，由当前指派维修人员在详情页点击“发起高版本封锁请求”，生成更高版本的新意图；不覆盖或篡改历史失败命令。

### 3.3 `RELEASE_PENDING` + `syncError`（释放待确认 / 永久撤权阻塞）
- **原因**：常见两类——① 瞬时网络故障（`RESOURCE_SYNC_UNAVAILABLE` / `RESOURCE_SYNC_TIMEOUT`）；② 原验收执行人已被停用或撤销 `m3.accept`/教室范围（`FORBIDDEN`）。
- **系统行为**：系统绝不假报工单 `CLOSED`，也绝不擅自更换 `actorId` 绕过权限；未知释放超过 24 次重试后转低频持续补偿（默认每 5 分钟，由 `M3_RELEASE_RETRY_DELAY_MS` 控制）；明确 4xx 释放失败保留原 `FAILED` 记录并追加更高版本的恢复意图。
- **运维处置**：
  1. 若为网络/服务不可用：恢复 `resource-core` 健康与服务凭据，等待自动补偿收敛。
  2. 若为 `FORBIDDEN`（原执行人失权/停用）：管理员须在 `/admin` 评估并恢复原执行人合法资格，随后系统自动完成来源释放并关闭工单。
  3. 严禁直接连接 `campus_core` 手工修改 `m1_resource_effects` 或直接将 `m3_work_order.status` 改为 `CLOSED`。

### 3.4 Outbox 积压排查（资源与通知）
- **资源同步 outbox（`m3_outbox`）**：检查长期滞留 `READY`（`attempts` 持续上升、`lastError` 非空）或 `PROCESSING` 且 `leasedUntil` 过期的行，结合 `operationId`（即请求 `x-request-id`）在 `resource-core` 日志定位上游失败原因。
- **站内通知 outbox（`m3_notification_outbox`）**：
  - 瞬时 5xx/429/超时会按指数退避重试（24 次后转低频），因 D 侧按 `(userId, eventKey)` 幂等 `upsert`，重放与丢响应重启均不会产生重复站内消息。
  - 若出现非重试 4xx `FAILED`（如配置错误或命名空间拒绝），核对 `M3_SERVICE_TOKEN` 与 `lastError`，修正配置并按正式运维流程评估补发。

### 3.5 已知边界与待办
- **外部提醒渠道**：当前已通过真实内部 HTTP（`POST /internal/v1/notifications`）接入 D 站内通知（`/notifications`），邮件、微信等真实外部投递渠道仍待后续提供凭据与授权后再接入，不构成需求豁免。
- **主数据归属变更**：当前教室归属院系与专属属性创建后固定；未来若放开修改，必须另行设计既有 M2/M3 工单的重授权与同步方案。
- **受影响预约联系**：维修封锁保留既有 M1/M2 记录并在 M1 个人预约页提示 `maintenanceAffected`（受影响签到免罚）；是否主动取消或改期仍需人工联系相关人员。
