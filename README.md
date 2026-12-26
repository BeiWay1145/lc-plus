# LoreCodex Plus (LCP)

面向 SillyTavern 的独立角色扮演扩展，与 [LoreCodex](https://github.com/lena13144/lorecodex) 配合使用。LCP 根据当前场景、聊天分支和人物知情范围，为这一轮对话挑选合适的材料，生成演绎指导。

> **v0.23.0 开发预览** · 本仓库公开联调源码，尚未正式发布。请只在隔离的测试实例中试用，避免接入日常使用的酒馆和存档。

## 当前功能

- 创建、编辑和预览场景档案，按地点和动态事实调整取材。
- 按人物和场合选取档案片段，结合关系、记忆和已确认的经历生成指导。
- 通过 LC 处理器接口追加指导，在获得许可后省略相应原幕。支持检查处理回执和模型调用记录。

## v0.23.0 · 跨楼异步提炼

卡侧发出一次提炼请求后，玩家可以继续下一楼。LCP 在新快照里核对原来的提交路径，区分“结果能否使用”和“网络调用是否已经结束”。本版只提供外部请求调度，模型授权、HTTP、事实校验与存档提交仍由调用方负责。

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

在仓库根目录运行以下命令即可复测评分和提炼调度逻辑，无需酒馆、API 密钥或外部服务。

```sh
node --test tests/ranking.test.mjs tests/extraction.test.mjs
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
