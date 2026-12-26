# LoreCodex Plus (LCP)

面向 SillyTavern 的独立角色扮演扩展，与 [LoreCodex](https://github.com/lena13144/lorecodex) 配合使用。LCP 根据当前场景、聊天分支和人物知情范围，为这一轮对话挑选合适的材料，生成演绎指导。

> **v0.24.0 开发预览** · 本仓库公开联调源码，尚未正式发布。请只在隔离的测试实例中试用，避免接入日常使用的酒馆和存档。

## 当前功能

- 创建、编辑和预览场景档案，按地点和动态事实调整取材。
- 按人物和场合选取档案片段，结合关系、记忆和已确认的经历生成指导。
- 通过 LC 处理器接口追加指导，在获得许可后省略相应原幕。支持检查处理回执和模型调用记录。

## v0.24.0 · 多轮托管提炼

在「本局档案 → 设置 → 授权与模型 → 卡侧调用」选择「事实提炼」，勾选批量发送并重新授权。默认仅单轮。批量与单轮共用提炼模型和许可期限，正常跨楼请选连续许可。`revokeBatch()` 单独撤销批量，`revokeExtraction()` 撤销全部提炼。额外前情仍需单独勾选。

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
- 用 `ticketState(ticket.id)` 和 `callReceipts()` 核对发送。发送状态不明、冲突或已发未确认时禁止自动重发。LCP 不扫描历史或写存档。卡侧负责持久去重、业务校验、逐轮提交和分支恢复。刷新后需重新授权。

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
- 每次指导限定一名明确焦点，不合并多个私有视角，不追加通用关键事实或额外 publicContext。卡侧负责按实际听者审核指导版，不能把私密内容复制进其他外发字段。正式调用仍需原有指导许可。
- 收藏由卡侧随档管理。仅对当前人物、分支、事件修订与来源全部匹配且命中话题的同分事件优先，受预算和事实去重限制。纯收藏无效，取消传空数组。切回原分支需重新绑定、同步并重传有效收藏，旧预览不能复用。

[视角与排序](ledger.mjs) · [指导取材](runtime.mjs) · [匿名测试](tests/perspective.test.mjs)

## v0.23.1 · 独立授权与托管提炼

进入「本局档案 → 设置 → 授权与模型 → 卡侧调用」，分别选择「表演指导」和「事实提炼」，为每个用途填写接口、模型、临时密钥和期限，再授予许可。两项可同时生效、分别撤销，共用并发、请求和词元额度及 429 冷却。需要正常跨楼时请选择连续许可。刷新后需要重新授权。

提炼会把卡侧提供的任务说明、选中输入和完整回复发送到指定服务。额外前情默认关闭。只对可信角色卡和服务授权。保存模型配置不会保存密钥。撤销会停止等待或尝试中止在途请求，已经发送的内容无法收回。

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
- 托管提炼只接受正常结束的 JSON 对象，空对象有效。截断、缺少 stop、非法 JSON 和数组均不采纳。结果在重新同步期间到达会等待路径核验。失败不自动重试或换用指导许可。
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

卡侧完成绑定和快照同步后，在「本局档案 → 设置 → 模块设置 → 人物评分预览」开启当前快照许可和模拟评分器许可。切换快照会重置许可。使用 `window.LCPlus.capabilities().rankingPreview === 1` 探测能力，调用 `previewRanking(scope, q)` 取得段落 ID，用 `rankingStats()` 查看评分次数、已确认的远端请求数和计数未知的调用数。

在仓库根目录运行以下命令即可复测评分、提炼调度和人物视角，无需酒馆、API 密钥或外部服务。

```sh
node --test tests/ranking.test.mjs tests/extraction.test.mjs tests/managed-extraction.test.mjs tests/perspective.test.mjs tests/batch.test.mjs
```

测试覆盖同句异史、全落选、候选切换、权限撤销、超时及迟到补账。模拟结果仅验证流程，真实模型的语义命中率仍待联调。

## 从哪里读起

| 关注点 | 源码入口 |
| --- | --- |
| 扩展加载与角色卡接口 | [entry.js](entry.js) · `window.LCPlus.capabilities()` |
| 场景取材和分支连续性 | [scene-v02.mjs](scene-v02.mjs) · [continuity.mjs](continuity.mjs) |
| 人物分类取材与知情范围 | [sections.mjs](sections.mjs) · [knowledge.mjs](knowledge.mjs) |
| LC 原幕处理、Quiet 继承和回执 | [scene-acting.mjs](scene-acting.mjs) |
| 取材调度与调用许可 | [runtime.mjs](runtime.mjs) · [dispatch.mjs](dispatch.mjs) |

联调基线为 SillyTavern 1.20.1。仓库根目录即扩展目录，保留了隔离测试版的界面标识。部分功能需要角色卡提供场景和人物数据，原幕处理需要兼容的 LC 接口。外接模型由使用者自行配置，授权前请确认发送的内容和服务地址。

独立版 [LoreSense](https://github.com/lena13144/st-loresense) 不是必需依赖。使用 LC 书库时推荐内置 LoreSense，纯原创场景可以选用独立版。两者建议二选一，同时检查酒馆原生世界书是否重复注入相同内容。

## 许可

与 LoreCodex 一样采用 [MIT License](LICENSE)。LCP 为独立项目。
