# dsh-music-panel（本地改造版）

酷狗优先的 DSH 音乐面板。上游是 [Aliboder/dsh-music-panel](https://github.com/Aliboder/dsh-music-panel)（npm `dsh-music-panel@0.11.1`，MIT），这个仓库在上游基础上做了两类改动：**修好「登录了会员却播不了 VIP」「我喜欢只看到老歌」这类功能性缺陷**，以及**把面板调成以酷狗为主、本地为辅**的日常可用形态。

第一提交是纯净上游，第二提交起是本仓库的改动，方便随时 `git diff` 对照。

## 改动一览

| 方向 | 改了什么 |
| --- | --- |
| VIP 播放 | 前端原来把带 VIP 标记的行整条过滤出播放队列（`client.js`），完全不看登录态；实测会员账号取链能拿到 30.2MB / 941kbps 完整 FLAC，所以拆掉门控，改成「照常试播，真没权限时由播放器提示并跳过」 |
| 音质 | v5 取链档位循环写死 `flac` 首选并忽略调用方 `prefer`；`normalizeConfig` 还把 `onlineQuality` 写死 `standard`（设置页选了也无效）。两处都已修 |
| 「我喜欢」 | 云歌单接口按收藏时间升序、单页上限 300，插件只取第一页 → 1654 首只看到最老 300 首。现在按 `total` 翻完所有页（去重、上限 3000），并透出 `addedAt`（收藏时间） |
| 排序 | 在线列表新增排序：默认 / 最近收藏在前 / 最早收藏在前 / 按歌名 / 歌手 / 专辑 / 时长 / 喜爱度；打开云歌单自动「最近收藏在前」 |
| 性能 | 在线列表接入虚拟滚动（1654 行只渲染可视区）；封面 `loading=lazy`；歌单条本地缓存（重开先出内容再后台刷新）；队列下一首宿主侧预取（`POST /music/online/prime`），切歌即响 |
| 播放器 | 面板内快捷键（空格 / ← → / N / P / F / `/`，仅鼠标在面板内生效）；MediaSession 沿用上游 |
| 发现内容 | 新增「每日推荐」（`/everyday_song_recommend`，`platform` 必须放 body）与「听歌历史」（`/playhistory/v1/get_songs`），与歌单共用排序/爱心/播放全部 |
| 来源精简 | 配置 `onlineSources`（默认 `["kugou"]`）：标签栏只留酷狗 + 本地，设置页可随时开关网易云/QQ |
| 喜爱度分级 | 酷狗 App 的 1/2/3 心没有可用接口（已实测：返回字段无 level、13 个候选端点全 404），因此做**本地分级**：行内 ♥ 点击循环、按心筛选、按心排序，存 `<DSH_HOME>/music/like-levels.json` |
| 顶部栏歌词 | 挂在 `conversation.session.header.utilities`（顶部栏右侧），两行（当前 + 下一句），点击切到音乐页并打开全屏播放页；样式全走 DSH 设计变量 |
| 播放次数 | 在线曲目按 Last.fm 规则计次（过半曲或 4 分钟，先到为准），时长按「真正在播的秒数」每 10 秒上报一次，存 `<DSH_HOME>/music/play-counts.json`（含按天分桶 + 曲目元信息）；行内显示 `▶ N 次`，列表可「播放最多在前 / 播放最少在前」排序。本地曲目沿用上游 `stats`（`track.plays`），本地列表的「按播放次数」本来就有 |
| 收听统计 | 「统计」页现在合并**本地 + 在线**：两个来源一起算累计时长 / 总次数 / 曲目数，排行里在线行带「在线」标记，双击直接播（本地行照旧整队列播） |
| 顺带修复 | 来源与请求平台不同步导致「进来空的、点一下页签才出来」；筛选为空时控制条消失导致退不回「全部」；在线页「刷新」按钮只重扫本地库 |

更细的根因与实测证据（含接口探测过程）见 [FORK-NOTES.md](FORK-NOTES.md)。

## 安装（DSH profile）

```bash
# 作为本地包挂进 profile（示例：web profile）
cd ~/.dsh/profiles/web
npm install /path/to/dsh-music-panel
# 然后把 "dsh-music-panel" 加进 package.json 的 dsh.profile.bundles
```

也可以用 `dsh-super-injector` 热注入，或在 `~/.dsh/profiles/web/node_modules` 下做成链接。

## 自测

```bash
node tools/smoke.mjs     # 前端：模块注册 / 面板整树渲染 / 快捷键 / 在线视图 / 播放次数排序 / 顶部栏歌词（不需要浏览器）
node tools/verify.mjs    # 接口：我喜欢全量、VIP 直链、每日推荐、听歌历史、来源配置、喜爱度读写、播放次数（需本机 DSH 在跑）
```

两个脚本都只读数据、不播放音频。

## 已知边界

- 顶部栏歌词只在有歌词的曲目播放时出现；无歌词整块不渲染。
- 喜爱度分级是本地数据，App 里看不到；要真同步需要手机端抓一次「设置喜欢程度」的请求（README 里有接口探测结论）。
- 私人FM 接口（`/v2/personal_recommend`）实测 502，未接入；排行榜接口已通（57 个榜）但尚未做 UI。
- 首次播放仍需整包下载（上游为避免桌面端 seek 重置刻意用 blob）；队列下一首已预取，连续听歌不会等。

## 许可

沿用上游 MIT（见 [LICENSE](LICENSE)）。这个仓库只是个人使用改造，与虎牙/酷狗官方无关，接口均为非官方公开接口，风险自担。
