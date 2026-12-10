# 2026-12-10 M1 Git 集成记录

用户授权将本次 M1 工作推送远程分支并合并。本记录只记真实操作，不将该授权写成另一成员的评审或完整页面验收。

## 版本差异与提交范围

- 仓库：`https://github.com/Zeonfai/campus-platform`。
- 原工作目录分支：`feat/m1`，起点 `6776742`，与当时 `origin/feat/m1` 一致。
- 本轮 fetch 成功后，`origin/main` 为 `afdb19f`，已合并 D 通知和 M2 政策页面工作。
- 实际本地源码更接近初版 `74822b9`。相对原分支 HEAD 的整目录差异有大量 D、CI、旧 M1 和历史迁移删除，不能全部作为本次 M1 工作提交。
- 在隔离 worktree 中，以 `74822b9` 建立 `feat/m1-attendance-local`，只提取 M1 前后端、两条 M1 迁移、M1 测试和文档，以及必要的契约、D 资源读取方法、演示授权与校验脚本变化。原工作目录及其私密配置保持原样。
- 不包含 M2/M3 业务或数据库修改，不删除 D 管理/通知、CI 或任何历史迁移；此前 Windows 启动器和 M3 测试等待调整未纳入本分支。

## 合并前必须处理的差异

| 部分 | 远程已有版本 | 本地切片 | 集成约束 |
| --- | --- | --- | --- |
| M1 签到/扫描 | BookingLifecycleService、BookingOperationsService 及其 worker | SchedulingService、AttendanceWorker、ReportingService | 同一路由和状态有重叠，不能同时注册或覆盖已有行为 |
| 签到模型 | `20261023000100_m1_lifecycle` 已添加 checkedInAt、nextActionAt、violationAt 等字段 | 两条 20261210 迁移再次添加这些字段 | 不能直接串联执行；须人工决定保留方案并设计兼容性迁移，不能改写已共享迁移 |
| 每日码 | m1_daily_codes，8 位码 | m1_room_codes，16 位码 | 须统一模型和契约，不能留下互不一致的展示/校验路径 |
| 提醒 | M1 经 D 模块接口持久保存站内通知和投递任务 | M1 持久 WAITING_D/CANCELLED 意图 | 保留远程 D 能力，明确如何复用与迁移；不得退回 D 占位 |
| 维修与政策 | 已有政策快照、禁用/维修免罚和签到限制等行为 | 本地旧基线方案不同 | 需要人工复核行为差异和对应测试，不能只解决文本冲突 |
| 统计/来源 | 远程已有运营页、来源与统计接口 | 本地新增座位统计/利用率和另一套分页 | 须统一前端、DTO 和 OpenAPI，保留其他模块已有契约 |

## 本轮检查与结果

本地切片的此前业务验证见 [M1 验证记录](2026-12-10-m1.md)。本轮只做提取范围、源码一致性、结构、Git 差异和合并检查，不将旧回归结果作为远程集成验证。

实际已运行：

- 已提交 M1 切片：`03c85ff`，32 个文件，0 个删除；提交身份明确为 Codex，不冒用用户或评审者身份。
- 结构检查通过：5 个包、62 操作，其中 46 已实现、16 占位，路由与 schema 引用解析正常。
- 22 个源码/迁移/测试文件与此前本地实现逐字一致；OpenAPI 仅整理了格式，JSON 语义与本地实现一致；24 个文档链接可解析。
- `git diff --cached --check` 通过；暂存范围无 M2/M3、D 管理页面、CI 或私密配置文件，检查未发现本机四份配置与演示账号文件中的私密值进入暂存内容。
- `git merge-tree --write-tree --name-only origin/main HEAD` 返回 1，确认以下 11 个冲突文件。此操作未向工作目录写入冲突文件，也未开始实际 merge/rebase；已停止合并，不处理冲突或写入 main。

```text
apps/resource-core/prisma/schema.prisma
apps/resource-core/src/modules/m1/AGENTS.md
apps/resource-core/src/modules/m1/m1.controller.ts
apps/resource-core/src/modules/m1/m1.module.ts
apps/resource-core/src/modules/m1/scheduling.service.ts
apps/web/src/modules/m1/BookingPage.vue
docs/api-contract.md
docs/handoff/AI-M1.md
docs/tasks.md
packages/contracts/openapi.json
tools/verify-identity-data.mjs
```

已成功推送到远程 `feat/m1-attendance-local`，首次推送包含 `03c85ff` 和 `783d8b4`；已通过 `git ls-remote` 核实提交一致。原远程 `feat/m1` 仍为 `6776742`，`main` 仍为 `afdb19f`。本记录的推送结果补充单独形成后续文档提交，不改变业务代码。

已创建 [草稿 PR #4](https://github.com/Zeonfai/campus-platform/pull/4)，方向为 `feat/m1-attendance-local` → `main`，供人工查看实现差异和冲突。PR 保持草稿，未申请或伪造另一成员评审，未自动合并。

合并未完成。没有完成完整浏览器人工验收或另一成员评审。即使人工消除了文本冲突，也须先处理上述迁移和行为重叠，再在隔离环境验证，不能直接将本地两条迁移叠加到远程数据库。本轮未启停开发服务、重初始化环境或执行数据库迁移。

项目 `AGENTS.md` 要求：**“代码冲突由人处理，AI 遇到冲突应停止该合并操作并报告。”** 如合并检查发现冲突，本轮停止合并，不自动选择任一实现覆盖另一实现。
