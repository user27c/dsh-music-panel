/**
 * Lightweight i18n dictionary (zh-CN / en-US) bound to DSH locale service when available.
 */

export type Locale = 'zh' | 'en'

const ZH: Record<string, string> = {
  'nav.label': '音乐',
  'nav.discover': '发现',
  'nav.favorites': '我喜欢',
  'nav.recent': '最近播放',
  'nav.local': '本地音乐',
  'nav.stats': '听歌统计',
  'nav.settings': '设置',
  'nav.playlists': '我的歌单',
  'nav.cloudPlaylists': '云端歌单',
  'nav.newPlaylist': '新建歌单',
  'search.placeholder': '搜索歌曲、歌手、专辑（本地支持拼音）…',
  'search.title': '搜索',
  'search.all': '全部',
  'search.local': '本地',
  'search.empty': '未找到匹配的歌曲',
  'search.history': '最近搜索',
  'search.clearHistory': '清空记录',
  'discover.title': '发现音乐',
  'discover.subtitle': '每日推荐、精选榜单与云端歌单',
  'discover.daily': '每日推荐',
  'discover.toplists': '精选榜单',
  'discover.recPlaylists': '推荐歌单',
  'discover.recentQuick': '继续收听',
  'discover.noOnline': '请先在设置中启用在线音源或登录账号',
  'favorites.title': '我喜欢',
  'favorites.subtitle': '本地与在线统一 1–3 心分级收藏',
  'favorites.allHearts': '全部红心',
  'favorites.empty': '当前筛选条件下还没有红心歌曲',
  'favorites.resetFilter': '重置筛选',
  'recent.title': '最近播放',
  'recent.localUnified': '播放记录',
  'recent.cloudHistory': '平台历史',
  'recent.clear': '清空记录',
  'recent.empty': '还没有播放记录',
  'local.title': '本地音乐',
  'local.rescan': '重新扫描',
  'local.scanning': '扫描中…',
  'local.songs': '歌曲',
  'local.albums': '专辑',
  'local.artists': '歌手',
  'local.folders': '文件夹',
  'local.missingMeta': '缺少元数据',
  'local.duplicates': '查重与回收站',
  'local.emptyTitle': '还没有本地音乐',
  'local.emptyDesc': '前往设置添加本地音乐文件夹，然后重新扫描即可。',
  'local.goSettings': '前往设置',
  'stats.title': '听歌统计',
  'stats.subtitle': '统一统计本地与在线播放次数及有效收听时长',
  'stats.week': '近 7 天',
  'stats.month': '近 30 天',
  'stats.year': '近一年',
  'stats.all': '全部',
  'stats.totalPlays': '累计播放',
  'stats.totalTime': '累计听歌时长',
  'stats.uniqueTracks': '收听曲目数',
  'stats.dailyTrend': '每日活跃趋势',
  'stats.topTracks': '最常听的歌',
  'stats.topArtists': '最常听的歌手',
  'settings.title': '设置',
  'settings.subtitle': '外观、歌词、播放引擎、在线账号、缓存与本地库',
  'settings.appearance': '外观与布局',
  'settings.lyrics': '歌词与显示',
  'settings.playback': '播放与音频',
  'settings.online': '在线音源与账号',
  'settings.cache': '在线缓存管理',
  'settings.local': '本地音乐目录与回收站',
  'settings.ai': 'AI 与专注辅助',
  'player.playAll': '播放全部',
  'player.shuffle': '随机播放',
  'player.queue': '播放队列',
  'player.clearQueue': '清空队列',
  'player.saveAsPlaylist': '存为歌单',
  'player.playNext': '下一首播放',
  'player.enqueue': '加入队列末尾',
  'player.addToPlaylist': '添加到歌单',
  'player.editTags': '编辑标签与封面',
  'player.reveal': '在文件夹中显示',
  'player.copyTitle': '复制歌名与歌手',
  'player.askAi': '让 AI 聊聊这首歌',
  'player.removeTrash': '移至回收站',
  'player.nowPlaying': '正在播放',
  'player.noTrack': '暂无播放',
  'player.ducking': '专注低音',
  'player.sleepTimer': '专注 / 定时停止',
  'player.mode.split': '双栏',
  'player.mode.lyrics': '歌词',
  'player.mode.ambient': '沉浸',
  'player.followerNotice': '当前由其他标签页主导播放',
  'player.takeover': '在此接管播放',
  'source.local': '本地',
  'source.kugou': '酷狗',
  'source.netease': '网易云',
  'source.qq': 'QQ音乐',
  'common.save': '保存',
  'common.cancel': '取消',
  'common.close': '关闭',
  'common.delete': '删除',
  'common.confirm': '确认',
  'common.refresh': '刷新',
  'common.login': '扫码登录',
  'common.logout': '退出登录',
  'common.loggedIn': '已登录',
  'common.notLoggedIn': '未登录',
  'common.loading': '加载中…',
}

