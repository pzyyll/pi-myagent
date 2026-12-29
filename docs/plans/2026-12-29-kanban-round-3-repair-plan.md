# Kanban 第三轮修复计划

执行人：agy。基线：`feat/kanban-orchestrator` 的 `cff943b`。依据：[原实施计划](2026-12-29-kanban-orchestrator-plan.md) 和第二轮验收。上轮专项测试 28/28 通过，但未证明真实 AI 能完成派发、绑定和审批。此文是执行清单，不是通过报告。

只修复 R01–R10。先完成 P0，再处理执行上下文、模式、唤醒和外部输入，最后验收。保持默认手动模式。不得在日常实例试运行，不推送、不发布、不变更真实密钥。不得将提示词当作授权。

## 执行与测试

从仓库根目录运行。下文源码与测试路径相对 `roam/kanban/`。每项先在指定测试文件中通过真实入口复现一个失败，再做最小修复，重复同一命令并提交相关文件。不要通过直接改存储、注入内部 ID 或跳过权限检查让测试通过。以下命令以 R01 为例，其他项替换末尾文件名。

```bash
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 --test-force-exit roam/kanban/test/integration.test.ts
```

## 第一阶段：审批与授权（P0）

### R01 使过期审批失效

- [ ] `test/integration.test.ts`：真实 Tasks Goal 达到 100% → Review → 发起 Inbox 验收 → 重开至 0% 且有 1 项待签核 → 批准旧请求。分别在下次同步前后执行，均不得进入 Done。
- [ ] 修改 `integrations/tasks.server.ts`、`approvals.server.ts` 和 `server.ts`。将审批绑定到卡片版本、执行代次、Goal 版本及证据摘要。工作回退、待签核、证据替换或改绑均使旧请求失效。消费审批时重读 Tasks，读失败禁止执行；提交时核对版本并防重复消费。直接验收和拖动也要经过相同校验。
- [ ] 完成后重新提交，旧批准仍无效；新请求由指定人批准后只执行一次。Tasks 人工签核不能由 Inbox 替代。

### R02 让 AI 发起的审批到达指定人员

- [ ] `test/integration.test.ts`：用 Orchestrator 身份发起请求，由指定人员通过原生 Inbox 回答。覆盖未配置、其他人回答、审批人撤权、过期和重复回答。
- [ ] 在 `contract.ts`、`web.tsx`、`server.ts`、`approvals.server.ts` 接通授权管理员配置的 `approverPersonId`。根据真实人员身份选定接收者，执行时重查权限。缺少有效人员则提示配置，不生成无法回答的请求。AI 不能指定替代审批人或自批。

### R03 在实际发送前强制检查权限

- [ ] `test/integration.test.ts`：只读绑定、目标不属于该项目、缺少发送权限、排队后撤权和重启后重试均不得向目标会话投递。另测有效授权只发送一次，忙碌 Goal 不被替换。
- [ ] 在 `server.ts`、`dispatch.server.ts`、`policy.server.ts`、`recovery.server.ts` 统一检查首次发送和每次重试。持久化原授权人及绑定代次，核对真实项目、目标 Session、发送权和工具限制。缺失历史授权记录时禁止重试。无法强制只读时拒绝派发；未隔离高权限工具的 Worker 不得接受外部事件自动派发。拒绝须留下脱敏原因。

### R04 统一写入响应与读取权限

- [ ] `test/integration.test.ts`：看板编辑者无目标 Session 读取权时修改优先级，对比即时响应及订阅。再测操作期间撤权。使用可识别的测试证据，断言响应、错误及活动记录均不泄露。
- [ ] 在 `server.ts` 复用订阅的权限过滤，逐项检查 `contract.ts` 中返回卡片的创建、修改、移动、归档、恢复、验收、退回和绑定操作，包括嵌套 `card`。不允许的操作直接拒绝，允许的操作只返回当前可见字段。验证有权者仍可看到证据。

## 第二阶段：执行与恢复（P1）

### R06 提供可信派发上下文

- [ ] `test/dispatch.test.ts`、`test/integration.test.ts`：仅从实际收到的消息提取 `cardId`、`dispatchId`，使用 Worker 的 `kanban_bind_goal` 绑定自建 Goal。覆盖伪造、其他 Session、过期派发和重复调用。
- [ ] 修改 `dispatch.server.ts`、`worker.ts`、`server.ts`。将服务端生成的稳定 ID 与不可信事件正文分隔，展示编号不能代替 ID。服务端核对调用方、当前派发和 Goal 归属；同次重试保持幂等。

### R09 阻止旧 Worker 继续更新

- [ ] `test/integration.test.ts`：从 A 改绑 B，再改回 A；旧 Goal 的进度、证据、阻塞、延迟审批与重试均不得影响新执行。重启后仍成立。
- [ ] 在 `store.server.ts`、`server.ts`、`integrations/tasks.server.ts` 保存和核对绑定代次、项目、Session 和派发 ID。撤销或改绑时停止旧同步和待发送任务。保留可审计历史，不自动转移 Goal；重新派发后只接受新代次。

