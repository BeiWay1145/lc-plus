# LoreCodex Plus (LCP)

面向 SillyTavern 的独立角色扮演扩展，与 [LoreCodex](https://github.com/lena13144/lorecodex) 配合使用。LCP 根据当前场景、聊天分支和人物知情范围，为这一轮对话挑选合适的材料，生成演绎指导。

> **v0.28.1 开发预览** · 本仓库公开联调源码，尚未正式发布。请只在隔离的测试实例中试用，避免接入日常使用的酒馆和存档。

## 当前功能

- 创建、编辑和预览场景档案，按地点和动态事实调整取材。
- 按人物和场合选取档案片段，结合关系、记忆和已确认的经历生成指导。
- 通过 LC 处理器接口追加指导，在获得许可后省略相应原幕。支持检查处理回执和模型调用记录。

## v0.28.1 · 前文消歧与回包校验

选材会结合前文区分代词、旧约和相似物品。模型若在同一个对象里重复输出 `keys` 字段，整份结果按无效处理。沿用下方第 1 版接口及重试预算。

公开测试通过 227 项，含 39 项语义选材测试。隔离酒馆五组模拟回归通过，覆盖独立许可、空选、同轮指导、重试封顶和卡侧本地回退。

另用七组虚构短目录做单次对照，每组只有三项。本地排序与预期完全一致 4 组，Buddy DeepSeek V4.1 Flash 经 CLI 桥接命中 7 组。六次非空结果都接续指导并进入模拟正文请求，空选未调用指导。这组小样不能推断长期准确率。指导中出现过把旧约沿用到本轮、从单次经历推断稳定性格的情况。卡侧应区分历史先例与当前事实，保留本地底稿。

## v0.28.0 · 独立语义选材

在 **本局档案 → 设置 → 模型设置** 里单独开启「独立语义选材」，核对连接和发送范围后保存。升级默认关闭。有选材许可时，接入卡可将本轮输入、必要前文和筛过的公开短目录发给指定连接。无需人物焦点。选材只返回有序键，卡侧按权限回读实际资料，再决定是否另调人物指导。LCP 不自动注入目录、决定人物登场、修改存档或递归激活世界书。

选材、人物指导和提炼分别授权。选材可独用快捷连接，也能设置独立模型链。选材的 **额外重试上限 N** 默认为 0，可设 0～3。总次数包括备用，最多 1 + N。快捷模式按 N 重试。使用模型链时还须开启自动切换，并且每项受自己的次数限制。N 为 0 时最多发一次，不能在失败后再投备用。所有尝试共用一个截止时间。

### 接入方式

在当前生成已成功领取并认领提示守卫后调用。先保留卡侧本地取材。以下变量由卡侧提供，`isCurrent` 须复核生成身份、目录修订、分支、权限及取消状态。

```js
const api = window.LCPlus;
const caps = api?.capabilities?.();
if (caps?.semanticSelection === 1 && caps.selectionGrantId) {
  const ticket = api.submitSelection(scope, {
    generationId, generationType, guardId, signal,
    grantId: caps.selectionGrantId, idempotencyKey, catalogRevision, deadlineMs,
    query: '去刚才约好的地方。', context: '刚才约好在钟表铺见。',
    candidates: [{ key: 's1', text: '阅览室' }, { key: 's2', text: '钟表铺' }]
  });
  const result = await ticket.result;
  if (result.status === 'success' && isCurrent(scope, catalogRevision)) {
    addVerifiedReferences(result.keys);
  }
}
```

- 能力位 `semanticSelection: 1`，用 `selectionGrantId`、`selectionLimits`、`selectionRetries` 检查现状。每次同步后重读。使用 `revokeSelection()` 单独停用。需要指导时复用同一已认领 guard 并改用指导的 `grantId` 调用 `prepare`。不要再次 claim。
- `generationType` 只接受 normal、regenerate、swipe。幂等键与目录修订为非空短字符串。deadlineMs 为绝对毫秒时间，最多 60 秒。请自行给后续指导和正文留出余量。变更目录时立即执行 `ticket.cancel()` 或中止 signal，丢弃迟到结果。同一 guard 重复提交相同请求复用一张票，不能换键追加发送。
- 输入最多 2000 个 Unicode 码点，前文 4000，候选 96 条，每条 200，摘要合计 12000。短键为 1～64 位英文字母、数字或 `_.:-`，同目录唯一。只发送 query、context、候选 key 和 text。卡侧在提交前排除秘密、私人备注、其他分支和未公开标题。
- 仅接受形如 `{"keys":["s2"]}` 的结果，最多 16 个有序且唯一的目录键。空数组也是成功，保留本来就成立的事实。未知键、重复、额外字段或错误结构不得进入正文。
- 无许可、预览、Quiet、空目录不发请求。取消、失效不重试。短暂 502/503、明确未启动、无效输出可按剩余额度重试。429 遵守网关冷却，只有已获许可的独立网关可以在冷却时接手。超时、拒绝、送达不明直接停止。
- 终态故障由 LCP 统一提示一次，`fallbackUsed` 表示选材转回卡侧预留底稿。卡侧不要重复弹窗、自动重试或把回退当作成功空选。查看 `attempt`、`requestsSent`、`waitMs`（首次出队等待）、`elapsedMs`、`reportedUsage` 和 `partialUsage`。用量缺报不等于免费。

## v0.27.0 · 公开情境合并与原幕冲突审查

v0.27.0 不新增模型用途或独立情境请求。卡侧决定哪些剧情入口可见、哪些事实成立，并负责最终注入和入账。LCP 只将一段公开情境并入已有的人物指导，另在本地逐幕核对 LC 提供的原幕。

### 复用人物指导

先探测 `capabilities().contextReceipt === 1`。在已经取得本轮 guard 并完成 claim 的卡侧人物指导调用中添加以下字段。仅提供焦点人物和听众都可知的当下事实，不要提供隐藏条件、未来结果或原幕。

```js
const result = await api.prepare(scope, {
  ...guidanceQuery, // 已有的 generationId、guardId、grantId、焦点与知情范围
  owner: 'card', target: 'guidance',
  publicContext: '站台已经关闭，值班员刚才听到公开广播。',
  contextPolicy: 'optional', contextBudget: 120
});
```

- `publicContext` 最多 300 个 Unicode 码点。独立的 `contextBudget` 取 0～300，默认 300。超预算整段省略，超过硬上限或空白输入仍拒绝。不会截断否定句或挤占人物取材字数。
- 缺少摘要许可时，默认严格模式沿用原拒绝行为。`optional` 可省去摘要，继续使用已获准的人物资料。失效的 guard、个人主观记忆模式和 RP 直投仍受原约束。没有人物材料时不会单发摘要。Quiet 不发起指导。
- `result.contextReceipt` 的 `provided`、`included`、`sent` 分别表示提供、纳入调度票和至少一次启动请求。`chars` 为提供的码点数。`reason` 可为 `included`、`budget`、`not_authorized`、`no_material`、`quiet`、`stale` 等。请求启动不证明对端收到或正文采纳。过期结果即使已发出也应丢弃。

### 逐幕核对

先探测 `capabilities().sceneReview === 1` 和 `sceneOmission`，并在生成前订阅。卡侧应先同步当前路径的 `canon`、`canonAsOf` 和有效公开事件修订。无需为本地审查开启原幕演绎。

```js
const unsubscribe = api.subscribeSceneReview(event => {
  if (event.epoch !== scope.epoch || !isCurrent(scope)) return;
  if (event.stage === 'reviewed') inspectBeforeCommit(event.items);
  if (event.stage === 'committed') reconcile(api.sceneReceipt(event.requestId));
});
// 卡侧卸载时调用 unsubscribe()
```

- 回调同步触发，宿主不会等待监听器的异步操作。上例的核验及处理函数由卡侧提供。`sceneReceipt()` 保留旧形状，传入 LC 的 `requestId` 可查看最近 32 个请求的分项快照，切换聊天清空。
- `items[].status` 描述原幕与本局事实的关系。只有 `diverged` 是已确认冲突，`unknown` 不代表相容。`reason` 标记 `carry`、`no_permission`、`not_authorized`、`missing_replacement`、`budget` 或 `proposed` 等。首幕命中 carry 仍可检查后续原幕。
- `unresolved` 保留未确认解决的冲突，包括待提交的替换。收到提交回执后，只有 LC 确认提交、接受追加并实际省略该幕才标记 `omitted`。部分成功时仍须逐条检查 `kept` 等原因。检查阶段不发送原幕，独立原幕演绎仍需单次许可。
- LC 未调用处理器、未提供相关原幕、Quiet 或作用域失效时，不能从没有回执推断安全。卡侧仍须在来源端过滤剧透。审查没有拦截或改写最终正文请求的权限。

## v0.26.2 · 自动重试和备用切换

**升级后默认关闭。** 只用快捷连接或只想手动换模型时，原设置继续有效。要自动切换，请打开 **本局档案 → 设置 → 模型设置 → 命名连接与备用模型链**，勾选「当前分支使用模型链」和「允许本分支的托管请求自动重试和切换备用连接」。按用途排列连接，核对发送范围后勾选确认，保存并应用。备用服务可能收到同一份材料并另行计费。

例如，给提炼配置 A 额外重试 1 次、B 额外重试 0 次。A 返回 502，短暂退避后再次请求 A。若这次返回 503，再尝试 B。三次发送共用原截止时间，角色卡只收到一次最终结果。每个连接允许额外重试 0～3 次，整张票最多尝试 8 次。普通用途的单项 0 次仍可转到下一个已启用连接。语义选材另有总上限。

| 情况 | 处理 |
| --- | --- |
| 明确未启动，或临时 502、503 | 在剩余预算内退避重试，再按顺序切换。每次都重新检查来源、许可、截止时间和额度 |
| HTTP 429 | 按 Retry-After 冷却，缺失或无效时默认 60 秒。相同协议、主机、端口的模型和路径共享冷却。当前项还有重试且来得及就等待，否则只可改投已确认且未冷却的独立网关 |
| RPM、TPM 或外部预约回报的全局限额 | 所有连接共同遵守，换模型不能绕开 |
| 拒绝、参数错误、超时、送达不明、输出无效 | 停止，不自动重发。首选密钥缺失时也不会擅自换服务 |
| 重抽、撤销、切分支、取消 | 终止失效票。正常翻楼期间提炼暂停，验证通过后才可继续 |

适用于 LCP 托管的指导、纪要、行动建议、提炼和单次原幕演绎。手动工具、连接测试、外部预约、酒馆正文和独立插件不参与。提示沿用三档偏好，按同一张票更新，确认和查看记录都不会重发。

卡侧通过 `capabilities().automaticFailover === true` 探测能力，实际启用由玩家按分支决定。用 `callStatus` 或 `subscribeCalls` 查看 `attempt`、`maxAttempts`、`backupUsed` 和 `retrying`、`switching` 阶段。每次发送分别计入额度与统计，申请、结算按逻辑票计。卡侧只消费一次 `ticket.result`，不要因中途事件自行重试。

同页沿用幂等键和批次来源检查。在支持 Web Locks 与 Web Crypto 的浏览器中，同源标签页对相同在途任务互斥，竞争方返回 `conflict`。冷却、额度和已交付记录在当前页面内存中。刷新不会续发，跨设备及刷新后的入账去重仍需卡侧核验。不同域名是否共用供应商额度，LCP 无法自行识别。

## v0.26.1 · 命名连接与备用模型链

只用一个模型时，继续在 **本局档案 → 设置 → 模型设置** 填写快捷连接并保存。升级后沿用旧设置，无需重建连接。使用多模型时也要保留有效的快捷地址和模型。

1. 展开「命名连接与备用模型链」。填写名称、地址、模型和独立密钥，可获取列表、测试连接。点「添加到连接库」后还需保存并应用。最多 32 个命名连接。可以改名、换密钥，换地址或模型请新建连接。
2. 勾选「当前分支使用模型链」。先编辑默认链，再按需取消某个用途的「跟随默认链」。例如默认用 A，事实提炼单独用 B。拖动或用上移、下移排序，每条链至少启用一项。
3. 核对「发送范围」里的材料和接收方，确认后保存。切回单模型时取消勾选、确认并保存，保留之前的链配置。选择模型不会开启自动调用或额外前情。

未开启自动切换时，只用首个已启用连接。需要手动切换时，上移备用连接或停用前项后保存。

| 可分别选模型的用途 | 调用边界 |
| --- | --- |
| 人物指导、纪要、行动建议 | 三者共用一个任务开关，同一时间选一种 |
| 事实提炼 | 单轮与多轮共用提炼链，多轮仍需单独开启 |
| 原幕演绎 | 单次开启，可能发送检索到的完整原幕 |
| 手工指导润色、多人同场、成长提案 | 各自手动触发 |

连接库和快捷连接由同一浏览器同源页面共用，顺序和用途覆盖按分支保存。修改快捷模型会影响引用它的分支，更换快捷地址还会清除其他分支的自动设置和链配置。删除命名连接前须先解除所有分支中的引用，包括停用项。密钥按连接独立管理，默认刷新即丢失，选择记住后以明文写入本机 localStorage，同源脚本可读。仅在可信设备上使用。

## v0.26.0 · 托管调用诊断与提示

进入 **本局档案 → 设置 → 模型设置**，可选「仅失败」「降级与失败」（默认）或「详细过程」。默认成功静默。失败提示可展开详情，点击「知道了」仅确认提示，不会重新发送。切换聊天会收起提示。「本页最近 8 次托管调用」可回看已确认记录。提示不写入聊天、模型上下文或存档。

沿用 0.25.1 的模型连接、偏好和分支隔离，升级后刷新页面即可。提示偏好保存在本浏览器。0.26.0 当时未新增外发目的地、备用模型或自动重试。诊断覆盖 LCP 调度池，自动提示只处理托管调用，不统计酒馆正文、独立插件、模型列表、连接测试和绕过调度池的手动工具。

| 观察 | 如何理解 |
| --- | --- |
| `provider_rejected` / `safety_refusal` | 服务拒绝或安全拒绝。检查账户与连接，不自动切换模型 |
| `rate_limited` / `service_error` | 查看冷却时间或服务故障。排队受限也可能从未发出 |
| `invalid_request` / `invalid_output` | 请求参数有误，或输出截断、结构无效。不能当成有效的空变化 |
| `transport` / `unknown_delivery` | 请求未能启动，或已启动但送达不明。后者不能盲目重发 |
| `timeout` / `cancelled` / `stale` / `disabled` | 分别表示超时、取消、来源失效和停用。取消和失效不弹失败提示 |

### 卡侧接口

```js
const api = window.LCPlus;
if (api?.capabilities?.().callDiagnostics === 1) {
  const unsubscribe = api.subscribeCalls(event => {
    if (event.stage !== 'settled' || event.handled) return;
    const current = api.callStatus(event.ticketId);
    // 只更新这张票的显示。业务提交仍由原 ticket.result 驱动。
    // 卡侧接管提示并处理后，可调用 api.acknowledgeCall(event.ticketId)。
  });
  // 卸载监听时调用 unsubscribe()。
}
```

- 查询最近 256 张票，未找到返回 null。单页内存记录，刷新清空。事件可能因指导校验、回退或确认再次更新，按 ticketId 合并。没有票号的前置拒绝直接读取 result.status 和 errorClass。
- 摘要包含阶段、用途、耗时、发送状态、错误分类、HTTP 状态和可识别的上游码。仅提取已知码，不显示密钥、原始错误、完整地址或正文。正常业务结果仍单独通过原有接口交付。
- `retryable` 只描述错误类别是否可能适合重试，不证明请求未送达，也不授予重发权限。`fallbackUsed` 在指导任务中表示 LCP 返回了本地指导，不能证明卡侧采纳、正文保存或事实入账。

[错误分类与订阅](call-diagnostics.mjs) · [提示](call-notice.mjs) · [诊断测试](tests/diagnostics.test.mjs)

## v0.25.1 · 分支偏好与自动恢复

**从 0.25.0 升级**后请在空闲时刷新页面。旧版没有记录偏好所属的分支，已保存的模型连接仍可用。请在角色卡同步后，为当前分支重新勾选需要的自动功能并保存一次。未记住的密钥需补填。新分支默认不开启自动调用。

- 收到新回复后，面板显示「等待角色卡重新同步」。同一聊天内保留已选用途供查看，暂停编辑和保存。收到有效快照后，打开中的面板也会自动更新。如果一直等待，请检查角色卡是否完成了绑定和同步。
- 正常翻楼会复核原有请求。重抽、中断、换分支或刷新后，只按当前分支恢复设置，不恢复已失效的请求，也不自动补发状态未知的任务。
- 偏好按聊天身份（角色头像、聊天 ID、integrity）、worldId、lineageId、instanceId、permissionRevision 和 branchId 隔离。卡侧须保证同档同分支重开时 instanceId 稳定，换档隔离。不要用每次打开时生成的随机 ID 代替持久实例 ID。epoch、楼层和候选只用于运行时校验。
- `capabilities().modelStatus` 提供 `state`、`label`、`preferences` 和 `editable`。状态包括 `ready`、`waiting`、`unbound`、`off`、`disabled`、`missing_key` 和 `legacy`。偏好仅用于展示。调用前仍需取当前用途 ID 并核验来源。

## v0.25.0 · 统一模型设置

进入 **LC Plus · 本局档案 → 设置 → 模型设置**。填写兼容 OpenAI 的接口根地址、`/v1` 地址或完整 `/chat/completions` 地址。支持 HTTPS 和本机回环 HTTP。获取模型列表会访问同一 API 下的 `/models`，也可直接输入模型名。测试连接会发送一次固定短句，可能计费，不附带角色卡或聊天内容。

1. 按需开启当前分支的「人物演绎指导」「事实提炼」。公开摘要、多轮和额外前情可分别选择。点击「保存并应用」即可使用，无需另行授权，没有定时过期。
2. 连接由本浏览器共用。密钥默认只在当前页面使用。如勾选「记住密钥」，密钥将以明文保存在浏览器 localStorage，同源脚本可读。请仅在可信私人环境使用。未记住的密钥刷新后需要重新填写。更换接口地址会清除其他聊天和分支的自动调用选择。
3. 使用「停用本分支自动调用」关闭当前分支的卡侧调用。在「更多选项」中可删除连接与所有自动调用设置。已发出的内容无法收回。模块设置的禁止外发和紧急停用仍然有效。

| 功能 | 何时调用模型 |
| --- | --- |
| 人物演绎指导、事实提炼 | 角色卡已同步、用途开启并实际提交任务时。单轮与多轮共用提炼通道 |
| 纪要、行动建议 | 供角色卡选用的替代任务，与人物指导共用同一通道，默认不调用 |
| 手工表演指导润色、多人同场、成长提案 | 点击相应的发送或分析按钮时 |
| LC 原幕演绎 | 显式选择下一轮处理后，将自动检索的首条原幕全文发给已保存的模型 |
| 场景编辑、事实筛选、记忆召回、收藏、本局替代 | 本地处理 |

酒馆正文、LC、LS 和角色卡自行发出的请求仍由各自管理。模型测试和手动工具不计入托管池统计。

场景档案从本局档案内打开。已移除独立测试入口、模拟卡侧面板和默认示例，保留原有草稿、编辑、导入导出、取材预览与手动发布。旧版测试用的模拟地点不再参与取材。

### 给角色卡开发者

`showGrant()` 保持兼容，直接打开模型设置。探测 `capabilities().unifiedModel === 1`。自动调用开关绑定聊天身份、世界、谱系、实例、分支和权限版本。每次同步后重新读当前用途 ID，不把 ID 存进档案。重抽、切分支或刷新后可在同一范围内恢复设置，失效请求不会复活。跨聊天或权限版本变化需要重新选择用途。旧接口的 `grantUntil` 和 `extractGrantUntil` 均为空。单次请求仍有超时和 429 冷却。

[连接与探测](model-settings.mjs) · [调用实现](dispatch.mjs) · [连接测试](tests/model-settings.test.mjs)

## v0.24.0 · 多轮托管提炼

开启事实提炼后可勾选合并 1～4 轮。默认仅单轮。`revokeBatch()` 单独停用批量，`revokeExtraction()` 停用全部提炼。额外前情仍需单独勾选。

卡侧在每次 `sync(scope, snapshot)` 或增量同步时提供 `pendingTurns`，按选中路径排列全部待处理正文（包括在途来源）。省略视为空。每项含 `commitId, parentCommitId, messageId, candidateId, inputRevision, replyRevision, digest`。前驱指路径上的直接前驱，首项提交的前驱为空时用 `null`。修订用非空字符串，摘要用 `await api.turnDigest({input, reply})` 对原样文本计算。来源投影变化时以新 epoch 重新绑定、同步。

以下示例在已同步的卡侧异步函数中执行。`pairs` 和 `pendingTurns` 一一对应，`count` 为本批可容纳的 1～4 轮。卡侧先保存发送意图，按分支、任务版本和有序来源生成稳定的 `batchKey`。

```js
const api = window.LCPlus;
const caps = api?.capabilities?.();
if (caps?.batchExtraction !== 1 || !caps.batchGrantId) return;
const ticket = await api.submitExtractionBatch({
  scope, poolId: 'default', grantId: caps.batchGrantId,
  task: 'turn-extract-v1', idempotencyKey: batchKey,
  sources: pendingTurns.slice(0, count), priority: 30,
  estimatedInputTokens, expectedOutputTokens: 1024,
  deadlineMs: Date.now() + 60000
}, {
  instruction: '仅提炼已确认的约定，每项 value 含约定文本 agreement。',
  turns: pairs.slice(0, count)
});
const result = await ticket.result;
// success 后用 result.sources 映射 result.data.changes，再复核业务条件。
```

- 整批输入、回复、指令、可选前情分别最多 12000、48000、4000、3000 个 UTF-16 码元。按整轮拆分，输出预算 1～4096 词元。可读 `caps.batchLimits`。模型收到任务指令、从 1 开始编号的输入与回复，以及获准的前情。卡侧须先筛选可外发文本。
- 例如 `{"changes":[{"at":3,"evidence":[2,3],"value":{"agreement":"批准维修"}}]}`。证据轮号非空、递增且在批内，最后一项等于 at。变化按 at 非降序排列。空对象等同空变化。无效证据、截断或失效均不交付部分结果。
- 每次只领取待处理队首的一批。当前页面内批量在途互斥，成功交付的同分支同修订来源不能换键重领。正常追加一轮时保留已发批次并复核来源，未发旧票等终态后重算。重抽或修订使在途来源不匹配时整批失效。切回原候选不会复活旧票。
- 用 `ticketState(ticket.id)` 和 `callReceipts()` 核对发送。发送状态不明、冲突或已发未确认时禁止自动重发。LCP 不扫描历史或写存档。卡侧负责持久去重、业务校验、逐轮提交和分支恢复。刷新后重新同步并核对当前状态。

[来源和证据校验](batch.mjs) · [许可与提交](dispatch.mjs) · [匿名回归](tests/batch.test.mjs)

## v0.23.2 · 人物视角与收藏优先级

同一事件可以有多份获知记录。例如，甲当天只听到一句玩笑，乙知道当事人的理由。甲次日才听到解释，就在同一事件下为甲追加次日的记录。回到前一天时，仍只读当天已知的版本。

先检测 `capabilities().perspectiveMemory === 1` 和 `favoritePriority === 1`。卡侧同步事件时，每条 knowledge 记录使用 viewerId、learnedAt、channel、summary，可另外填写 guidanceSummary。改动已提交的经历须更新事件修订。

| 调用 | 允许使用的事件文本 |
| --- | --- |
| personal 模式，本地 review | 当前人物最近已知的 summary，仅供本机查看 |
| personal 模式，guidance 或 publicOnly | 同一条记录中单独准备的 guidanceSummary，缺失则跳过 |
| 原有公开指导 | publicSummary。直接 recall 指定 guidance 时也不会取私密 summary |

```js
const api = window.LCPlus;
const view = {
  memoryView: 'personal', viewerId: 'a', asOf: 20,
  audience: [{actorId: 'a', eventIds: ['e1']}],
  topic: '留座', budget: 200,
  favorites: [{
    viewerId: 'a', branchId: scope.branchId, eventId: 'e1', revisionId: 'r1',
    commitId: 'c1', messageId: 'm1', candidateId: 's1'
  }]
};
const local = api.recall(scope, {...view, purpose: 'review'});
const preview = await api.previewGuidance(scope, {
  ...view, focus: ['a'], target: 'guidance', listenerIds: []
});
```

- 需要显式 audience 和该人物的获知记录。在场、参与或收藏都不能授予知情。最新获知时点出现多条并列记录时跳过该事件。没有合适的指导版也不回退到本地摘要、旧版本或公共纪要。
- 每次指导限定一名明确焦点，不合并多个私有视角，不追加通用关键事实或额外 publicContext。卡侧负责按实际听者审核指导版，不能把私密内容复制进其他外发字段。正式调用需开启人物指导。
- 收藏由卡侧随档管理。仅对当前人物、分支、事件修订与来源全部匹配且命中话题的同分事件优先，受预算和事实去重限制。纯收藏无效，取消传空数组。切回原分支需重新绑定、同步并重传有效收藏，旧预览不能复用。

[视角与排序](ledger.mjs) · [指导取材](runtime.mjs) · [匿名测试](tests/perspective.test.mjs)

## v0.23.1 · 托管提炼

提炼会把卡侧提供的任务说明、选中输入和完整回复发送到指定服务。额外前情默认关闭。指导与提炼可分别停用，共用并发、请求和词元额度及 429 冷却。

### 卡侧调用示例

先绑定当前聊天并同步完整快照。以下示例在卡侧异步函数内执行，`sourceKey` 由卡侧按来源与修订稳定生成，`scope` 为已同步的身份。

```js
const api = window.LCPlus;
const caps = api?.capabilities?.();
if (caps?.managedExtraction !== 1 || !caps.extractGrantId) return;
const ticket = api.submitExtraction({
  scope, poolId: 'default', grantId: caps.extractGrantId,
  task: 'turn-extract-v1', idempotencyKey: sourceKey,
  deadlineMs: Date.now() + 30000, priority: 30,
  estimatedInputTokens: 1500, expectedOutputTokens: 512
}, {
  instruction: '只提取明确发生的场景变化，返回含 changes 数组的对象。无变化可返回 {}。',
  input: selectedInput, reply: selectedReply
});
const result = await ticket.result;
if (result.status === 'success') {
  // 由卡侧复核 data 的业务结构、来源修订和去重条件，再决定是否提交。
  return result.data;
}
```

- 托管任务只调用一次 `submitExtraction`，无需再预约、发 HTTP 或回报。也可沿用下节外部预约路径，同一任务只选一种。卡侧继续负责保存待办、核验来源并提交事实。
- 托管提炼只接受正常结束的 JSON 对象，空对象有效。截断、缺少 stop、非法 JSON 和数组均不采纳。结果在重新同步期间到达会等待路径核验。结构校验失败不自动重试，也不会换用指导许可。
- 提炼使用 `extractGrantId`、`extractContextGranted` 和 `revokeExtraction()`。指导沿用 `grantId`、`prepare` 和 `revokeGrant()`。原有纪要和行动建议仍与卡侧指导共用旧许可位。LC 原幕演绎的单次许可保持独立。

[授权及托管实现](dispatch.mjs) · [调度池](pool.mjs) · [托管提炼测试](tests/managed-extraction.test.mjs)

## v0.23.0 · 外部预约与跨楼提炼

卡侧发出一次提炼请求后，玩家可以继续下一楼。LCP 在新快照里核对原来的提交路径，区分“结果能否使用”和“网络调用是否已经结束”。使用外部预约路径时，LCP 只提供请求调度，模型授权、HTTP、事实校验与存档提交仍由调用方负责。

- 先检测 `window.LCPlus.capabilities().extractContinuity === 1`。调用 `reserve` 时显式给出 `kind: 'extract', purpose: 'extract', followPath: true`，同时沿用 default 池、当前 scope、稳定幂等键、优先级、绝对截止时间和词元估算。旧调用默认不续接。
- 仅已确认发送的票据可以续接。每次同步要保留完整旧路径，并验证同一头部或直接下一楼。排队和占额未发的票据会失效。重抽、分叉、编辑和权限变化会使旧结果失效。
- `ticket.result` 只用于等待占额。仅当 `report(id, 'sent')` 返回 sent 才能立即外发一次。结束后回报网络结果。在 bind 与 sync 之间完成可能返回 pending，最终以 `await ticket.settled` 为准。只有 finished 才进入卡侧来源、业务前态和幂等复核。
- 已失效请求仍计入并发，直到收到网络终态或达到截止时间。迟报可补计用量和 429 冷却，不能恢复发送权或采纳结果。当前页最多保留 256 个待补报记录，刷新不保留。卡侧负责停止外部请求，结果未知时不要自动重发。

[路径验证与授权](dispatch.mjs) · [调度与补账](pool.mjs) · [匿名提炼测试](tests/extraction.test.mjs)

## v0.22.0 · 人物评分预览

想核对 LC / LoreSense 评分接口的接入方式，可以从 [ranking.mjs](ranking.mjs) 和 [匿名测试用例](tests/ranking.test.mjs) 开始。当前只做本地预览，默认关闭，不改变正文取材或写入提示槽。尚未接入上游评分服务。

1. **送评前**，`prepare` 按当前快照、人物版本、允许段落和已提供事实筛选，在关键词过滤前保留候选。卡侧需单独审核问题、前情和摘要。候选只以临时 ID 和摘要送评，缺少摘要不会自动改用档案原文。
2. **评分时**，`createRanking` 通过 `provider(request, signal)` 调用评分器。内置 `local` 用问题和前情做词面匹配。测试可传入模拟提供方，运行中的扩展尚不支持远端 `decision`。Quiet 跳过评分。
3. **收到回执后**，核对请求 ID 和当前授权，再由 [sections.mjs](sections.mjs) 按原文预算、类型名额和事实键去重。允许全落选。迟到的回执可补记请求次数，不能恢复已作废的结果。

卡侧完成绑定和快照同步后，在「本局档案 → 设置 → 模块设置 → 开发选项 · 人物评分预览」开启当前快照许可和模拟评分器许可。切换快照会重置许可。使用 `window.LCPlus.capabilities().rankingPreview === 1` 探测能力，调用 `previewRanking(scope, q)` 取得段落 ID，用 `rankingStats()` 查看评分次数、已确认的远端请求数和计数未知的调用数。

在仓库根目录运行以下命令即可复测评分、提炼调度和人物视角，无需酒馆、API 密钥或外部服务。

```sh
node --test tests/ranking.test.mjs tests/extraction.test.mjs tests/managed-extraction.test.mjs tests/perspective.test.mjs tests/batch.test.mjs tests/model-settings.test.mjs tests/diagnostics.test.mjs tests/connections.test.mjs tests/failover.test.mjs tests/context-scene.test.mjs tests/semantic-selection.test.mjs
```

测试覆盖同句异史、全落选、候选切换、权限撤销、超时及迟到补账。模拟结果仅验证流程，真实模型的语义命中率仍待联调。

## v0.28.0 验证范围

公开测试 224 项通过，其中 [独立选材](tests/semantic-selection.test.mjs) 36 项。隔离酒馆使用虚构卡和模拟模型服务，实测独立授权、合法空选、Quiet、两个错误后成功、同守卫一次指导、重复钩子及连续失败后仅一次提示并沿用本地资料。未使用真实供应商。

## v0.27.0 验证范围

公开测试 188 项通过，含 [情境与场景回执测试](tests/context-scene.test.mjs) 28 项。在隔离的 SillyTavern 和 LC 4.3.4 中使用虚构角色、本地模拟检索与模型服务。正常轮实测顺序为 `reviewed → committed → CHAT_COMPLETION_PROMPT_READY`。验证无省略权、无替换授权、缺替换文案、carry、公开替换和 Quiet。LC 的 maxChars 为 0 表示宿主不限制，LCP 仍限制本地替换总长 1200 字。该顺序只代表这套宿主和配置，不保证所有第三方插件的执行顺序。

7 次情境生成共捕获 4 次指导请求。无材料、Quiet、旧分支各 0 次，允许合并的轮次只发 1 次指导。另有 10 项原幕浏览器验收通过。所测 Quiet 仍沿用 LC 基础快照，可能包含原幕。验证覆盖请求内容和提示位置，未评测真实模型的采纳率。

## v0.26.2 验证范围

公开测试 160 项通过，其中 [重试与切换](tests/failover.test.mjs) 28 项。隔离酒馆使用虚构角色和本机模拟 HTTP 服务。实测主连接 502、重试 503、备用成功共发送三次，单票结算、提示原位更新。429 冷却 120 秒时，同源备用零请求。另验同源第二页无法取得在途锁、结算后锁释放，复测旧版模型设置与诊断。未调用真实供应商。

## v0.26.1 验证范围

公开测试 132 项通过。隔离酒馆使用虚构角色和本机模拟 HTTP 服务，验证同一网关下两套密钥独立发送、指导和批提炼分流、停用首项、刷新恢复、未确认不切换及确认后切回快捷连接。同步复测上一版诊断与提示。没有调用真实供应商，也没有模拟自动故障切换。

## v0.26.0 验证范围

公开测试 121 项通过。隔离酒馆配合本机模拟服务验证 HTTP 422 内嵌 403、4011、U002 时的分类与脱敏、桌面和手机提示、确认后回查、正常成功静默、详细状态原位更新以及重抽失效。9 次模拟请求包含模型列表、两次固定探测和六次主动批提炼，确认或回查没有重发。未调用真实供应商，不能凭这些测试倒推历史失败原因。

## v0.25.1 验证范围

公开测试 103 项通过。隔离酒馆使用虚构角色、本机模拟模型和脚本驱动的卡侧同步。实测收到新回复后面板保留勾选、暂停保存，同楼同步与正常追加恢复调用。重抽、切回原分支和同档刷新后获得新凭据。只改 branchId 或聊天 integrity 时不继承，恢复期间没有额外模型请求。未使用玩家存档。

## v0.25.0 验证范围

公开测试 97 项通过。隔离酒馆在桌面和手机宽度完成两次浏览器回归，覆盖模型列表、固定短句测试、保存后提交双轮提炼、同聊天恢复、新身份隔离、停用和场景新建。通过移除上下文的生成状态函数模拟旧版宿主，生成中 `showGrant()` 返回 `busy`，空闲时能直接进入模型设置。测试使用虚构角色和本机模拟响应，未验证远端模型质量或真实存档恢复。

从 0.24 升级后请在空闲时刷新酒馆页面。旧配置中的选中地址与模型可用于预填，首次使用需检查用途并保存。请勿重复安装旧版宿主兼容补丁。

## 从哪里读起

| 关注点 | 源码入口 |
| --- | --- |
| 扩展加载与角色卡接口 | [entry.js](entry.js) · `window.LCPlus.capabilities()` |
| 场景取材和分支连续性 | [scene-v02.mjs](scene-v02.mjs) · [continuity.mjs](continuity.mjs) |
| 人物分类取材与知情范围 | [sections.mjs](sections.mjs) · [knowledge.mjs](knowledge.mjs) |
| LC 原幕处理、Quiet 继承和回执 | [scene-acting.mjs](scene-acting.mjs) |
| 取材调度与调用许可 | [runtime.mjs](runtime.mjs) · [dispatch.mjs](dispatch.mjs) |

联调基线为 SillyTavern 1.20.1。仓库根目录即扩展目录。兼容旧宿主缺少上下文 isGenerating 的情况，优先读取上下文，否则使用宿主脚本导出。部分功能需要角色卡提供场景和人物数据，原幕处理需要兼容的 LC 接口。外接模型由使用者自行配置，授权前请确认发送的内容和服务地址。

独立版 [LoreSense](https://github.com/lena13144/st-loresense) 不是必需依赖。使用 LC 书库时推荐内置 LoreSense，纯原创场景可以选用独立版。两者建议二选一，同时检查酒馆原生世界书是否重复注入相同内容。

## 许可

与 LoreCodex 一样采用 [MIT License](LICENSE)。LCP 为独立项目。
