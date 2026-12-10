# M1 前端接入

BookingPage.vue 已接入搜索/插座筛选、预约、本人记录、开始前取消、签到、再预约、违约与待通知事件。ManagementPanel.vue 提供授权签到码展示、来源分页和教室/座位统计；后端独立检查权限范围。密码与令牌复用 D 内存会话，写重试保留幂等键；未知结果不假报成功。签到码在退出/教室变化/跨上海自然日时清空。

提醒只显示 WAITING_D / CANCELLED，尚未接入 D 真实投递。使用当前开放规则计算统计分母，签到时长是已签到预约的计划时长，不是实时在场测量。接手任务和验收边界见 docs/handoff/AI-M1.md、docs/implementation/m1-attendance.md。
