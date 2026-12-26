# LoreCodex Plus (LCP)

面向 SillyTavern 的独立角色扮演扩展，与 [LoreCodex](https://github.com/lena13144/lorecodex) 配合使用。LCP 根据当前场景、聊天分支和人物知情范围，为这一轮对话挑选合适的材料，生成演绎指导。

> **v0.21.0 开发预览** · 本仓库公开联调源码，尚未正式发布。请只在隔离的测试实例中试用，避免接入日常使用的酒馆和存档。

## 当前功能

- 创建、编辑和预览场景档案，按地点和动态事实调整取材。
- 按人物和场合选取档案片段，结合关系、记忆和已确认的经历生成指导。
- 通过 LC 处理器接口追加指导，在获得许可后省略相应原幕。支持检查处理回执和模型调用记录。

## 从哪里读起

| 关注点 | 源码入口 |
| --- | --- |
| 扩展加载与角色卡接口 | [entry.js](entry.js) · `window.LCPlus.capabilities()` |
| 场景取材和分支连续性 | [scene-v02.mjs](scene-v02.mjs) · [continuity.mjs](continuity.mjs) |
| 人物分类取材与知情范围 | [sections.mjs](sections.mjs) · [knowledge.mjs](knowledge.mjs) |
| LC 原幕处理、Quiet 继承和回执 | [scene-acting.mjs](scene-acting.mjs) |
| 取材调度与调用许可 | [runtime.mjs](runtime.mjs) · [dispatch.mjs](dispatch.mjs) |

联调基线为 SillyTavern 1.20.1。仓库根目录即扩展目录，保留了隔离测试版的界面标识。部分功能需要角色卡提供场景和人物数据，原幕处理需要兼容的 LC 接口。外接模型由使用者自行配置，授权前请确认发送的内容和服务地址。

独立版 [LoreSense](https://github.com/lena13144/st-loresense) 不是必需依赖。与 LC 4.4.0 联调时，建议避免由原生世界书、内置 LoreSense 和独立 LoreSense 重复注入同一批条目。

## 许可

与 LoreCodex 一样采用 [MIT License](LICENSE)。LCP 为独立项目。
