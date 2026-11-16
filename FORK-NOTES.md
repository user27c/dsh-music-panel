# dsh-music-panel 0.11.1 补丁集

酷狗「已登录 + 有会员但 VIP 歌播不了」「我喜欢只看到老歌」「列表不能排序」三个问题的修复，落在已安装包上（npm 每次更新会覆盖，用 `apply.sh` 重打）。

## 根因（实测证据）

| 现象 | 根因 | 位置（原始 0.11.1） |
| --- | --- | --- |
| VIP 歌点了只弹「VIP / 付费曲目无法播放（需要会员）」 | 前端把 `qualityHint === 'VIP'` 的行整条过滤出播放队列，完全不看登录态与账号权限 | `client.js:5330`、`client.js:6072` |
| 同上（真实拦截并不存在） | 实测该账号 `v5/url` 能取到 30.2MB / 941kbps 完整无损 FLAC（《晴天》），服务端链路本来就是通的 | `lib/providers/kugou.js` v5 主路 |
| 设了「标准」音质依旧拉 30MB 无损，前端整包下载后才出声（像卡死） | v5 取链循环写死 `['flac','high','320','128']`，`prefer` 只喂给了 v6 兜底 | `lib/providers/kugou.js:613` |
| 「我喜欢」只有最早收藏的老歌 | 云歌单接口按收藏时间**升序**返回、单页上限 300，插件只请求 `page=1`（`sort/order/desc` 参数云端全部忽略），1654 首里只拿到最老的 300 | `lib/providers/kugou.js:1027` |
| 各种排序都没有 | 前端没有排序状态与控件，`sortOnlineList` 一类逻辑根本不存在 | `client.js` |

## 改了什么

- `lib/providers/kugou.js`
  - `getDownloadURL()`：v5 档位循环改走 `qualities`（调用方 `prefer` 优先）→ 「标准」真的只拉 128k。
  - `getMyPlaylistSongs()`：按 `total` 翻完所有页（上限 3000，尾页不足 300 即停，去重），透出 `addedAt`（`collecttime`→ms）与 `orderIndex`。
  - `getCollectedPlaylistSongs()` / `getPlaylistSongs()`：同样补翻页（收藏的别人歌单、公开歌单不再截断 300）。
  - `getMyUserInfo()`：返回 `svipLevel/svipScore`（扫码应答本身不含会员字段，这是唯一来源）。
  - 封面回填只取首页 300 首，不再为封面拉全量。
- `lib/providers/index.js`：`shape()` 透出 `addedAt/fileId/orderIndex`；登录成功后查一次资料补昵称与会员档位；新增 `kugouProfile()` 供旧会话回填。
- `lib/provider-store.js`、`lib/routes.js`：持久化 `nickname`/`vip_level`；`GET /music/online/providers` 第一次访问时给旧登录会话补一次资料（进程内只试一次）。
- `client.js`：拆掉两处 VIP 门控（改为「照常试播，真没权限时由播放器 onError 提示并跳过」）；在线列表加排序下拉（默认 / 最近收藏在前 / 最早收藏在前 / 按歌名 / 按歌手 / 按专辑 / 按时长），打开云歌单时若带 `addedAt` 自动切「最近收藏在前」；新增 `online.sort.*` 中英文键与 `.mu-online-sort` 样式。

## 第二轮：体验优化（2026-11-11）

| 改动 | 解决什么 | 位置 |
| --- | --- | --- |
| 在线列表改用已有的 `VirtualList` 虚拟滚动 | 「我喜欢」1654 首原先一次性建 1600+ 行 DOM（每行 10 个节点），滚动/切排序发涩；现在只渲染可视区 + 6 行 overscan | `client.js` renderOnlineView |
| `VirtualList` 支持 `resetKey` | 切视图/换排序后停在旧位置 | `client.js` VirtualList |
| 在线视图补「播放全部 / 随机」芯片 + 循环模式芯片 | 原先只有本地视图有，在线列表只能一首首点 | `client.js` renderOnlineView |
| 面板内快捷键：空格播放/暂停、←/→ ±5s（Shift ±30s）、N/P 切歌、F 收藏当前、`/` 聚焦搜索 | 原界面只有 Esc，桌面上没法盲操作 | `client.js` 快捷键 effect |
| 快捷键只在鼠标位于面板内时生效 | 避免抢占聊天输入框的空格/方向键 | 同上（`onMouseEnter/Leave`） |
| 下一首预取：`POST /music/online/prime` + 播放时预热队列下一首 | 原先前端要「整包 fetch 成 blob 才出声」，首播等待=整曲下载；预热后下一首是本地读盘 | `lib/routes.js`、`client.js` |
| 封面 `loading=lazy` + `decoding=async` | 滚动时不再抢带宽 | `client.js` Cover |