const EN: Record<string, string> = {
  'nav.label': 'Music',
  'nav.discover': 'Discover',
  'nav.favorites': 'Favorites',
  'nav.recent': 'Recent',
  'nav.local': 'Local Library',
  'nav.stats': 'Listening Stats',
  'nav.settings': 'Settings',
  'nav.playlists': 'My Playlists',
  'nav.cloudPlaylists': 'Cloud Playlists',
  'nav.newPlaylist': 'New Playlist',
  'search.placeholder': 'Search tracks, artists, albums (pinyin supported)…',
  'search.title': 'Search',
  'search.all': 'All',
  'search.local': 'Local',
  'search.empty': 'No matching tracks found',
  'search.history': 'Recent Searches',
  'search.clearHistory': 'Clear',
  'discover.title': 'Discover',
  'discover.subtitle': 'Daily recommendations, charts and curated playlists',
  'discover.daily': 'Daily Picks',
  'discover.toplists': 'Top Charts',
  'discover.recPlaylists': 'Recommended Playlists',
  'discover.recentQuick': 'Jump Back In',
  'discover.noOnline': 'Enable an online provider or sign in from Settings',
  'favorites.title': 'Favorites',
  'favorites.subtitle': 'Unified 1–3 heart favorites across local and online sources',
  'favorites.allHearts': 'All Hearts',
  'favorites.empty': 'No favorited tracks match this filter',
  'favorites.resetFilter': 'Reset Filters',
  'recent.title': 'Recently Played',
  'recent.localUnified': 'History',
  'recent.cloudHistory': 'Cloud History',
  'recent.clear': 'Clear History',
  'recent.empty': 'No playback history yet',
  'local.title': 'Local Library',
  'local.rescan': 'Rescan',
  'local.scanning': 'Scanning…',
  'local.songs': 'Songs',
  'local.albums': 'Albums',
  'local.artists': 'Artists',
  'local.folders': 'Folders',
  'local.missingMeta': 'Missing Metadata',
  'local.duplicates': 'Duplicates & Trash',
  'local.emptyTitle': 'No Local Music Yet',
  'local.emptyDesc': 'Add your music folders in Settings, then click Rescan.',
  'local.goSettings': 'Open Settings',
  'stats.title': 'Listening Stats',
  'stats.subtitle': 'Unified play counts and listening duration across local & online',
  'stats.week': '7 Days',
  'stats.month': '30 Days',
  'stats.year': '1 Year',
  'stats.all': 'All Time',
  'stats.totalPlays': 'Total Plays',
  'stats.totalTime': 'Listening Time',
  'stats.uniqueTracks': 'Unique Tracks',
  'stats.dailyTrend': 'Daily Activity',
  'stats.topTracks': 'Top Tracks',
  'stats.topArtists': 'Top Artists',
  'settings.title': 'Settings',
  'settings.subtitle': 'Appearance, lyrics, playback, online accounts, cache & local folders',
  'settings.appearance': 'Appearance & Density',
  'settings.lyrics': 'Lyrics & Display',
  'settings.playback': 'Playback & Audio',
  'settings.online': 'Online Sources & Accounts',
  'settings.cache': 'Online Cache',
  'settings.local': 'Local Folders & Trash',
  'settings.ai': 'AI & Focus',
  'player.playAll': 'Play All',
  'player.shuffle': 'Shuffle',
  'player.queue': 'Queue',
  'player.clearQueue': 'Clear Queue',
  'player.saveAsPlaylist': 'Save as Playlist',
  'player.playNext': 'Play Next',
  'player.enqueue': 'Add to Queue',
  'player.addToPlaylist': 'Add to Playlist',
  'player.editTags': 'Edit Tags & Cover',
  'player.reveal': 'Reveal in Folder',
  'player.copyTitle': 'Copy Title & Artist',
  'player.askAi': 'Ask AI about this track',
  'player.removeTrash': 'Move to Trash',
  'player.nowPlaying': 'Now Playing',
  'player.noTrack': 'Nothing Playing',
  'player.ducking': 'Focus Duck',
  'player.sleepTimer': 'Sleep / Focus Timer',
  'player.mode.split': 'Split',
  'player.mode.lyrics': 'Lyrics',
  'player.mode.ambient': 'Ambient',
  'player.followerNotice': 'Another tab is leading audio playback',
  'player.takeover': 'Take Over Here',
  'source.local': 'Local',
  'source.kugou': 'KuGou',
  'source.netease': 'NetEase',
  'source.qq': 'QQ Music',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.delete': 'Delete',
  'common.confirm': 'Confirm',
  'common.refresh': 'Refresh',
  'common.login': 'QR Sign In',
  'common.logout': 'Sign Out',
  'common.loggedIn': 'Signed In',
  'common.notLoggedIn': 'Signed Out',
  'common.loading': 'Loading…',
}

export const DICTS = { zh: ZH, en: EN }

let currentLocale: Locale = (() => {
  try {
    const lang = (typeof document !== 'undefined' && document.documentElement.getAttribute('lang')) || ''
    if (lang.toLowerCase().startsWith('en')) return 'en'
    if (lang.toLowerCase().startsWith('zh')) return 'zh'
    if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('en')) return 'en'
  } catch {
    // ignore
  }
  return 'zh'
})()

let hostTranslator: ((key: string) => string) | null = null

export function setHostLocale(locale: Locale, translator?: ((key: string) => string) | null): void {
  currentLocale = locale
  if (translator !== undefined) hostTranslator = translator
}

export function getLocale(): Locale {
  return currentLocale
}

export function t(key: string): string {
  if (hostTranslator) {
    try {
      const val = hostTranslator(key)
      if (val && val !== key) return val
    } catch {
      // fallback
    }
  }
  const dict = currentLocale === 'en' ? EN : ZH
  return dict[key] ?? ZH[key] ?? key
}

export function sourceLabel(source: string): string {
  return t(`source.${source}`)
}
