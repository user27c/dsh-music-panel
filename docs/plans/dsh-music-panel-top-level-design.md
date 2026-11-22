# DSH 音乐插件（`dsh-music-panel`）产品与技术顶层设计方案

> **文档状态**：顶层设计评审定稿（Design Ready · 尚未进入实施）  
> **适用对象**：`dsh-music-panel`（DeepSeek Harness 音乐插件，当前基线 `0.11.1` 本地酷狗增强分支）  
> **设计范围**：产品定位、信息架构、视觉设计体系、交互体验、AI 融合、前后端技术架构、数据存储、迁移策略与分阶段实施路线  
> **工作边界声明**：本文档严格为研发前置顶层设计产物，不修改任何现有业务代码、依赖或运行环境；所有改动须经评审批准后按分阶段计划实施。

---

## 目录

1. [现状分析及主要问题](#1-现状分析及主要问题)
2. [产品定位与设计原则](#2-产品定位与设计原则)
3. [功能规划及优先级](#3-功能规划及优先级)
4. [视觉设计体系](#4-视觉设计体系)
5. [交互设计及关键用户流程](#5-交互设计及关键用户流程)
6. [UI 布局与组件规划](#6-ui-布局与组件规划)
7. [技术架构及核心数据流](#7-技术架构及核心数据流)
8. [重要设计决策及备选方案](#8-重要设计决策及备选方案)
9. [现有架构的迁移策略](#9-现有架构的迁移策略)
10. [分阶段实施计划](#10-分阶段实施计划)
11. [验收标准和质量要求](#11-验收标准和质量要求)
12. [风险、限制及尚待确认的问题](#12-风险限制及尚待确认的问题)
13. [附录：自我设计评审记录与事实边界清单](#13-附录自我设计评审记录与事实边界清单)

---

## 1. 现状分析及主要问题

### 1.1 代码库与运行基线（已确认事实）

通过对 `dsh-music-panel` 源码（共 33 个 JS/MJS 文件，约 23,775 行）及同工作区官方参考插件 `dsh-superagent-prototype` 的全面只读审计，确认当前基线如下：

| 维度 | 当前现状（已验证） |
| :--- | :--- |
| **宿主端 (`index.js` + `lib/`)** | Node ESM（实测环境 `Node v26.13.1`），Cordis 插件 `name = 'music'`，硬依赖 `webServer`，可选读取 `tools` 与 `systemPrompt`。注册 `/music/*` HTTP 前缀路由（35+ 接口集中在 `lib/routes.js`，1,727 行）。 |
| **客户端 (`client.js`)** | **单文件 12,426 行**，零构建 ES5 `var` + `React.createElement` 写法，通过 `window.__ModuleLoader__.load({ id: 'dsh-music-panel', factory })` 注册，仅依赖宿主注入的 `react`。 |
| **DSH 槽位挂载** | 共注册 **7 个宿主槽位**：`sidebar.panellist`、`main`、`shell.overlay`（`AudioHost` + `QueueOverlay`）、`conversation.session.header.utilities`（`HeaderLyric`）、`conversation.input.dock`（`ComposerLyrics`）、`conversation.input.right`（`ComposerCluster`）。 |
| **外部依赖** | 仅 4 个运行时依赖：`music-metadata`、`node-id3`、`flac-tagger`、`pinyin-pro`。 |
| **在线平台能力** | `lib/providers/` 含 `kugou.js`（1,501 行）、`qq.js`（1,029 行）、`netease.js`（641 行）及逐字歌词解密器 `krc.js` / `qrc.js` / `yrc.js`。本机改造已打通酷狗 VIP 无损/高品取链、云歌单全量翻页、每日推荐、听歌历史、本地 1–3 心喜爱度、在线播放次数与时长统计。 |
| **持久化现状** | `<DSH_HOME>/music/` 下分散为 **8 个 JSON 文件**（`settings.json`、`stats.json`、`play-counts.json`、`favorites.json`、`like-levels.json`、`playlists.json`、`playback.json`、`providers.json` [0600]）+ 磁盘缓存 `cache/online/` + 浏览器 `localStorage`（偏好、搜索历史、在线历史、歌单条缓存）。未提交改动已引入 `lib/json-store.js`（原子写 + 串行队列）与 `tools/unit.mjs`。 |
| **测试基线** | `npm run check` 全通；`npm test` 含 `tools/unit.mjs`（9 项后端/引擎单测）与 `tools/smoke.mjs`（47 项前端自定义迷你 React VM 冒烟测试），全部 PASS。 |

### 1.2 现有优势（值得保留）

1. **纯本地代理安全模型**：所有外部平台请求与鉴权 Cookie/Token 均驻留 Host 侧（`providers.json` 权限 `0600`），且 `/music/*` 具备 `isLoopback` + `isSameOrigin` 校验、本地路径 `realpath` 沙箱校验、封面代理域名白名单与 SSRF 防护（`isPrivateHost`）。
2. **务实的日常听歌增强**：已解决酷狗大歌单（1654+ 首）全量翻页与虚拟滚动、下一首预热（`/online/prime`）、会话顶部栏两行歌词、Last.fm 规则计次（过半曲或 4 分钟）、原子化 JSON 写入与标签编辑回读校验。
3. **跨页面常驻播放机制**：`<audio>` 挂载在 `shell.overlay` 的 `AudioHost` 中，切换至对话页不中断播放；通过 `navigator.locks` 实现多标签页单点发声约束。
4. **丰富的底层音源资产**：`kugou.js`、`netease.js`、`qq.js` 中已实现大量尚未接入 UI 的能力（排行榜、推荐歌单、分类歌单、云端歌单增删改、KRC/QRC/YRC 逐字时间轴与罗马音）。

### 1.3 核心痛点与架构缺陷诊断

| 痛点分类 | 具体问题（含代码级实证） | 严重度 |
| :--- | :--- | :---: |
| **AI 控制链路断裂（隐性严重 Bug）** | `GET /music/control/pending` 的 2 秒轮询写在 `MusicPanel` 内（`client.js:5832-5906`），而用户与 Agent 对话时处于对话页，`MusicPanel` 处于**卸载状态**，导致对话中调用 `music_control` 全部滞留队列、直到切回音乐页才生效；且工具返回盲目 `{ queued: true }`，模型完全不知道播放是否成功或当前在播什么。 | **P0 致命** |
| **本地与在线“双宇宙割裂”** | 同一用户行为被拆成两套模型：本地统计在 `stats.json`（仅保留 **31 天** 日桶 `lib/stats.js:23`），在线统计在 `play-counts.json`（保留 **400 天** `lib/play-counts.js:29`）；本地收藏为布尔值 `favorites.json`，在线为 1–3 心 `like-levels.json`；自建歌单 `playlists.json` 仅支持本地路径；底栏与播放页的爱心按钮在播放在线歌曲时直接隐藏（`client.js:4730, 10613`）；在线历史仅存在浏览器 `localStorage`（上限 30/50 条）。 | **P0 严重** |
| **信息架构冲突与控件重复** | ① **双搜索框冲突**：切换到酷狗在线页时，右上角本地搜索框（`mu-search-inline`）和在线页搜索框（`mu-online-search-row`）同时出现，排序图标按钮（仅控本地）与在线 `<select>` 下拉框并存；② **统计页入口错位**：合并了本地+在线的「统计」页被藏在「本地音乐」二级标签下；③ **垂直冗余过重**：在线页在第一行歌曲上方堆叠了 5 层控制栏（>260px 高度），吞噬近半可视面积。 | **P0 严重** |
| **视觉统一性与浅色主题破损** | ① 640 行内联 CSS 字符串中存在重复声明（`.mu-set`、`.mu-play-btn:hover`、`.mu-prefs-hint` 均重复定义）与大量硬编码深色色值（`#141416`、`rgba(255,255,255,.95)` 进度条在浅色主题下几乎不可见）；② 原生 `<select>` 与自定义菜单、Emoji（`⏱ ▶ 🎵 ♥`）与 Lucide SVG 混用；③ 360px 设置浮层（`mu-prefs-panel`）硬塞 5 个标签页，触发多层弹窗堆叠，z-index 失控（35 → 1000 共有 16 个离散层级）；④ 缺少 `@container` 响应式适配，窄屏分栏时 5 列固定 Grid 挤压错位。 | **P1 重要** |
| **播放体验核心短板** | ① **首播整包阻塞**：为规避 Electron 桌面端对 HTTP 流 `currentTime` 写入丢弃问题（`client.js:2444`），未缓存的在线无损曲目（30MB+）必须整包下载转 Blob 后才出声，期间静默数秒且底栏无明确缓冲态；② **缺失应用内音量控制**：`client.js:1928` 硬编码 `volume: 1` 并移除了 UI 音量滑块，用户在 DSH 边写代码边听歌时无法独立调低背景音量；③ **在线曲目右键贫乏**：无「加入队列」「加入混合歌单」「查看歌手」；④ **逐字歌词闲置**：后端 `krc.js`/`qrc.js`/`yrc.js` 已解析词级时间轴 `words`，但 `providers/index.js` 降维回纯 LRC 字符串。 | **P1 重要** |
| **可维护性与性能瓶颈** | ① `client.js` 12,426 行单体文件，其中 `MusicPanel` 单组件近 6,000 行、60+ 个 `useState`，无类型校验、无 JSX、靠手工 `var` 和字符串拼接维护；② `lib/routes.js` 1,727 行巨型 `if-else` 链；③ `lib/library.js` 元数据缓存仅在内存（DSH 重启即全量重扫），且单首标签修改或删除就调用 `library.clear()` 清空全库缓存；④ `MusicSideIcon` 通过遍历宿主父级 DOM 宽度（`client.js:1641`）+ `position: fixed` 定位，易随宿主 UI 更新失效；⑤ `HeaderLyric` / `ComposerLyrics` / `NowPlaying` 各自重复订阅与拉取歌词；⑥ 遗留死代码（`MiniPlayer` 函数及废弃 prefs 键）未清理。 | **P0 严重** |

---

## 2. 产品定位与设计原则

### 2.1 产品定位

> **DSH Sonic Space（静谧声场）—— 为 AI 深度工作流而生的统一声学伴侣与个人音乐空间**

音乐插件不应做成一个塞满社交评论、直播带货、弹幕广告的「缩小版云音乐」，也不应停留在极客向的「本地文件列表」。在 DeepSeek Harness 中，用户的核心场景是**长时间高专注度的编码、写作、研究与 Agent 协作**。音乐插件应当承担两个核心角色：

1. **统一、静谧、高品味的个人曲库中枢**：将「在线流媒体（酷狗为主、网易云/QQ 按需启用）」与「本地无损曲库」彻底融为统一实体，提供媲美 Apple Music / YesPlayMusic / Salt Player 的纯粹听觉与视觉质感。
2. **原生融入 DSH 的 AI 感知声场**：让音乐从「孤立在侧栏的网页播放器」进化为「理解当前工作节奏、可被 Agent 精准感知与编排、随对话静默伴随」的 Harness 原生能力。

### 2.2 高频使用场景矩阵

| 场景 | 用户心智与行为特征 | 产品核心诉求 |
| :--- | :--- | :--- |
| **S1 · 深度编码/写作常驻 BGM** | 绝大多数时间停留在 DSH 对话/工作区，仅偶尔瞄一眼歌词、切歌或调小音量。 | 顶部栏静默歌词/播控微件、独立应用音量与一键低音量（Ducking）、极低 CPU/内存占用、秒切不卡顿。 |
| **S2 · 歌单重温与精准筛选** | 打开「我喜欢」（上千首）或自建歌单，按最近收藏 / 3 心挚爱 / 播放次数筛选播放。 | 首屏 1 秒内出列表（本地持久化索引 + 虚拟滚动）、统一 1–3 心分级、跨源混合歌单、快速定位当前播放行。 |
| **S3 · 自然语言 AI 点歌与编排** | 写代码间隙直接跟 DSH 说「放一首周杰伦的晴天」「给我组一个 40 分钟安静的纯音乐队列」。 | 任何页面即时响应（<100ms）、Agent 先查后播不盲猜、可基于个人收藏/统计做精准策展、执行结果可回执。 |
| **S4 · 新歌发现与即兴搜索** | 想听某首歌或探索今天听什么（每日推荐、排行榜、相似风格）。 | 全局 `⌘K / /` 一键统一搜索（本地 + 在线同屏分 tab）、发现首页聚合每日推荐与榜单。 |
| **S5 · 本地无损库整理与精修** | 管理本地 FLAC/MP3：补全缺失元数据、替换高清封面、校准歌词、清理低音质重复文件。 | 零破坏性原子写入、增量文件索引不卡顿、可恢复的回收站管理 UI、AI 辅助元数据诊断。 |
| **S6 · 沉浸听歌与复盘** | 休息或专注聆听时展开全屏播放页看逐字双语歌词，或查看本周/本月听歌统计。 | 封面动态氛围光效、逐字平滑扫色歌词、跨源全景听歌统计与趋势可视化。 |

### 2.3 核心产品与设计原则

1. **统一实体优先（Unified First）**：消除「本地曲目」与「在线曲目」在交互与数据上的二等公民差异——收藏/喜爱度分级、歌单、播放历史、收听统计、队列操作、右键菜单、快捷键全部遵循同一套心智模型。
2. **静谧克制，内容为王（Quiet by Default）**：呼应 DSH 设计哲学（参考 `dsh-superagent` `005-panel.md`），日常浏览态保持高信息密度、低视觉噪点，仅在「沉浸播放页」释放封面流光与律动表现力。
3. **零打断伴随（Non-Intrusive Companion）**：在对话页绝不抢夺焦点与快捷键；音频播放、Agent 控播、预加载全部常驻后台，切页不丢状态、首播不干等。
4. **原生 DSH 视觉同源（DSH-Native Craft）**：100% 基于 `--dsw-alias-*` 语义令牌构建，深浅主题无损一致；尊重窄屏与分屏工作区（CSS Container Queries）。
5. **诚实状态与渐进透明（Honest & Resilient State）**：在线接口属非官方链路，失效/限流/VIP 受限时清晰提示并优雅降级（含跨源替补选项），绝不静默卡死或破坏本地功能。
6. **克制的 AI 融合（Meaningful AI, Not Gimmick）**：AI 介入仅发生在「真正省事」的环节（自然语言点歌/选歌、场景歌单策展、曲库缺损诊断、歌词意境问答），不主动打扰、不私自消耗 Token。

---

## 3. 功能规划及优先级

### 3.1 功能全景与分层规划

| 模块 | 功能项 | 优先级 | 状态说明 |
| :--- | :--- | :---: | :--- |
| **统一曲目模型与数据层** | 统一 `TrackRef`（`local:` / `online:<p>:<id>`）与标准曲目结构 | **P0** | 重构（替代双轨结构） |
| | 统一 3 阶喜爱度（♡ → ♥ / ♥♥ / ♥♥♥）支持**本地 + 在线**通用 | **P0** | 升级（原仅在线） |
| | 跨源混合歌单（同一歌单可混装本地 FLAC 与酷狗/网易云/QQ 曲目） | **P1** | 新增（扩展 `playlists`） |
| | 统一播放历史（Host 持久化，跨源、可搜索、不丢记录） | **P0** | 重构（迁出 `localStorage`） |
| | 统一收听统计（本地 + 在线同库、365 天日桶、Top 歌手/专辑/时段热力） | **P1** | 升级（统一 `stats` 与 `play-counts`） |
| **导航与统一搜索** | 空间双栏导航（可折叠左侧内导航 + 主舞台 + 独立设置页） | **P0** | 重设计 |
| | 全局统一搜索（`/` 或 `⌘K`，本地库 + 在线单源/聚合结果 + 搜索历史） | **P0** | 重设计（消除双搜索框） |
| | 发现首页（每日推荐 + 平台排行榜 + 推荐歌单 + 最近常听） | **P1** | 新增（释放 provider 已有接口） |
| **核心播放与音频引擎** | **流式首播 + 缓存完成/Seek 切换策略**（消除 30MB 无损首播等待） | **P0** | 核心升级 |
| | 独立应用音量滑块（0–100%，支持滚轮调节、静音记忆）+ `GainNode` 平滑淡入淡出 | **P0** | 恢复并增强 |
| | 进度条 Hover 时间轴预览气泡 + 缓冲条 + 加载态微动画 | **P0** | 新增 |
| | 完整右键菜单（下一首播放 `insertNext`、加入队列、加入混合歌单、设为 1–3 心、查看歌手/专辑、复制/定位/编辑） | **P0** | 补齐（原在线右键极简） |
| | 队列抽屉重设计（支持全屏播放页内侧滑抽屉 + 拖拽排序 + 清空 + 保存为歌单） | **P0** | 升级 |
| | 多标签页 `BroadcastChannel` 状态同步 + 远程控播 + 一键「在此接管播放」 | **P1** | 新增（补全 Web Locks） |
| | 智能音源替补（灰歌/无权限时可选自动匹配本地库或其它已启用平台） | **P2** | 新增 |
| **沉浸播放页与歌词** | **逐字卡拉 OK 平滑扫色歌词**（解锁已有 KRC/QRC/YRC `words` 字段 + 翻译 + 罗马音） | **P0** | 升级（释放已有解析器） |
| | 封面主色动态提取与自适应氛围渐变（符合 WCAG 对比度约束） | **P1** | 新增 |
| | 三种播放舞台模式：经典双栏（封面/黑胶+歌词）、沉浸歌词、极简律动 | **P1** | 新增 |
| | 播放页内完整控播：3 心分级、音量、音质切换、歌词偏移（支持在线曲目本地记忆偏移）、队列抽屉 | **P0** | 补齐 |
| **DSH 宿主集成与 AI** | **常驻 Host→Client SSE 事件流**（`/music/events`）+ `AudioHost` 常驻执行 Agent 指令 + 双向回执 | **P0** | 架构修复（根治切页失灵） |
| | AI 工具集升级：`music_state`、`music_control`、`music_search`、`music_curate`、`music_library_assist` | **P1** | 全面升级 |
| | 顶部栏微件升级：两行歌词 + Hover 轻量播控（上一首/播停/下一首），无歌词时优雅退化为歌名微件 | **P0** | 升级 |
| | 专注模式 / 番茄声场（Focus Timer + 柔和淡出 + 一键 Ducking 降音至 25%） | **P2** | 新增创意场景 |
| | 一键「问 AI 这首歌」（带曲目元数据 + 歌词片段快速发起对话） | **P2** | 新增创意场景 |
| **本地库管理与设置** | 本地库元数据持久化索引（SQLite，冷启动秒开、修改单曲仅增量更新）+ 解除 5000 首硬上限 | **P0** | 架构升级 |
| | 本地库整理工作台（缺元数据一键筛选、重复曲目保留最高音质、插件回收站恢复/清空 UI） | **P1** | 升级（补全回收站 UI） |
| | 独立设置视图页（外观与主题 / 歌词 / 播放与音频 / 在线账号与缓存 / 本地曲库 / AI 联动 / 快捷键与引导） | **P0** | 重设计（替代 360px 浮层） |
| | 云端歌单双向写同步（收藏到酷狗/网易云/QQ 歌单，复用 provider 已有写接口） | **P2** | 新增 |
| **未来可选演进** | 10 段参数均衡器（Web Audio `BiquadFilterNode`）、双甲板无缝 Crossfade、按需 AI 歌词翻译、独立桌面悬浮歌词窗（需宿主 Electron IPC 能力确认）、自定义音源扩展协议 | **Future** | 预留架构扩展点，暂不纳入首期 |

---

## 4. 视觉设计体系

### 4.1 美学方向：**Acoustical Glass（声学琉璃）**

- **气质定位**：冷静、克制、富有精密声学仪器感与柔和通透层次的现代桌面应用美学（融合 DSH 工程理性、Apple Music 的材质景深与 Teenage Engineering 式的数值精密感）。
- **核心视觉法则**：
  - **浏览态静谧**：背景严格承袭 DSH 主表面，色彩克制，让专辑封面成为唯一的视觉焦点。
  - **播放态浸润**：仅在「沉浸播放页」与「底部悬浮控制坞」引入基于当前专辑封面提取的低饱和氛围光（Ambient Tint），确保文字对比度始终满足 WCAG AA（≥ 4.5:1）。
  - **零视觉杂音**：全站彻底移除原生 `<select>` 与 Emoji 图标，100% 使用 1.75px 描边风格的统一 SVG 图标系统。

### 4.2 设计令牌体系（100% 锚定 DSH 原生令牌）

所有插件内部变量以 `--mp-*` 命名，强制通过 DSH 语义令牌映射，并提供深色/浅色双主题安全回退（利用 `color-mix()` 与 `light-dark()` / 宿主主题属性适配，彻底根除浅色模式破损）：

| 令牌分组 | 插件语义令牌 | 映射到 DSH 宿主令牌 | 浅色/深色适配规则 |
| :--- | :--- | :--- | :--- |
| **表面层级** | `--mp-bg-canvas` | `var(--dsw-alias-bg-base)` | 主画布底色 |
| | `--mp-bg-rail` | `var(--dsw-alias-bg-layer-1)` | 左侧内导航、卡片容器 |
| | `--mp-bg-elevated` | `var(--dsw-alias-bg-layer-2)` | 浮层、菜单、抽屉 |
| | `--mp-bg-subtle` | `var(--dsw-alias-bg-layer-3)` | 输入框、徽章、芯片默认态 |
| | `--mp-bg-glass` | `color-mix(in srgb, var(--dsw-alias-bg-layer-1) 76%, transparent)` | 底部悬浮播控坞（配合 `backdrop-filter: blur(24px) saturate(1.4)`），深浅主题自动通透 |
| **文本层级** | `--mp-text-primary` | `var(--dsw-alias-label-primary)` | 标题、歌名、激活歌词 |
| | `--mp-text-secondary` | `var(--dsw-alias-label-secondary)` | 歌手、专辑、次级按钮 |
| | `--mp-text-tertiary` | `var(--dsw-alias-label-tertiary)` | 时长、播放次数、元数据辅助 |
| | `--mp-text-caption` | `var(--dsw-alias-label-caption)` | 计数角标、表头说明 |
| **品牌与语义** | `--mp-accent` | `var(--dsw-static-deepseek-450, var(--dsw-alias-brand-primary))` | 当前播放态、激活导航、主操作 |
| | `--mp-accent-soft` | `color-mix(in srgb, var(--mp-accent) 12%, transparent)` | 当前行高亮底色、选中芯片 |
| | `--mp-ambient-1 / -2` | 动态提取（默认 `--mp-accent` 柔和变体） | 仅用于沉浸播放页光晕与播控坞顶边微光 |
| | `--mp-love-1 / 2 / 3` | 渐变玫瑰粉 → 暖珊瑚红（语义区分 1/2/3 心） | 喜爱度分级视觉辨识 |
| | `--mp-vip` | 琥珀金（深浅模式独立调校对比度） | VIP 标识徽章 |
| | `--mp-success` | `var(--dsw-alias-state-success-primary)` | 已缓存图标、保存成功、已登录 |
| | `--mp-warn / --mp-danger` | `var(--dsw-alias-state-warn-primary)` / `state-error-primary` | 路径警告、删除确认、错误态 |
| **边框与阴影** | `--mp-border-subtle` | `var(--dsw-alias-border-l1)` | 列表分隔、卡片弱描边（`0.5px` / `1px`） |
| | `--mp-border-default` | `var(--dsw-alias-border-l2)` | 浮层、输入框、胶囊 |
| | `--mp-shadow-dock` | `var(--dsw-elevation-prominent)` | 悬浮播控坞与抽屉阴影 |

### 4.3 排版、间距与圆角规范

- **字阶规范（Type Scale）**：
  - 页面主标题：`20px / 28px`，`font-weight: 600`，`letter-spacing: -0.01em`
  - 区块标题 / 歌单名：`15px / 22px`，`font-weight: 600`
  - 歌曲名（列表主行）：`13.5px / 20px`，`font-weight: 500`（正在播放时 `600`）
  - 副标题（歌手 / 专辑 / 导航项）：`12.5px / 18px`，`font-weight: 400`
  - 辅助数值（时长、码率、播放次数、徽章）：`11px / 16px`，强制 `font-variant-numeric: tabular-nums`
  - 沉浸歌词（可配置）：默认 `22px / 1.55`，`font-weight: 600`（当前句 `700`），译文按 `75%–85%` 缩放
- **空间网格**：4px 基准网格（`4 / 8 / 12 / 16 / 20 / 24`）；列表行高统一收敛为 **56px**（紧凑高信息密度，相比现行 72px 同屏可多展示约 28% 曲目，封面 `40×40px` 圆角 `6px`；同时在设置中提供「舒适 64px / 紧凑 52px」密度切换）。
- **严格分层 Z-Index 体系**（替代现行 16 个混乱数值）：
  - `L0 (0–10)`：画布与列表内容、粘性表头（`z: 10`）
  - `L1 (20)`：底部悬浮播控坞、右下角定位 FAB
  - `L2 (30)`：沉浸播放页（`NowPlaying`）
  - `L3 (40)`：侧滑抽屉（队列抽屉、歌词设置抽屉，播放页内外统一层级，不再互遮！）
  - `L4 (60)`：上下文菜单、下拉选择器、命令搜索面板（`⌘K`）
  - `L5 (80)`：模态弹窗（元数据编辑、在线匹配、扫码登录、引导）
  - `L6 (100)`：Toast 轻提示与确认气泡

### 4.4 动效与微交互规范

- **物理曲线**：面板滑入/抽屉展开使用 `cubic-bezier(0.22, 1, 0.36, 1)`（`280ms`）；微交互 hover/press 使用 `140ms ease-out`；全站严格遵循 `@media (prefers-reduced-motion: reduce)` 降级为无位移淡变。
- **实时音频律动**：列表当前播放行封面内嵌 3 条微型均衡器动态柱；沉浸播放页可选柔和底边频谱；侧栏与顶部栏仅在播放中展现低饱和动态呼吸点，暂停即静止。
- **进度条精密反馈**：日常态 3px 细线，Hover 自动柔和增高至 6px 并浮现拖拽圆点与精确时间预览气泡（`02:14`），拖动期间不抖动、松手即精准 Seek。

---

## 5. 交互设计及关键用户流程

### 5.1 导航心智与空间结构

放弃「顶栏塞满来源 Tab + 二级本地 Tab + 歌单横条 + 控制芯片」的堆叠模式，升级为 **左侧轻量导航栏 + 主内容区 + 底部悬浮播控坞** 的经典桌面播放器范式（窄屏自动折叠为图标栏/抽屉）：

- **一处搜索**：顶部统一搜索框（`⌘K` 或 `/` 聚焦），默认在当前上下文快速过滤，支持一键切换「全部 / 酷狗 / 网易云 / QQ / 本地」结果，**彻底消除双搜索框**。
- **一处喜爱**：无论在本地列表、酷狗歌单、搜索结果、还是沉浸播放页，每一首歌都拥有统一的 **3 阶心标**（单击循环 `♡ → ♥ → ♥♥ → ♥♥♥ → ♡`，或长按/右键直选心级）。
- **一处排序与筛选**：所有曲目列表共用同一套自定义的 `SortDropdown` + `FilterChips`（心级筛选、仅看已缓存、仅看缺元数据等），**零原生 `<select>`**，且筛选为空时控制栏永不消失。
- **一处设置**：点击左侧栏底部「设置」直接进入全宽独立设置视图（左右分栏或分段卡片），扫码登录、文件夹浏览、缓存列表均拥有充裕展示空间，告别 360px 弹窗套弹窗。

### 5.2 关键用户流程图

#### 流程一：流式首播 + 后台缓存落盘 + Seek 零卡顿升级

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户/UI
  participant E as PlaybackEngine (Web)
  participant H as Host Stream Proxy
  participant C as OnlineCache (Disk)
  participant P as 音乐平台 CDN

  U->>E: 双击播放在线曲目 (未缓存)
  E->>E: 状态切换为 loading，UI 显示柔和缓冲环
  E->>H: GET /music/online/stream?provider=kugou&id=xxx
  H->>C: lookup(provider, id, quality)
  alt 缓存命中
    C-->>H: 返回本地文件元信息
    H-->>E: 200/206 本地磁盘读取 (X-Music-Cache: hit)
    E->>E: 小于 60ms 转 Blob 并立即起播，Seek 原生可靠
  else 缓存未命中
    H->>P: 解析直链并拉流 (转发 Range / 全量拉取)
    P-->>H: 音频字节流
    par 边下边播
      H-->>E: 流式转发音频响应 (X-Music-Cache: miss)
      E->>E: 首包到达 (~400ms) 立即出声!
    and 边播边写盘
      H->>C: createSink() 流式写入 .tmp
      C-->>H: 完整下载后原子 rename 落盘 + 更新 SQLite 缓存索引
      H-->>E: SSE 推送 cache.ready { trackKey }
    end
    opt 用户在播放中拖动进度条 (Electron Seek 保护)
      alt 缓存已落盘
        E->>H: 请求已缓存本地文件转 Blob，无缝定位到目标秒数
      else 缓存尚未完成
        E->>H: 带 Range 透传请求，校验 currentTime 后更新播放点
      end
    end
  end
  Note over E,H: 同时触发 POST /music/online/prime 后台预热队列下一首
```

#### 流程二：DSH 对话页 AI 自然语言控播与歌单策展（常驻 SSE 架构）

```mermaid
sequenceDiagram
  autonumber
  participant User as 用户 (对话页)
  participant Agent as DeepSeek Agent
  participant Host as Music Host Plugin
  participant SSE as SSE Channel (/music/events)
  participant Audio as AudioHost (shell.overlay 常驻)

  User->>Agent: "帮我放一首周杰伦的晴天，音量调到 30%"
  Agent->>Host: 调用工具 music_search(query="周杰伦 晴天", sources=["kugou","local"])
  Host-->>Agent: 返回结构化候选列表 (含本地/在线、音质、已缓存、播放次数)
  Agent->>Host: 调用工具 music_control(action="play_tracks", tracks=[topMatch], volume=0.3)
  Host->>SSE: 推送 command { cmdId, action, payload }
  SSE-->>Audio: <50ms 实时送达 (即使 MusicPanel 未打开!)
  Audio->>Audio: 执行加载播放 + 音量淡变至 0.3
  Audio->>Host: POST /music/control/ack { cmdId, ok: true, nowPlaying }
  Host-->>Agent: 返回真实执行结果 { ok: true, track: "晴天 - 周杰伦", volume: 0.3 }
  Agent-->>User: "已为你播放《晴天》（酷狗·无损，已缓存），音量调至 30%。"
  Note over Audio: 顶部栏微件同步浮现两行歌词与播放呼吸态
```

#### 流程三：本地曲库元数据缺损一键修复

```mermaid
flowchart LR
  A["进入「本地曲库」"] --> B["筛选芯片：缺元数据 / 缺封面"]
  B --> C["点击曲目行「补全信息」或批量选中"]
  C --> D["右侧抽屉 / 编辑弹窗自动并发检索 4 源<br/>(网易云 / QQ / iTunes / MusicBrainz)"]
  D --> E["差异对比预览<br/>(原字段 vs 候选字段 + 封面分辨率)"]
  E --> F["确认写回"]
  F --> G["Host 临时文件写入 + 回读校验 + 原子替换"]
  G --> H["SQLite 仅增量刷新该曲目记录<br/>(不清空全库缓存)"]
  H --> I["SSE 通知前端局部刷新行与封面"]
```

### 5.3 快捷键与无障碍交互体系

- **作用域隔离**：所有单键快捷键仅在音乐面板获得焦点（或沉浸播放页开启）且焦点不在 `input/textarea/select/contenteditable` 时生效，绝不污染 DSH 对话输入框。
- **统一快捷键表**：

| 快捷键 | 功能 | 生效范围 |
| :--- | :--- | :--- |
| `Space` | 播放 / 暂停 | 音乐面板 / 播放页 |
| `←` / `→` | 快退 / 快进 5 秒（`Shift` 为 30 秒） | 音乐面板 / 播放页 |
| `↑` / `↓` | 音量 ±5%（播放页内）或列表上下导航 | 上下文感知 |
| `N` / `P` 或 `⌘/Ctrl + →/←` | 下一首 / 上一首 | 音乐面板 / 播放页 |
| `L` | 切换当前曲目喜爱度（循环 1/2/3 心） | 音乐面板 / 播放页 |
| `M` | 静音 / 取消静音 | 音乐面板 / 播放页 |
| `Q` | 打开 / 收起播放队列抽屉 | 音乐面板 / 播放页 |
| `/` 或 `⌘/Ctrl + K` | 聚焦全局搜索 | 音乐面板 |
| `F` | 展开 / 收起沉浸播放页 | 音乐面板 |
| `Esc` | 逐层关闭弹窗 → 抽屉 → 播放页 → 清空搜索 | 音乐面板 |

---

## 6. UI 布局与组件规划

### 6.1 主面板空间布局草图

#### 桌面标准宽度（容器宽 `>= 860px`）

```text
+----------------------------------------------------------------------------------+
| [Sidebar 208px]      | [Top Context Bar 52px]                                    |
|                      |  (Q 搜索本地与在线歌曲、歌手、歌单...  ⌘K)   [刷新] [通知] |
|  发现与精选          +-----------------------------------------------------------+
|   ✦ 为你推荐         | [View Header: 我喜欢 (1,654 首)]                          |
|   ▤ 排行榜           |  [▶ 播放全部] [⇄ 随机] [过滤: 全部 ♥ ♥♥ ♥♥♥ 已缓存] [排序▾]|
|                      +-----------------------------------------------------------+
|  我的音乐            |  #  封面  标题 / 歌手            专辑        时长   操作   |
|   ♥ 我喜欢           | --------------------------------------------------------- |
|   ◷ 最近播放         |  01 [██] 晴天 [↓]                叶惠美      04:29  ♥♥♥ ⋯ |
|   ♫ 本地曲库         |          周杰伦 · ▶ 12 次 · VIP                           |
|   📊 收听统计        |  02 [██] 七里香 [↓]              七里香      04:59  ♥♥♡ ⋯ |
|                      |          周杰伦 · ▶ 8 次                                  |
|  歌单          [+]   |  ... (VirtualList 56px 紧凑行，支持列表/封面网格切换)      |
|   ▸ 自建歌单 (3)     |                                                           |
|     · 深夜写代码     |                                                           |
|     · 轻音乐聚焦     |                                                           |
|   ▾ 酷狗云歌单 (11)  |                                               [⌖ 定位]    |
|     · 我喜欢         |  +-----------------------------------------------------+  |
|     · 欧美精选       |  | [封面] 晴天 · 周杰伦  [♥♥♥]  | ⇄ ⏮ [▶] ⏭ ☰ | 🔊 ── |  |
|                      |  | ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━●━━━━━━━━━━━━━━━━━━━ |  |
| -------------------- |  +-----------------------------------------------------+  |
|  ⬇ 缓存 1.4 GB       |        Floating Glass Dock (悬浮磨砂播控坞 64px)           |
|  ⚙ 设置              |                                                           |
+----------------------+-----------------------------------------------------------+
```

#### 窄屏 / 分栏模式（容器宽 `< 860px`，基于 CSS `@container`）

- `640px – 859px`：左侧导航栏自动收缩为 **56px 图标轨**（Hover 显示 Tooltip），列表隐藏「专辑」列仅保留「封面 + 标题/歌手 + 时长 + 心标/操作」。
- `< 640px`：左侧栏隐藏并转为顶部抽屉菜单按钮，悬浮播控坞隐藏次级按钮（仅保留封面、标题、播停、下一首、队列按钮），保证在 DSH 侧边双开分屏下依然清晰可用。

### 6.2 沉浸播放页（Now Playing Stage）布局

```text
+----------------------------------------------------------------------------------+
| [⌄ 收起]             来自：酷狗 · 我喜欢             [舞台模式▾] [Aa 歌词] [译]  |
|                                                                                  |
|     +-------------------------+        ┌────────────────────────────────────┐    |
|     |                         |        │     故事的小黄花                    │    |
|     |     [ 专辑封面 / 黑胶 ]  |        │     从出生那年就飘着                │    |
|     |    (封面主色柔和流光)    |        │                                    │    |
|     |                         |        │   ▶ 童年的荡秋千 随记忆一直晃到现在  │    |
|     +-------------------------+        │     (逐字平滑高亮扫色 + 双语译文)    │    |
|                                        │                                    │    |
|           晴天 · [FLAC]                │     Re So So Si Do Si La           │    |
|         周杰伦 · 叶惠美                 │     So La Si Si Si Si La Si La So  │    |
|       [♥♥♥]  [💬 问AI]  [⋯]           └────────────────────────────────────┘    |
|                                                                                  |
|  +----------------------------------------------------------------------------+  |
|  | 01:24 ━━━━━━━━━━━━━━━━━━━━━━━━●━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 04:29   |  |
|  | [专注定时]        [⇄]   [⏮]   [ ⏸ ]   [⏭]   [☰ 队列]      [品质▾] [🔊 ───] |  |
|  +----------------------------------------------------------------------------+  |
+----------------------------------------------------------------------------------+
```
*(注：点击 `[☰ 队列]` 时，从播放页右侧平滑滑出 340px 玻璃态队列抽屉，不关闭播放页、不发生 z-index 冲突。)*

### 6.3 DSH 宿主全域微件规划

| 宿主槽位 | 组件名 | 职责与改造点 |
| :--- | :--- | :--- |
| `shell.overlay` (`order: 15`) | `AudioRuntimeHost` | 常驻音频载体 + Web Audio 管线 + **常驻 SSE 客户端**（接管 Agent 指令执行与回执）+ 多标签页 `BroadcastChannel` 协调器。 |
| `shell.overlay` (`order: 16`) | `GlobalQueueDrawer` | 全局共享队列浮层（从对话页输入框按钮呼出时使用；在音乐面板/播放页内优先使用面板内嵌抽屉，避免冲突）。 |
| `sidebar.panellist` (`id: music`) | `MusicNavBadge` | 纯粹在槽位自身 DOM 内渲染音符图标 + 播放中微呼吸指示点（**彻底移除脆弱的父级 DOM 遍历与 `position: fixed` 坐标 hack**）。 |
| `conversation.session.header.utilities` | `HeaderNowPlayingPill` | 对话页顶部栏右侧微件：播放中有歌词时展示两行歌词（当前+下一句），无歌词时展示「歌名 · 歌手」；Hover 浮现极简「⏮ ⏸/▶ ⏭」三键（带防误触延迟），点击正文直达沉浸播放页。共享统一 `LyricStore`。 |
| `conversation.input.dock` / `conversation.input.right` | `ComposerMusicWidgets` | 保留作为可选增强项（默认仅保留队列按钮或按偏好开启），与 `HeaderNowPlayingPill` 共享同一 `LyricStore`，零重复请求。 |
| `plugins.row.config` | `PluginQuickConfig` | 新增 DSH 插件管理器内嵌配置摘要卡（展示本地目录数、在线登录状态、缓存占用及直达音乐设置的快捷入口，对标 `dsh-superagent`）。 |

### 6.4 前端组件树规划

```text
src/client/
├── index.tsx                     # Cordis Client 插件入口，注册 6-7 个槽位与 i18n
├── engine/
│   ├── audio-engine.ts           # 核心音频引擎（流式首播 + Blob Seek 升级 + GainNode 音量/淡变）
│   ├── tab-coordinator.ts        # Web Locks 选主 + BroadcastChannel 状态同步/接管
│   ├── color-extractor.ts        # 离屏 Canvas 专辑封面主色提取 + WCAG 对比度校准
│   └── sse-bridge.ts             # 常驻 SSE 订阅 + Agent 指令执行器 + 双向 ACK 回执
├── store/
│   ├── playback-store.ts         # React useSyncExternalStore 封装（拆分为状态流与高频时间流）
│   ├── lyric-store.ts            # 全局共享歌词缓存 + 行/逐字索引计算（供 3 处组件复用）
│   ├── library-store.ts          # 本地曲库、在线歌单、喜爱度、播放次数与缓存标记状态
│   └── navigation-store.ts       # 当前路由视图、搜索词、筛选、排序与会话持久化
├── api/
│   └── music-client.ts           # 强类型 HTTP 客户端（共享 src/shared/api-types.ts）
├── components/
│   ├── ui/                       # 原子控件：Button, Icon, Dropdown, Slider, Switch, Dialog, Drawer, Toast, EmptyState
│   ├── track/                    # TrackRow, TrackGrid, VirtualScroller, HeartRating, TrackContextMenu
│   ├── player/                   # FloatingDock, SeekBar, VolumeControl, SpectrumCanvas, QueueDrawer
│   └── now-playing/              # NowPlayingStage, VinylArtwork, WordByWordLyrics, LyricPopover
├── views/
│   ├── DiscoverView.tsx          # 发现首页（每日推荐、排行榜、推荐歌单、最近常听）
│   ├── SearchView.tsx            # 全局统一搜索（聚合本地 + 在线）
│   ├── FavoritesView.tsx         # 统一我喜欢（支持按来源与 1–3 心过滤）
│   ├── RecentView.tsx            # 统一最近播放（本地 + 在线 + 云端历史）
│   ├── LocalLibraryView.tsx      # 本地曲库（歌曲/专辑/歌手/文件夹 + 曲库整理抽屉）
│   ├── PlaylistView.tsx          # 自建混合歌单 & 平台云歌单详情
│   ├── StatsView.tsx             # 跨源收听统计仪表盘
│   └── SettingsView.tsx          # 独立全宽设置页（6 个清晰分区）
├── modals/
│   ├── TagEditorModal.tsx        # 标签与封面编辑器（含 4 源匹配对比）
│   ├── OnlineLyricModal.tsx      # 在线歌词搜索与预览写入
│   ├── QrLoginModal.tsx          # 多平台扫码登录
│   ├── FolderBrowserModal.tsx    # 宿主目录选择器
│   ├── DuplicatesTrashModal.tsx  # 重复曲目清理 + 回收站恢复/清空
│   └── OnboardingModal.tsx       # 首次使用引导
└── styles/
    ├── tokens.css                # --mp-* 语义令牌映射（深浅双主题）
    ├── layout.css                # 主壳层与 @container 响应式规则
    ├── components.css            # 通用原子与列表/卡片样式
    ├── player.css                # 悬浮播控坞与沉浸播放页（含逐字歌词动画）
    └── widgets.css               # 顶部栏、侧栏与输入框微件样式
```

---

## 7. 技术架构及核心数据流

### 7.1 总体分层架构

```mermaid
flowchart TB
  subgraph DSH_Host["DSH Host Process (Node.js ESM)"]
    Entry["src/index.ts (Cordis Composition Root)"]
    
    subgraph Interface_Layer["接入层 (Glue)"]
      HttpRouter["HTTP Router (/music/*)<br/>Loopback + SameOrigin 守卫"]
      SseHub["SSE EventHub (/music/events)<br/>心跳 + 广播 + 指令回执"]
      AiTools["DSH Agent Tools (5 个工具)<br/>+ SystemPrompt 注入"]
    end

    subgraph Service_Layer["领域服务层 (Core Services)"]
      LibSvc["LibraryService<br/>增量扫描 / 标签读写 / 回收站"]
      OnlineSvc["OnlineService<br/>聚合搜索 / 发现 / 榜单 / 歌单"]
      StreamSvc["StreamProxyService<br/>Range 代理 / 流式落盘 / 预热"]
      StatsSvc["StatsAndHistoryService<br/>统一计次 / 时长 / 历史聚合"]
      PlaylistSvc["PlaylistService<br/>混合歌单 / 统一喜爱度"]
      ControlSvc["ControlBridgeService<br/>指令分发 + 超时回执等待"]
    end

    subgraph Adapter_Layer["适配器与存储层"]
      Providers["Provider Adapters<br/>KuGou / NetEase / QQ + KRC/QRC/YRC"]
      SqliteRepo["MusicDatabase (node:sqlite)<br/>music.db (WAL 模式)"]
      JsonRepo["Config & Secrets (json-store)<br/>settings.json + providers.json (0600)"]
      DiskCache["OnlineCache (FS LRU 10GB)<br/>cache/online/"]
    end
  end

  subgraph DSH_Web["DSH Web / Electron Client (tsdown CJS Bundle)"]
    Overlay["AudioRuntimeHost (shell.overlay 常驻)"]
    Engine["AudioEngine + WebAudio Gain/Analyser"]
    Stores["External Stores<br/>Playback / Lyric / Library / Nav"]
    Panel["MusicPanel UI (main 槽位)"]
    Widgets["Header / Sidebar / Composer 微件"]
  end

  Entry --> HttpRouter & SseHub & AiTools
  HttpRouter --> LibSvc & OnlineSvc & StreamSvc & StatsSvc & PlaylistSvc & ControlSvc
  AiTools --> LibSvc & OnlineSvc & StatsSvc & PlaylistSvc & ControlSvc
  ControlSvc --> SseHub
  LibSvc & StreamSvc --> SseHub

  LibSvc --> SqliteRepo
  StatsSvc --> SqliteRepo
  PlaylistSvc --> SqliteRepo
  StreamSvc --> DiskCache & SqliteRepo & Providers
  OnlineSvc --> Providers & JsonRepo
  LibSvc --> JsonRepo

  SseHub -.->|SSE 实时推送| Overlay
  Overlay <--> Engine
  Overlay --> Stores
  Panel & Widgets <--> Stores
  Panel & Engine -->|REST / Stream HTTP| HttpRouter
```

### 7.2 统一数据模型（Domain Model）

#### 1. 统一曲目键（`TrackKey`）与标准曲目结构（`UnifiedTrack`）

```ts
type TrackSource = 'local' | 'kugou' | 'netease' | 'qq'

// 统一主键格式：
// - 本地：local:<sha1(canonicalAbsPath)>（同时保存 absPath 字段用于文件系统访问）
// - 在线：online:<provider>:<providerTrackId>
type TrackKey = string

interface UnifiedTrack {
  key: TrackKey
  source: TrackSource
  providerId?: string          // 在线平台歌曲 ID / hash
  absPath?: string             // 本地文件真实路径（仅 source === 'local'）
  title: string
  artist: string
  album: string
  year?: number
  durationSec: number
  coverUrl?: string            // 在线直链或 /music/cover?key=...
  hasCover: boolean
  quality?: {
    codec?: string
    bitrate?: number
    sampleRate?: number
    hint?: 'VIP' | 'SQ' | 'HR' | ''
  }
  // 用户态聚合视图字段（查询时关联注入）
  likeLevel: 0 | 1 | 2 | 3
  plays: number
  lastPlayedAt?: number
  addedAt?: number
  cached?: boolean
}
```

#### 2. 逐字歌词结构（`LyricsPayload`）

```ts
interface LyricWord {
  t: number       // 开始秒
  end: number     // 结束秒
  text: string
}

interface LyricLine {
  t: number
  end?: number
  text: string
  words?: LyricWord[]          // 由既有 krc.js / qrc.js / yrc.js 直接透出！
  translation?: string
  romanization?: string        // 酷狗 KRC [language] type=0 罗马音
}

interface LyricsPayload {
  trackKey: TrackKey
  timed: boolean
  wordLevel: boolean
  source: 'embedded' | 'sidecar' | 'krc' | 'qrc' | 'yrc' | 'lrc' | null
  offsetMs: number             // 本地与在线曲目均支持独立偏移记忆！
  lines: LyricLine[]
}
```

#### 3. 混合存储 Schema（`music.db` SQLite + 双 JSON）

```mermaid
erDiagram
  TRACK_INDEX {
    text track_key PK
    text abs_path UK
    text root_dir
    text folder_rel
    integer mtime_ms
    integer size_bytes
    text title
    text artist
    text album
    integer year
    real duration_sec
    integer sample_rate
    integer bitrate
    text codec
    integer has_cover
    text py_full
    text py_initials
    integer indexed_at
  }

  TRACK_USER_STATE {
    text track_key PK
    text source
    integer like_level
    integer lyric_offset_ms
    real last_position_sec
    integer total_plays
    real total_seconds
    integer last_played_at
    text meta_json
  }

  DAILY_STATS {
    text track_key PK
    text day_key PK
    integer plays
    real seconds
    integer last_at
  }

  PLAY_HISTORY {
    integer id PK
    text track_key
    text source
    integer played_at
    text meta_json
  }

  PLAYLISTS {
    text id PK
    text name
    text description
    text cover_url
    integer created_at
    integer updated_at
  }

  PLAYLIST_ITEMS {
    text playlist_id PK
    text track_key PK
    integer position
    integer added_at
    text meta_json
  }

  ONLINE_CACHE_INDEX {
    text track_key PK
    text provider
    text track_id
    text audio_ext
    text requested_quality
    text actual_quality
    integer audio_bytes
    integer has_lyric
    integer last_access_ms
    text meta_json
  }

  KV_STATE {
    text key PK
    text value_json
    integer updated_at
  }

  PLAYLISTS ||--o{ PLAYLIST_ITEMS : contains
  TRACK_USER_STATE ||--o{ DAILY_STATS : aggregates
```

> **安全隔离保留**：`settings.json`（用户配置）与 `providers.json`（`mode: 0600`，登录 Cookie/Token 与设备标识）继续独立存于 `<DSH_HOME>/music/`，不进 SQLite，确保凭证隔离、最小权限与人工可排障。

### 7.3 实时事件总线与并发模型

1. **Host → Client SSE 事件通道（`GET /music/events`）**：
   - 使用标准 HTTP `text/event-stream`，每 25 秒发 `: ping` 保活，断线后客户端按指数退避（1s → 2s → 5s → 15s）自动重连。
   - 推送事件类型：
     - `control.command`：Agent 工具下发的控播指令（含 `cmdId`、超时时间），仅由当前 **Leader Tab** 执行并回调 `POST /music/control/ack`；若 3 秒内无活跃标签页响应，Host 向 Agent 返回诚实错误「当前没有打开的 DSH 音乐播放客户端」。
     - `cache.progress` / `cache.ready`：流式缓存写入进度与完成通知（取代前端轮询 `cache/status`）。
     - `library.scan.progress` / `library.updated`：大曲库扫描进度与单曲标签变更局部增量更新。
     - `stats.updated`：计次/统计权威值同步。
2. **并发与竞态控制**：
   - **Host 侧**：SQLite (`DatabaseSync`) 同步事务天然串行防竞争，WAL 模式保障读写并发；在线预取 `primeQueue` 限制并发 ≤ 2 且与正在播放的流共享去重表（`inflightStreams`），避免同一首歌同时发起两次上游下载；上游请求统一受 `AbortController` 超时 + 有限重试（仅网络抖动重试 1 次，4xx/权限错误快速失败）保护。
   - **Client 侧**：所有异步视图加载使用 `AbortController` + 递增 `requestSeq` 双重防竞态；多标签页通过 `navigator.locks` 选主 + `BroadcastChannel('dsh-music-v2')` 同步快照，非 Leader 标签页可发送远程控制事件（`remote.cmd`）给 Leader 执行，或点击「接管播放」请求 Leader 释放锁并无缝续播。
3. **错误处理与可观测性**：
   - 统一错误码契约：`{ ok: false, error: { code, message, retryable?, action? } }`（例如 `LOGIN_EXPIRED` 附带 `action: 'relogin'`，前端直接渲染「去登录」按钮而非死文字）。
   - Host 侧通过 `ctx.logger` 输出结构化诊断日志（严格脱敏，绝不打印 Cookie/Token/签名原文）。
   - Client 侧保留双层 ErrorBoundary：主面板用可恢复的 `PanelErrorBoundary`（带「重试」与错误详情折叠），宿主对话区微件用 `SilentBoundary`（异常静默降级，绝不拖垮 DSH 对话树）。

### 7.4 插件生命周期与资源回收

- **启动 (`apply(ctx)`)**：校验/初始化目录与 `music.db`（执行幂等 Schema 迁移与旧 JSON 首次导入）→ 注册 HTTP 路由与 SSE Hub → 可选注册 5 个 Agent 工具与精简版 SystemPrompt（明确列出可用工具与已启用平台）。
- **运行中**：惰性打开本地目录扫描（首次访问本地库或后台低优先级预热）；清理残留 `.tmp` 缓存文件。
- **卸载 / 热重载 (`ctx.effect` dispose)**：关闭所有活跃 SSE 响应流 → 中止在途上游 `AbortController` → 等待正在写入的流式缓存安全 abort 清理 `.tmp` → 关闭 SQLite 数据库连接 → 注销路由与工具。客户端沿用单例 `window.__dshMusicRuntime` 句柄，在 HMR/热注入重载时先卸载旧 React 订阅与监听器，保留音频连续性或在必要时平滑挂起。

### 7.5 未来可扩展接口设计

- **`MusicProviderAdapter` 标准接口**：将酷狗/网易云/QQ 收敛为统一的契约接口（`capabilities: { search, stream, lyric, wordLyric, playlists, playlistWrite, dailyRecommend, history, topLists, recommendedPlaylists, qrLogin }`），UI 严格按 `capabilities` 驱动功能显隐（例如不再硬编码「只有酷狗有每日推荐」），未来接入新音源（如 B 站音频、Navidrome/Subsonic 自建媒体服、Apple/Spotify 元数据）无需修改核心层与 UI。
- **音频处理器管线扩展点**：`AudioEngine` 在 `MediaElementSource → [EffectChain] → GainNode → AnalyserNode → Destination` 中预留可插拔 `AudioNode` 链，未来接入 10 段 EQ 或响度均衡（ReplayGain）无需重写播放核心。

---

## 8. 重要设计决策及备选方案

### 决策 1：客户端工程化架构（如何拆解 12,426 行 `client.js`）

| 维度 | 方案 A：继续零构建纯 JS（多文件简单拼接脚本） | 方案 B：TypeScript + `tsdown` 模块化构建（推荐） |
| :--- | :--- | :--- |
| **实现方式** | 拆分多个 `.js` 文件，用自定义 Node 脚本拼成单文件 `client.js` | 对齐官方 `dsh-superagent-prototype`：`src/client/**/*.tsx` + 模块化 `.css`，通过 `tsdown` 编译为 CJS `lib/client.js`（带 `__ModuleLoader__` banner/footer，`neverBundle: ['react', 'react/jsx-runtime', 'react-dom']`） |
| **优点** | 零 devDependencies；无需编译步 | ① JSX + TypeScript 强类型（前后端共享 `src/shared/` 契约）；② 天然兼容官方与旧版 `dsh-super-injector`（输出 `lib/client.js`）；③ 彻底消灭 `h('div', ...)` 嵌套地狱与重复 CSS；④ 支持 `vitest` + `jsdom` 真实 React 组件测试 |
| **缺点** | 无类型检查、无 JSX、无 CSS 模块化，1 万行后重构成本极高且易引入运行时错误 | 需增加 `devDependencies`（`typescript`、`tsdown`、`vitest`、`jsdom`）与 `npm run build` 步（注意：运行时 `dependencies` 仍零增加） |
| **结论** | **推荐方案 B**。已验证 `dsh-superagent-prototype/tsdown.config.ts` 为 DSH 官方标准范式，且构建产物仍为单文件零额外运行时依赖的 `lib/client.js`，完美兼顾开发体验与宿主加载要求。 |

### 决策 2：持久化存储架构（如何治理 8 个割裂的 JSON 文件）

| 维度 | 方案 A：保留多 JSON 文件，仅统一字段与拆分索引 JSON | 方案 B：全量迁入单一 SQLite 数据库 | 方案 C：混合存储 —— `node:sqlite` (`music.db`) + 独立 `settings.json` / `providers.json`（推荐） |
| :--- | :--- | :--- | :--- |
| **数据一致性与性能** | 每 10 秒播放时长 flush 需序列化整份数 MB JSON；5,000+ 本地曲库冷启动重扫慢；跨源聚合查询繁琐 | 强事务、毫秒级索引查询、支持 50,000+ 曲库秒开与 365 天统计聚合 | 同方案 B，同时避免 WAL 文件继承错误权限导致登录凭证泄露 |
| **安全与可维护性** | 人类可读，但 8 份文件数据容易漂移（如 `stats` 31天 vs `play-counts` 400天） | `providers.json` 的 `0600` 权限隔离变弱，用户难以手改配置排障 | `settings.json` 人类可读可手改、`providers.json` 严格 `0600` 隔离；高频/大数据全走 `node:sqlite`（Node 22.19+/24+/26 内置，零原生编译依赖，已在 `dsh-superagent-prototype` 验证） |
| **结论** | **推荐方案 C**，并在核心服务前封装 `Repository` 抽象接口。需在启动时探测 `node:sqlite` 可用性（DSH 最低要求 `Node >=22.19`，已原生内置）。 |

### 决策 3：在线曲目首播延迟与 Electron Seek 兼容性

| 维度 | 方案 A：维持现状（全量下载转 Blob 后起播） | 方案 B：纯 HTTP Range 流直播 | 方案 C：缓存命中走本地 Blob；未命中「流式即时起播 + 后台落盘 + Seek 按需无缝切换」（推荐） |
| :--- | :--- | :--- | :--- |
| **首播耗时** | 标准 128k 约 1–3s；无损 FLAC（30MB）长达 **5–15s 静默** | **~300–600ms 秒响** | 缓存命中 <60ms；未命中 **~400ms 秒响**；配合队列下一首 `prime` 预热，连续听歌几乎全命中 |
| **Electron Seek 稳定性** | 100% 稳定（本地 Blob） | 已知缺陷：Electron 对插件代理流写 `currentTime` 可能静默重置（`client.js:2444`） | 正常顺播全程零切流、零爆音；一旦缓存落盘后发生 Seek，直接切至本地 Blob 精准定位；若缓存未完即 Seek，先走 Range 代理并校验 `currentTime`，若检测到 Electron 重置则自动等待缓存完成并精准跳转（附带加载提示） |
| **结论** | **推荐方案 C**。在保持「零音频爆音」的前提下，彻底消灭未缓存无损曲目的漫长首播等待，同时兜底 Electron Seek 边界。 |

### 决策 4：Host 与 Client 实时通信机制（修复 Agent 控播失效）

| 维度 | 方案 A：把 `setInterval(poll, 2000)` 移到 `AudioHost` | 方案 B：Host→Client 常驻 SSE（`/music/events`）+ 指令执行回执 `POST /music/control/ack`（推荐） |
| :--- | :--- | :--- |
| **实时性与开销** | 平均 1s 延迟，空闲时仍每 2s 发无效 HTTP 请求；无法优雅支持缓存进度/扫描进度推送 | **<50ms 即时触达**，空闲仅 25s 单行心跳注释；统一承接 Agent 指令、缓存进度、扫描进度、库变更增量推送 |
| **Agent 闭环能力** | 盲目返回 `queued: true`，模型无法获知失败原因 | Host 持有一张短生命周期 `pendingCommands` Promise Map（超时 3s），收到 `AudioHost` 回执后把真实播放曲目与结果返回给 Agent |
| **结论** | **推荐方案 B**。DSH `webServer` 基于标准 Node HTTP `ServerResponse`，天然支持 SSE，实现简洁且彻底打通「AI 控播 + 实时状态推送」全链路。 |

### 决策 5：导航信息架构重构方向

| 维度 | 方案 A：保留顶部双行 Tab，微调合并搜索框 | 方案 B：空间双栏（可折叠左侧内导航 + 主舞台 + 独立设置页）（推荐） |
| :--- | :--- | :--- |
| **视觉效率与扩展性** | 在线页仍被歌单横条 + 标签栏 + 控制芯片挤压，未来新增「发现/排行榜/混合歌单/设置」无处安放，继续臃肿 | 顶部垂直 Chrome 从 260px+ 降至 **<100px**；「发现 / 我喜欢 / 最近 / 本地 / 统计 / 自建歌单 / 云端歌单 / 设置」层次一目了然，天然支持窄屏 `@container` 收缩为图标栏 |
| **上手成本** | 零习惯变化 | 符合网易云 / Spotify / Apple Music / YesPlayMusic 肌肉记忆，几乎零学习成本 |
| **结论** | **推荐方案 B**。一次性理顺未来 2–3 年的功能演进空间，并彻底解决双搜索框、统计入口错位、360px 设置浮层拥挤三大顽疾。 |

---

## 9. 现有架构的迁移策略

为确保升级过程**不丢失用户任何已有数据（歌单、收藏、1–3 心分级、播放次数/统计、酷狗/网易云/QQ 登录态、音频缓存）**，且每个阶段都能独立验收与安全回滚，制定以下迁移策略：

### 9.1 保留 / 重构 / 重设计模块清单

| 处理策略 | 涉及现有模块 | 具体说明 |
| :--- | :--- | :--- |
| **直接保留并微调** | `lib/providers/kugou.js`、`netease.js`、`qq.js`、`krc.js`、`qrc.js`、`yrc.js`、`vendor/qrcode.mjs`、`lib/http.js`、`lib/json-store.js`、`lib/tags.js`、`lib/lyrics-write.js`、`lib/meta.js` | 已经过大量真实环境与接口实测验证，保留核心协议与加密逻辑；仅在 `providers/index.js` 外层统一封装标准适配器接口，暴露逐字歌词、榜单、推荐歌单与云歌单写能力。 |
| **结构重构（平滑演进）** | `index.js`、`lib/routes.js`、`lib/library.js`、`lib/online-cache.js`、`lib/config.js`、`lib/settings.js`、`lib/provider-store.js`、`lib/lyrics.js`、`lib/online.js` | 将 `routes.js` 拆分为领域路由子模块；将 `stats.js`、`play-counts.js`、`favorites.js`、`like-levels.js`、`playlists.js`、`playback.js` 统一迁移到 `MusicDatabase` (`node:sqlite`) 背后的 Repository；`library.js` 改为增量索引持久化。 |
| **彻底重设计** | `client.js`（12,426 行单体）、`lib/control.js`（纯内存轮询队列） | `client.js` 全面重构为 `src/client/` 模块化 TypeScript + React + CSS 架构（由 `tsdown` 构建）；`control.js` 升级为基于 SSE 的双向指令桥接器。 |
| **废弃清理** | `client.js` 内死代码 `MiniPlayer`、`PREF_DEFAULTS.miniPlayer`、`queuePos`；旧 `music-panel-patch/` 补丁脚本（升级完成后不再需要外部打补丁） | 在迁移完成验证通过后清理。 |

### 9.2 零数据丢失自动迁移机制（Legacy JSON → `music.db`）

在 Host 首次启动且 `music.db` 不存在（或 `schema_version < 1`）时，自动在**单事务**内执行幂等迁移：

1. **备份先行**：将 `<DSH_HOME>/music/` 下现存的 `stats.json`、`play-counts.json`、`favorites.json`、`like-levels.json`、`playlists.json`、`playback.json` 复制到 `<DSH_HOME>/music/backup-v0.11/`（原文件保留不删，便于紧急回滚！）。
2. **字段映射与合并**：
   - `stats.json`（本地）→ 写入 `TRACK_USER_STATE`（`source = 'local'`，保留 `plays / playSeconds / lastPlayedAt / lastPositionSec / lyricOffsetMs`）与 `DAILY_STATS`。
   - `play-counts.json`（在线）→ 写入 `TRACK_USER_STATE`（`source = provider`，保留 `plays / seconds / lastAt / meta`）与 `DAILY_STATS`。
   - `favorites.json`（本地布尔）→ 映射为对应 `TRACK_USER_STATE.like_level = 1`（若尚未设置更高等级）。
   - `like-levels.json`（在线 1–3 心）→ 写入 `TRACK_USER_STATE.like_level`。
   - `playlists.json` → 写入 `PLAYLISTS` 与 `PLAYLIST_ITEMS`（路径转为统一 `TrackKey`）。
   - `playback.json` → 写入 `KV_STATE['playback']`。
   - `cache/online/` 扫描现有文件 → 一次性回填 `ONLINE_CACHE_INDEX`。
3. **浏览器 `localStorage` 平滑承接**：客户端首次加载新版时，读取旧 `dsh-music.prefs`、`mu.onlineHistory`、`dsh-music.search-history` 迁移到新版偏好键与 Host 历史表，完成后写入迁移标记 `dsh-music.migrated.v2 = 1`，不破坏旧键。
4. **API 路由向后兼容策略**：旧路由 `/music/config`、`/music/library`、`/music/stream`、`/music/online/*`、`/music/stats`、`/music/play-counts` 在 Phase 1–3 期间保持响应契约兼容，确保现有 `tools/verify.mjs` 回归脚本可持续运行直至新测试全覆盖。

---

## 10. 分阶段实施计划

为严格控制变更半径、确保每个里程碑都可独立交付、可运行、可回归验证，拆分为 **5 个逻辑递进阶段**：

### Phase 0：工程基础设施与测试基座搭建（地基阶段）

- **设计目标**：建立 TypeScript + `tsdown` + `vitest` 现代化工程脚手架，保证现有功能 100% 行为等价通过编译与测试。
- **工作范围**：
  - 引入 `tsconfig.json`、`tsdown.config.ts`（双入口：Host ESM `lib/index.js` + Client CJS `lib/client.js`）、`vitest.config.ts`。
  - 定义 `src/shared/`（统一 `TrackKey`、`UnifiedTrack`、`LyricsPayload`、API 响应与 SSE 事件契约类型）。
  - 调整 `package.json` 的 `exports["."]`、`exports["./client"]`、`scripts`（`build / typecheck / test / check`），确保 `dsh-super-injector` 预检与 `npm pack` 均通过。
  - 将现有 `tools/unit.mjs` 纳入自动化测试链路，新增 `jsdom` 客户端测试环境。
- **涉及模块**：`package.json`、`tsdown.config.ts`、`tsconfig.json`、`src/shared/*`。
- **前置依赖**：无（需先确认是否保留 Git 分支上的未提交改动作为基线提交）。
- **预期成果**：`pnpm build && pnpm typecheck && pnpm test` 绿灯，DSH 宿主能无感加载构建后的 `lib/index.js` 与 `lib/client.js`。
- **风险与兼容性**：确保 `package.json` 无 UTF-8 BOM；`lib/client.js` 包含 `__ModuleLoader__` 且 `neverBundle` 排除 `react`。
- **验收标准**：构建产物在本地 DSH 中正常加载，既有 `tools/unit.mjs`（9 项）与 `tools/verify.mjs` 全通。

### Phase 1：Host 后端重构、SQLite 混合存储与 SSE 事件总线

- **设计目标**：解耦 1,727 行 `lib/routes.js`，落地 `MusicDatabase` (`node:sqlite`) 统一数据模型与零丢失迁移，上线常驻 SSE 通道与增量本地库索引。
- **工作范围**：
  - 实现 `src/host/storage/db.ts`（Schema + 事务 + 旧 JSON 自动备份与一次性迁移）及各领域 Repository。
  - 拆分 `lib/routes.js` 为声明式路由 + 8 个领域路由模块（`config / library / stream / online / playlists / stats / tags / events`）。
  - 升级 `LibraryService`：元数据持久化至 `TRACK_INDEX`，支持单曲增量更新、解除 5,000 首硬上限。
  - 升级 `OnlineCache`：同步维护 `ONLINE_CACHE_INDEX` 表，缓存状态查询从 N 次 `fs.stat` 降为单次 SQL 查询，流式落盘实时推送 `cache.progress` / `cache.ready`。
  - 升级 `providers/index.ts`：统一 `MusicProviderAdapter` 能力声明，暴露逐字歌词（`words` + `romanization`）、榜单（`getTopLists` / `getTopListSongs`）、推荐歌单（`getRecommendedPlaylists`）。
  - 实现 `SseHub`（`GET /music/events`）与双向指令桥接器 `ControlBridgeService`（含 `POST /music/control/ack`）。
- **涉及模块**：`src/host/**`（替代 `index.js`、`lib/routes.js`、`lib/stats.js`、`lib/play-counts.js`、`lib/favorites.js`、`lib/like-levels.js`、`lib/playlists.js`、`lib/playback.js`、`lib/library.js`、`lib/control.js`）。
- **前置依赖**：Phase 0 完成。
- **预期成果**：Host 接口性能显著提升（冷启动曲库秒开、缓存查询 <2ms），所有老数据自动迁移至 `music.db` 且原 JSON 完整备份。
- **风险与兼容性**：保留旧 `/music/*` 路径兼容层；严格保障 `isLoopback` / `isSameOrigin` / `isPrivateHost` / `realpath` 沙箱与 `0600` 凭证安全测试不退化。
- **验收标准**：Vitest 后端单元测试覆盖迁移（含脏数据容错）、并发写入、Range 206/416、SSRF 防护、SSE 推送与 ACK 超时回退；`tools/verify.mjs` 全通。

### Phase 2：核心客户端引擎重塑与「声学琉璃」UI 壳层落地

- **设计目标**：彻底替代 12,426 行 `client.js` 单体，交付全新空间双栏布局、深浅双主题设计体系、流式首播引擎、独立音量与完整交互闭环。
- **工作范围**：
  - 实现 `AudioEngine`（缓存走本地 Blob、未缓存流式即时起播 + Electron Seek 保护、`GainNode` 独立音量/静音/淡入淡出、MediaSession）。
  - 实现 `AudioRuntimeHost`（`shell.overlay` 常驻）：挂载 `<audio>`、SSE 订阅器（根治切页后 Agent 控播失效）、`Web Locks` + `BroadcastChannel` 跨标签页同步与接管。
  - 实现共享 `PlaybackStore` / `LyricStore` / `LibraryStore` / `NavigationStore`。
  - 构建 `styles/tokens.css` 与全套原子组件（零原生 `<select>`、零 Emoji、完整深浅主题、`@container` 响应式）。
  - 交付核心视图：`FavoritesView`（统一 1–3 心）、`RecentView`、`LocalLibraryView`（歌曲/专辑/歌手/文件夹 + 标签编辑/在线匹配）、`PlaylistView`（自建混合歌单 + 云歌单）、`SearchView`（全局统一搜索）、`SettingsView`（全宽 6 分区独立设置页）。
  - 交付底部悬浮玻璃播控坞（含 Hover 时间预览进度条、音量滑块、统一 3 心、定位当前行）与完整右键菜单（含下一首播放、加入队列、加入混合歌单）。
  - 升级 DSH 宿主微件：`HeaderNowPlayingPill`（两行歌词 + Hover 极简播控）、纯槽位 `MusicNavBadge`（去 DOM hack）、`PluginQuickConfig`。
- **涉及模块**：`src/client/**`。
- **前置依赖**：Phase 1 完成。
- **预期成果**：视觉质感与交互流畅度实现代际跃升；双搜索框、浅色破损、360px 拥挤浮层、切页控播失效、无损首播久等五大顽疾全部根除。
- **风险与兼容性**：Electron 媒体栈流式首播 + Seek 切换需在真实桌面客户端实测听感与拖动行为。
- **验收标准**：覆盖所有视图渲染、搜索、排序、3 心筛选归零可恢复、右键操作、快捷键作用域隔离、浅色/深色对比度的 Vitest + jsdom 测试套件全通；实机浏览器与 Electron 桌面端人工验收通过。

### Phase 3：沉浸播放页升级、发现首页与全景收听统计

- **设计目标**：打造产品级视觉高光体验（逐字歌词 + 封面流光），释放已有平台发现接口，升级跨源数据洞察。
- **工作范围**：
  - 沉浸播放页 `NowPlayingStage`：
    - 接入逐字平滑扫色歌词渲染（KRC/QRC/YRC `words` + 译文 + 罗马音，兼容普通 LRC 逐行渲染）。
    - 离屏 Canvas 专辑封面主色提取 + WCAG 对比度安全自适应氛围光。
    - 三种舞台模式切换（经典双栏 / 沉浸歌词 / 极简律动）+ 右侧内嵌队列抽屉（零 z-index 冲突）+ 在线曲目歌词偏移持久化。
  - `DiscoverView`（发现首页）：每日推荐 + 平台排行榜（三平台 TopLists）+ 推荐歌单 + 最近常听快捷卡。
  - `StatsView`（收听统计仪表盘）：7 天 / 30 天 / 365 天 / 全部时间跨源汇总、日活跃趋势条形图、Top 曲目 / Top 歌手切换、一键播放排行。
  - 本地曲库整理抽屉与回收站管理 UI（可视化恢复或彻底清空 `<DSH_HOME>/music/trash/`）。
- **涉及模块**：`src/client/components/now-playing/*`、`src/client/engine/color-extractor.ts`、`src/client/views/DiscoverView.tsx`、`StatsView.tsx`、`modals/DuplicatesTrashModal.tsx`。
- **前置依赖**：Phase 2 完成。
- **预期成果**：音乐插件具备完整「发现 → 聆听 → 沉浸 → 整理 → 复盘」闭环。
- **验收标准**：60fps 逐字歌词滚动（无主线程掉帧）、浅色/深色模式下沉浸页文字可读性达标、榜单/每日推荐/统计数据在空态与错误态下均优雅降级。

### Phase 4：DSH AI 深度融合与高阶体验增强

- **设计目标**：将音乐插件从「播放器」升级为「DSH AI 原生声学伴侣」。
- **工作范围**：
  - 注册完整 5 工具套件：`music_state`、`music_control`（扩展音量/模式/定时/插播/入队 + 真实回执）、`music_search`、`music_curate`（AI 创建混合队列或保存歌单）、`music_library_assist`（本地库缺损/重复只读诊断）。
  - 优化 `systemPrompt` 注入文案，指导模型遵循「先查状态/搜索，再精准执行」原则。
  - 上线专注模式 / 番茄声场（可设定专注时长、到点 3 秒柔和淡出、一键 Ducking 降音至 25%）。
  - 上线「问 AI 这首歌」快捷上下文复制/唤起能力。
  - 上线「智能音源替补（灰歌跨源匹配）」开关（默认可配置开启）与云端歌单写同步（可选开关，默认仅显式操作触发）。
- **涉及模块**：`src/host/tools/*`、`src/host/services/fallback.ts`、`src/client/components/focus/*`。
- **前置依赖**：Phase 1（SSE 双向回执）与 Phase 2–3 完成。
- **预期成果**：在对话页与 Agent 协作点歌、组建场景歌单、排查本地曲库均自然流畅、结果准确可验证。
- **验收标准**：模拟 Agent 工具全链路端到端测试通过（含面板未打开、无活跃浏览器标签页、搜索无结果、权限受限等边界 case）。

---

## 11. 验收标准和质量要求

### 11.1 性能指标（硬性门槛）

| 指标项 | 目标值 | 测量方式 |
| :--- | :--- | :--- |
| 主面板冷启动首屏渲染（含缓存歌单/索引） | **≤ 300ms** | Performance Mark（从挂载到列表可见） |
| 1,600+ 首歌单虚拟滚动帧率 | **≥ 55 fps**（目标 60fps） | Chrome DevTools Performance 录屏 |
| 10,000 首本地曲库二次启动读取（命中 SQLite 索引） | **≤ 150ms** | Host `/music/library` 响应耗时 |
| 已缓存在线曲目 / 本地曲目切歌起播 | **≤ 120ms** | 点击到 `playing` 事件触发耗时 |
| 未缓存在线曲目流式首播（正常网络） | **≤ 800ms**（首包出声） | 点击到 `playing` 事件触发耗时 |
| Agent 控播指令端到端延迟（对话页未开音乐页） | **≤ 150ms**（不含上游寻链） | 工具执行到 `AudioHost` ACK 回执耗时 |
| 后台静默播放内存占用（插件增量） | **≤ 80 MB**（不因切歌泄漏 Blob URL） | 连续切歌 50 首后堆快照比对 |

### 11.2 可靠性、安全性与兼容性要求

1. **零数据破坏红线**：
   - 标签/封面写回必须坚持「拷贝临时文件 → 写入 → 全字段与封面回读校验 → 原子 `rename`」；任何异常立即删除临时文件，原音频字节零变动。
   - 重复曲目删除一律移入 `<DSH_HOME>/music/trash/`，严禁静默永久 `unlink`。
   - 数据迁移先完整备份至 `backup-v0.11/`，迁移事务失败自动回滚不损旧数据。
2. **安全边界红线**：
   - HTTP 路由严格校验 `isLoopback` + `isSameOrigin`。
   - 本地文件访问 100% 经 `realpath` + 允许目录树校验；封面代理与下载严格执行域名白名单 + `isPrivateHost` SSRF 防护 + 8MB 大小上限 + 重定向逐跳重检。
   - `providers.json` 严格权限 `0600`，日志、错误信息、前端响应中严禁泄露 Cookie/Token。
3. **主题与布局兼容性**：
   - DSH 深色主题与浅色主题下所有文本对比度 ≥ 4.5:1（大字/图标 ≥ 3:1），零不可见控件。
   - 容器宽度 `480px` / `760px` / `1024px` / `1440px` 四个断点下无横向溢出、无按钮遮挡、无 z-index 错层。
   - 宿主对话页各微件被 `SilentBoundary` 包裹，模拟渲染异常时对话界面不受任何影响。

### 11.3 自动化测试矩阵

- **静态检查**：`tsc --noEmit`（零类型错误）+ `npm run build` + `npm pack --dry-run`（清单校验无遗漏文件、无 BOM）。
- **Host 单元测试（Vitest）**：数据迁移幂等性、SQLite 并发事务、增量扫描、Range 206/416、SSRF 防护、LRU 缓存质量升级、KRC/QRC/YRC 逐字解析、SSE 指令与超时回执、Agent 5 工具契约。
- **Client 组件与引擎测试（Vitest + jsdom）**：AudioEngine 状态机（含首播/Seek/错误跳过/淡入淡出）、TabCoordinator 选主与同步、全视图渲染、统一搜索、3 心筛选归零可退回、右键菜单、快捷键作用域隔离、逐字歌词计算。
- **实机联调回归**：更新 `tools/verify.mjs` 适配本机运行中的 DSH 实例（只读非破坏性探针），并在 Electron 桌面端 + Chrome Web 端执行人工听感与拖动验收清单。

---

## 12. 风险、限制及尚待确认的问题

### 12.1 技术风险与缓解措施

| 风险项 | 可能性 | 影响 | 缓解策略 |
| :--- | :---: | :---: | :--- |
| **非官方在线平台接口变更/风控/限流** | 高 | 中 | Provider 模块严格隔离、单源失败不影响本地与其它源、统一映射清晰错误码与重试/重新登录 CTA；智能音源替补降低单源不可用影响。 |
| **Electron 媒体栈对流式 HTTP Seek 行为差异** | 中 | 高 | 保留「流式首播 → 缓存落盘后 Seek 切 Blob」双保险机制；若真机实测某格式在 Electron 流式起播存在解码异常，可通过特征开关快速回退该格式走 Blob 预取。 |
| **不同 DSH 宿主版本间 Node 版本或 `--dsw-*` 令牌差异** | 中 | 中 | `node:sqlite` 依赖 Node `>=22.19`（与 DSH `engines` 一致），启动时检查版本并输出清晰诊断；CSS 令牌全部保留深浅双色语义回退值；不依赖宿主私有 DOM 结构（已移除侧栏父级遍历 hack）。 |
| **逐字歌词（KRC/QRC/YRC）部分曲目缺失或时间戳漂移** | 中 | 低 | 自动优雅降级为标准 LRC 逐行滚动；提供本地持久化偏移校准（±0.5s / ±0.1s）同时支持本地与在线曲目。 |
| **单次改动面大导致回归** | 中 | 高 | 严格按 Phase 0 → Phase 4 分阶段交付，每阶段可独立验证；Phase 1 保持旧 API 路由兼容，Phase 2 全量替换前端前保留完整单元测试与实机验证。 |

### 12.2 决策确认状态（全部已定稿 · 2026-11-22）

1. **Git 基线**：以当前用户本地仓库与现有改动为基准开发（实施前先做好基线保护/分支隔离，不回退现有增强）。
2. **默认来源策略**：延续「酷狗默认开启 + 本地常驻，网易云 / QQ 在设置页按需开关」。
3. **产品定位**：以**个人主力自用**为核心目标（无需为 npm 公共市场中立性妥协酷狗优先体验）。
4. **喜爱度（1/2/3 心）范围**：不做酷狗 App 抓包云端同步，专注做好**本地 + 在线统一的 1–3 心本地分级体系**。
5. **AI 工具安全边界**：查询 / 播放 / 队列与混合歌单编排可自动执行；修改本地音频标签或移入回收站必须经 UI 显式确认。
6. **日常使用载体**：**仅浏览器网页（Web）**。因此 Phase 2 播放引擎优先采用**原生 HTTP 206 Range 流式首播（~400ms 秒响）+ Host 侧边播边落盘缓存**，无需为 Electron 桌面端做复杂 Seek 绕过，仅保留轻量 `currentTime` 校验与缓存命中本地直读即可，显著降低播放核心复杂度。

---

## 13. 附录：自我设计评审记录与事实边界清单

### 13.1 独立评审发现与修订记录

在完成初稿设计后，从**严格产品评审**与**软件架构评审**双视角进行了独立审查，识别并修正了以下 6 项问题：

1. **【架构修订】放弃「全量塞进 SQLite」，改为混合存储**：初稿拟将所有 8 个 JSON 合并入 `music.db`；评审指出 `providers.json` 含敏感登录态（需严格 `0600` 文件权限，SQLite `-wal/-shm` 易破坏权限边界），且 `settings.json` 需保持人工可读可编辑。最终修订为 **`music.db` + 独立 `settings.json` / `providers.json`**。
2. **【体验修订】放弃「播放中静默热切 Blob」，防止中途爆音**：初稿拟在流式下载完成瞬间把 `<audio>.src` 替换为 `blob:` URL；评审指出未做双甲板交叉同步时，中途替换 `src` 必然产生 50–150ms 听感断音。最终修订为**正常播放全程不换源，仅在用户主动触发 Seek 且缓存已就绪时无缝切换至本地 Blob**，兼顾秒响、零爆音与 Seek 可靠。
3. **【范围收敛】将 10 段 EQ、双甲板 Crossfade、AI 自动翻译歌词移出首期**：评审认为此类功能会显著拉高 Web Audio 复杂度与意外 Token 消耗，偏离核心痛点。最终收敛至 Future 阶段，仅在音频图谱中保留扩展插槽。
4. **【工程兼容性修订】确认 `tsdown` 输出 `lib/client.js` 优于根目录 `client.js`**：初稿曾考虑保持 `./client.js` 零构建；评审对照 `dsh-superagent-prototype` 与 `dsh-super-injector-client-precheck.patch` 后确认，输出至 `lib/client.js` 不仅引入 TypeScript/JSX/模块化 CSS，还天然兼容未打补丁的旧版热注入器。
5. **【宿主解耦修订】移除侧栏父级 DOM 遍历 hack**：现行 `MusicSideIcon` 通过 `while (row.getBoundingClientRect().width > 120)` 猜测宿主侧栏行高宽并 `position: fixed` 定位，风险极高；评审将其降级为槽位内纯呼吸状态点，把快速播控收束到稳定可控的 `HeaderNowPlayingPill`。
6. **【数据统一修订】修复遗漏的「本地 31 天 vs 在线 400 天」统计剪枝不一致**：确保新版 `DAILY_STATS` 对本地与在线统一保留至少 365 天，支撑年度/季度听歌复盘。

### 13.2 信息确定性边界清单

| 类别 | 具体条目 |
| :--- | :--- |
| **已确认事实（代码/实测实证）** | ① `client.js` 为 12,426 行单体、`lib/routes.js` 为 1,727 行；② `control/pending` 轮询位于 `MusicPanel` 导致切至对话页时 Agent 控播失效；③ `kugou.js` / `netease.js` / `qq.js` 已内置排行榜、推荐歌单、云歌单写操作及 `krc.js`/`qrc.js`/`yrc.js` 逐字时间轴解析；④ 当前环境为 `Node v26.13.1`，9 项 unit + 47 项 smoke 全通；⑤ 官方 `dsh-superagent-prototype` 使用 TypeScript + `tsdown` + `node:sqlite` + `vitest` + `--dsw-alias-*` 令牌；⑥ 酷狗 1/2/3 心无公开可用云端接口（已 13 端点实测 404）。 |
| **设计假设（待实施阶段进一步验证）** | ① 宿主 DSH 的 `webServer` 对长连接 SSE 无短时强制超时断开策略（若有，需缩短心跳或适配重连）；② Electron 桌面端在「未缓存流式首播 + 缓存完成后 Seek 切 Blob」场景下无音画/解码器兼容性异常；③ 宿主浅色模式下 `--dsw-alias-bg-layer-1` 与 `color-mix()` 透明度组合具备良好视觉层次；④ DSH 插件管理器 `plugins.row.config` 槽位在当前用户所用的 DSH 版本中已开放（基于 `dsh-superagent-prototype` 推断）。 |
| **待验证问题** | ① 见第 12.2 节 6 项需用户拍板的产品与基线问题；② 酷狗/QQ/网易云现有 `getTopLists` / `getRecommendedPlaylists` 接口在当前时间点的线上可用性需在 Phase 3 前通过只读探针复测。 |
| **未来可选功能（明确不进首期）** | ① 10 段参数均衡器（EQ）与响度均衡（ReplayGain）；② 双甲板真 Crossfade 混音；③ 按需 AI 歌词翻译（接入宿主 `llm` 服务）；④ 独立系统级悬浮桌面歌词窗（依赖 Electron 原生 IPC）；⑤ 外部第三方音源插件化协议与 Navidrome/Subsonic 自托管曲库适配器。 |