实测：预取首次拉 4.3MB / 3.2s 入缓存，二次调用直接 `cached:true`；缓存文件 11 → 12。

## 第三轮：酷狗为主 + 喜爱度分级（2026-11-11）

| 改动 | 说明 |
| --- | --- |
| 在线来源可配置：`config.onlineSources` | 默认写成本机配置 `["kugou"]`；标签顺序变成「酷狗 → 本地」，网易云/QQ 不再出现。设置页 → 在线 里用芯片切换（酷狗常驻） |
| 音质设置真的生效 | `lib/config.js` 的 `normalizeConfig` 原来把 `onlineQuality` **写死 standard**（注释还写着"no user-facing quality choice"），设置页选无损等于没选；现在按选择器的 standard/high/lossless 走 |
| 喜爱度（1/2/3 心）本地分级 | 行内 ♥♥♡ 点击循环切换；在线控制条加「全部 / 1心 / 2心 / 3心」筛选；排序加「按喜爱度」。存 `<DSH_HOME>/music/like-levels.json`（`provider:id → 1..3`） |
| 首次打开落在酷狗在线页 | 一次性迁移：没存过来源时直接进在线视图 |

### 关于「和 App 的 1/2/3 心同步」

酷狗 2022 年的「我喜欢」升级确实有 1 心喜欢 / 2 心比较喜欢 / 3 心非常喜欢（[凤凰网报道](https://i.ifeng.com/c/8FPlG88hol0)、[搜狐](https://www.sohu.com/a/570414778_100064540)），但**这套等级没有可用的公开/可猜接口**，实测结论：

- `POST /v4/get_list_all_file`（我喜欢，已知能读到 1654 首）返回的每首歌 34 个字段里没有任何 level/degree 字段，`tagmap` 只有 `genre0`；
- 加 `show_like_degree` / `like_degree` / `degree` / `extend_fields=like_degree` 参数，返回完全不变；
- `/v1/like_degree`、`/v1/set_like_degree`、`/v1/song_like`、`wwwapi.kugou.com/v2/get_like_list` 等 13 个候选端点全部 HTTP 404。

所以现在这版是**本地分阶**（App 里看不到，面板里可用）。要真同步只有一条路：在手机上抓一次「设置喜欢程度」的请求报文（mitmproxy/HttpCanary），把 host+path+参数给我，我按报文接上读写，前端不用改（只替换数据来源）。

## 第四轮：进入页面加载不出来（2026-11-11）

用户反馈：「每次进入音乐页，酷狗页面加载不出来，得先点本地再点酷狗才刷新出来。」根因两条，都在 `client.js`：

| 缺陷 | 机制 | 修法 |
| --- | --- | --- |
| `onlineProvider` 初始值写死 `'netease'` | 面板挂载时 `source` 可能是保存的 `kugou`，但请求歌单用的是 `onlineProvider='netease'` → 拉到的是没登录的网易云（空） | 初始值改 `''`，加 effect 让 `source → onlineProvider` 始终对齐 |
| 歌单条加载 effect 依赖不全 | `useEffect([view, onlineProvider])` 里 `if (onlinePlaylistLoading) return`——首次请求还在飞就返回，之后 loading 变 false 也不会重跑，永久空白 | 依赖补 `onlinePlaylistLoading` / 已加载来源标记 `onlinePlaylistsFor`，加载完会重试 |

同类顺手项：

- **歌单条本地缓存**：按 provider 存 localStorage（24h），面板重开先画出来再后台刷新，不再空白一拍。
- **在线页的「刷新」按钮**原来只重扫本地曲库（在线页点了没反应），现在在线页刷新歌单条 + 当前搜索结果。
- **「我喜欢」快捷按钮**：头部爱心图标一键打开，不用在歌单条里找。
- **打开歌单后有「← 最近播放」返回**（原来只能点歌单条第一项）。
- **`/` 聚焦在线搜索框**（原来只打开本地搜索），**Esc** 清空并失焦。
- 切换来源时重置喜爱度筛选。

## 第五轮：筛选后回不去（2026-11-11）

用户反馈：「选了按喜欢分阶筛选后，不能返回。」

根因：在线控制条（循环 / 播放全部 / 随机 / 喜爱度芯片）整块挂在 `list.length > 1` 条件下。选了「3 心」而恰好没有 3 心歌曲 → `list` 变空 → **整块控制条连同「全部」芯片一起消失** → 只能切页签才能退出筛选。

修法：

- 控制条改为常驻（在线视图始终渲染），`播放全部 / 随机` 在空列表时置灰；
- 空态按原因分流：`当前筛选（N 心）下没有歌曲` + 一键「清除筛选」；
- 回归用例固化：筛选到空 → 芯片仍在 → 点「全部」→ 行恢复。

## 第六轮：对照 GitHub 同类项目的功能补齐（2026-11-11）

参考对象（都实测/读过源码或 README）：

| 项目 | 类型 | 拿过来的结论 |
| --- | --- | --- |
| [MoeKoeMusic](https://github.com/MoeKoeMusic/MoeKoeMusic) | **酷狗第三方客户端**（Vue+Electron，API 取自 KuGouMusicApi） | 它的核心卖点是「每日推荐」+ 扫码/手机登录 + 歌词 + 桌面歌词 + MV + 主题色。**每日推荐**我们原来没有 |
| [KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi) | 酷狗接口集合（本插件 kugou.js 的参考之一） | 60+ 模块里有 `everyday_recommend`、`personal_fm`、`user_history`、`rank_audio`、`audio_related`、`song_climax`、`comment_music` —— 正好对应「每日推荐 / 私人FM / 听歌历史 / 排行榜 / 相似歌曲」 |
| [lx-music-desktop](https://github.com/lyswhut/lx-music-desktop) | 洛雪音乐（多音源） | 自定义音源插件化、开放 API、Scheme URL、数据同步服务；我们已有面板内快捷键与缓存，暂不需要 |
| [YesPlayMusic](https://github.com/qier222/YesPlayMusic) | 网易云第三方 | 每日推荐 + 播放页 + 歌词居中滚动，架构与我们的面板接近 |

这轮补上了两个（都已实测取数）：

| 新功能 | 接口 | 实测 |
| --- | --- | --- |
| **每日推荐** | `POST /everyday_song_recommend` + `x-router: everydayrec.service.kugou.com`，**`platform: 'ios'` 必须放 body**（放 query 会 200103，参考实现抄错就是这个坑） | 30 首，带 `hash_flac` 无损档 |
| **听歌历史**（App 的最近播放） | `POST /playhistory/v1/get_songs`（`source_classify: app`） | 100 首，带播放时间，按时间倒序即「最近听过」 |

UI 上它们和歌单共用同一套内容区：排序、喜爱度爱心、播放全部/随机、缓存标记全都直接可用。

私人FM（`/v2/personal_recommend`）试了但返回 502（签名/网关不对），排行榜（`/ocean/v6/rank/list` 57 个榜）接口已通但还没做 UI —— 都在下面的待办里。

## 第七轮：顶部栏歌词（2026-11-11）

需求：歌词放到**对话页顶部栏右侧**（不是右侧工具栏、不是悬浮层），两行（当前句 + 下一句），点击打开全屏播放页，样式跟随 DSH。

实现：

- 挂载点：`conversation.session.header.utilities`（`dsh-client-ui-conversation` 的 list 槽位，位置在会话标题右侧、右侧栏按钮左边）。没有用 `header.corner`——那是 single 槽，已被右侧栏按钮占用。
- 组件 `HeaderLyric`：订阅播放器，在线曲目走 `loadOnlineLyrics`，本地曲目走 `/music/lyrics`；只渲染两行，当前句 `--dsw-alias-label-primary`、下一句 `--dsw-alias-label-tertiary`，字号 11/10px，宽度上限 `min(260px, 32vw)`，超出省略，悬停才出 `--dsw-alias-interactive-bg-hover` 底。
- 没在放歌 / 没歌词时整块不渲染，不占位。
- 点击：`openMusicPlayerPage()` → `ctx.layout.selectPanel('music')` 切到音乐页 + 派发 `dsh-music:open-player`，面板内监听后打开全屏播放页。
- 开关：设置 → 歌词 → 「顶部栏歌词」（`prefs.headerLyrics`，默认开）。

## 第八轮：播放次数与按次数排序（2026-11-16）

需求：记录播放次数，并能按次数正反排序。

现状核查（先查了再动手）：

- 本地曲目**已有**计次：`lib/stats.js` 按 `<DSH_HOME>/music/stats.json` 记 `plays`，`lib/library.js` 扫描时合进 `track.plays`；本地列表的排序菜单里本来就有「播放次数」，点同一项切 ↑/↓。这块不用改。
- 在线曲目**完全没有**：`recordStatsPlay()` 不管本地在线一律 `POST /music/play`，而该路由用 `resolveTrack()` 校验真实文件，`online:kugou:<hash>` 必然 404，于是静默丢弃。

实现：

- `lib/play-counts.js`：`<DSH_HOME>/music/play-counts.json`，形如 `{"kugou":{"<hash>":{"plays":12,"lastAt":...}}}`；每平台上限 20000 条，超了按 `lastAt` 淘汰最旧。
- 路由：`GET /music/play-counts[?provider=]`（不带 provider 返回全部平台，前端一次拉完）、`POST /music/play-counts {provider,id,delta?|plays?}`（默认 +1，`plays` 走绝对值写入，供纠错/导入）。
- 前端：`recordStatsPlay()` 按 path 前缀分流——`online:` 开头走新接口，否则照旧走 stats；计次时机不变，仍是引擎里的 Last.fm 阈值（过半曲或 4 分钟，`session.counted` 保证一次播放只记一次）。
- 回填：引擎是模块级单例（面板卸载后还在放），所以加了 `player.subscribePlayCount(fn)`，服务端返回权威次数后广播，面板就地更新。
- 排序：`ONLINE_SORT_OPTIONS` 加 `playsDesc` / `playsAsc`，并列时按歌名兜底，避免每次排序抖动。
- 行内显示：`mu-row-sub` 里 `▶ N 次`，为 0 不显示；hover 提示计次规则。
- 另外发现 `node_modules` 里 `index.js`、`lib/config.js`、`lib/provider-store.js`、`lib/routes.js` 四个文件被上游 0.11.1 覆盖过（git 仓库里是改造后的版本），已同步回去，否则发现/喜爱度/预取三个接口会 404。

验证：`tools/smoke.mjs` 43 PASS（含降序 晴天|七里香|稻香、升序 稻香|七里香|晴天、行内徽标），`tools/verify.mjs` 26 PASS（含 1→2 累加、lastAt、绝对值写入、清理探针、全量读取）。

### 追加：并进「收听统计」页

统计页原来只有本地曲目（`/music/stats` 只返回 `stats.summarize()`）。在线曲目要进来，光有次数不够——「累计播放时长」需要秒数，而 `play-counts.json` 当时只存 `plays`。所以这一版把条目补成和 `stats.js` 同构：

- 条目加 `seconds`（真正在播的秒数）与 `days`（按天 `{plays,seconds}` 分桶），「近一周 / 近一月」过滤才准；加 `meta{title,artist,album,coverUrl}`，因为缓存里查不到元信息时统计页要显示歌名。
- 上报分两条路：阈值达标时 `POST /music/play-counts {delta:1, meta}`；播放中 `flushListening` 每 10 秒 `POST {seconds}`，只报秒数**不加次数**（路由按「带没带 seconds」决定默认 delta）。
- `GET /music/stats` 多返一个 `online` 字段（`playCounts.summarize(range)`），前端把两边合成一张表：在线行带「在线」徽标，双击直接播（`activate()` 对 `online:` 前缀走单曲入队）。
- 顺手：`flushSessionPosition()` 对在线 path 直接返回——原来每次暂停都往 `/music/position` 打一个必然 404 的请求。

验证：smoke 47 PASS（新增「统计页渲染行 / 含在线徽标 / 在线曲目名来自元信息」），verify 28 PASS（新增「只报秒数不加次数」「统计页合并在线曲目」）。

## 还没做（按性价比排）

1. **首播仍然等整包下载**：`load()` 为了让桌面端 seek 稳定刻意用 blob（`client.js` 注释有原委）。要立刻出声需要改成流式直连 + 后台补 blob，涉及播放器核心，得配合真实听感验证，不建议盲改。
2. **在线行右键只有「从最近播放移除」**：缺「加入队列 / 下一首播放」，需要给引擎加 `insertNext`。
3. **进度条无 hover 时间预览**、音量无滚轮调节。
4. **在线搜索无历史记录**（本地搜索有）。
5. **窄屏/移动端布局**未专项验证。

## 用了什么

```bash
bash apply.sh --check          # 看是否已应用
bash apply.sh                  # 打补丁（幂等，打在 $HOME/.dsh/profiles/web/node_modules/dsh-music-panel）
node verify.mjs                # 接口回归（只取响应头/JSON，不播放、不出声）
node smoke.mjs                 # 前端渲染/交互冒烟（自带迷你 React + DOM 桩，不联网不发声）
```

`apply.sh` 还会补一个 `lib/client.js -> ../client.js` 软链：注入器的重载预检原本写死 `lib/client.js`，纯 JS 发布形态的插件会被误判成「未构建」而阻断重载。注入器自身也已修（见 `dsh-super-injector-client-precheck.patch`，按 package.json 的 `exports["./client"]` 解析）。

## 验证基线（2026-11-11 本机实测）

```
0) 在线来源配置 = kugou（本地作次栏）/ 喜爱度读写 2 心落盘        PASS ×3
1) VIP 门控已移除 / 排序函数与 i18n 键存在                      PASS ×3
2) v5 按 prefer 档位循环 / 云歌单翻页 / addedAt 透出             PASS ×3
3) 我喜欢 = 1654 首全量，全部带 addedAt，最新 2026-11-09         PASS ×3
4) VIP 直链可用（standard → audio/mpeg, 4.1MB = 128k）          PASS ×2
5) 酷狗已登录（昵称 22_7）/ 会员档位 svip_level=5               PASS ×2
6) 注入器预检按声明解析 client 入口                             PASS ×1
结果: 21 PASS / 0 FAIL
```

`node smoke.mjs`（前端行为冒烟）：

```
PASS 模块经 __ModuleLoader__ 注册 / factory 导出 apply / apply 挂载 6 个 seat
PASS 面板整树渲染无异常（141 个宿主节点）
PASS 鼠标移入后快捷键监听已注册（0 → 1）
PASS 快捷键派发无异常（空格 / → / N）
PASS 切到酷狗在线视图：视图渲染、控制条存在、无渲染异常
PASS 搜索结果渲染出爱心控件 / 喜爱度过滤芯片 / 排序下拉 / 点爱心无异常
PASS 首屏自动加载酷狗歌单（1 次请求）/ 未误请求其它平台 / 歌单条缓存占位 + 后台刷新
PASS 挂载即在酷狗在线页 / 来源标签只有酷狗与本地 / 切本地再切回正常
PASS 我喜欢歌单渲染行（窗口化）/ 每行带喜爱度控件 / 快捷入口能打开
PASS 双击后当前行高亮 / 设置→在线只列酷狗登录行 / 登录态显示昵称
结果: 40 PASS / 0 FAIL
```

## 已知边界

- 会员档位只在登录/首次打开设置页时读取；`vip_token` 酷狗扫码应答不给，插件按 `v5/url` 走账号授权（实测够用），v6 `priv_url` 仍是兜底通道。
- 数字专辑/真无版权曲目依旧不可播：现在会先尝试、失败后 toast「在线播放失败，已自动跳过」，不再一律拦在点击瞬间。
- 前端改动需刷新页面加载新 bundle；未刷新前仍是旧 UI。