### R07 区分三种运行模式

- [ ] `test/orchestrator.test.ts`、`test/integration.test.ts`：分别通过工具和直接服务端调用测试三种模式。权限降级后重试不得沿用原模式。
- [ ] 修改 `policy.server.ts`、`server.ts`、`tools.ts`。Manual 禁止 AI 自主操作；Suggest 只允许读取可见内容和提交建议，不得派发、验收或归档；Limited 仅执行明确授权的动作。未配置即拒绝。重要操作仍须人审，删除仅限人工。已有人工操作按原权限保留。

### R08 可靠唤醒 Orchestrator

- [ ] `test/recovery.test.ts`、`test/integration.test.ts`：分别触发事件、阻塞、证据、Goal 完成、进入 Review 和审批结束。模拟发送失败、发送期间发生新变化、进程重启；恢复后无需新事件即可收到通知。
- [ ] 修改 `ingest.server.ts`、`scheduler.server.ts`、`server.ts`、`store.server.ts`。状态变更和待唤醒记录一起持久化。按稳定请求 ID 重试，成功后仅确认已发送版本。合并重复通知，失败退避；不因无变化的周期同步重复唤醒。遵守运行模式和撤权限制。

### R05 接入真实 Event Center Provider

上游已在 `my-agent` 本地 `main` 提交 `31f56d8`。参考 `event-center/adapters/pi-roam/contract.server.ts`、`README.md`、`tests/go-e2e.test.ts`。上游测试不能替代 Kanban 验收。

- [ ] 新增 `test/event-center.test.ts`。先验证没有 Provider 时手动建卡正常。再在隔离 Pi 中加载真实插件，使用本地 Go 服务和临时 PostgreSQL，发送签名 Webhook。不得由测试手动调用 Consumer 或直接注入卡片。
- [ ] 先验证构建依赖：`@event-center/pi-roam/contract.server` 是私有包导出，尚未发布。用隔离测试安装验证与本仓 Pi 版本兼容。不得提交机器绝对路径、相邻仓库依赖或复制私有实现。若缺少可移植的契约分发方式，先报告具体阻断和方案，继续其他项，不得改用直连 SDK 或声称已接通。
- [ ] 修改 `integrations/event-center.server.ts`、`server.ts`、`ingest.server.ts`、`README.md`。只在服务端按固定插件名获取 `EventCenterProvider`，设置 `readyTimeout`，不硬性依赖运行中的 `event.center`。插件名不是认证凭据。只订阅获授权的来源，复用全局 Vault，不新增 Token 配置。
- [ ] `ensureConsumer` → `subscribe` → 可取消的 `claim`。以事件 ID 去重，卡片、去重记录及唤醒一起持久化后才 `ack`。写入失败 `nack`；提交后 ACK 失败只重试确认或等待重投。断线退避，卸载取消轮询。不得把租约或密钥写入页面、日志或模型上下文。
- [ ] 验证重复投递、写入失败、提交后重启、断线重连、来源撤权、已删除卡片不复活。核对上游投递状态和看板卡片数量，同源 Session 消费不受影响。

## 第三阶段：真实闭环（R10，P1）

- [ ] 在 `test/integration.test.ts` 和 `test/recovery.test.ts` 补充可重复的隔离回归。在 `README.md` 记录真实演练步骤。独立标记真实模型结果，不将脚本代替 AI 的运行计入通过。
- [ ] 使用隔离实例、获授权的测试项目、指定审批人和已批准的模型预算。未授权时先完成非付费检查，列出缺失条件，不调用收费模型或生产服务。
- [ ] 浏览器关闭时发送签名事件。核对自动建卡、Orchestrator 唤醒、授权派发、真实 Worker 自建或复用 Tasks Goal、绑定、回报证据、同步至 Review。等待审批时重启服务，重开 Goal，确认旧批准无效。重新完成后由指定人员在 Inbox 批准新请求，核对 Done 和归档。不得由测试代码代建 Goal、代填 ID 或代发审批。
- [ ] 提交脱敏时间线，关联事件、卡片、派发、Goal 和审批 ID，记录重启点、授权拒绝、ACK 及最终状态。区分真实模型、真实本地服务和外部 GitHub；本地签名请求不是公网 GitHub 验证。

## 交付检查

```bash
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 --test-force-exit "roam/kanban/test/*.test.ts"
node --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=120000 --test-force-exit test/pages/kanban.test.tsx
mise run check
mise run test:roam
mise run test:roam:page
git diff --check
```

逐项返回 R01–R10 的状态、提交、失败复现、修复后证据和剩余风险。报告命令退出码、耗时、失败与跳过项。上轮两个格式问题、Bash 预算失败和 300 秒超时须单列复核，不擅自修改无关文件。P0 未通过不得启用自动派发。R05 或 R10 缺少证据时不得宣称完整交付。
