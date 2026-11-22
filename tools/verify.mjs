#!/usr/bin/env node
/**
 * Live DSH Host healthcheck for dsh-music-panel v2 (read-only HTTP checks, no audio output).
 * Usage: node tools/verify.mjs [http://127.0.0.1:3080]
 */

const BASE = (process.argv[2] || 'http://127.0.0.1:3080').replace(/\/$/, '')

let pass = 0
let fail = 0
const ok = (name, info = '') => {
  pass += 1
  console.log(`  PASS  ${name}${info ? ` — ${info}` : ''}`)
}
const bad = (name, info = '') => {
  fail += 1
  console.log(`  FAIL  ${name}${info ? ` — ${info}` : ''}`)
}

async function getJson(path) {
  const res = await fetch(BASE + path)
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 140)}`)
  return JSON.parse(text)
}

console.log(`Checking DSH Sonic Space v2 at ${BASE} ...`)

try {
  const cfg = await getJson('/music/config')
  ok('/music/config', `sources=${(cfg.config?.onlineSources || []).join(',')}, quality=${cfg.config?.onlineQuality}`)
} catch (err) {
  bad('/music/config', err.message)
}

try {
  const prov = await getJson('/music/online/providers')
  const summary = Object.entries(prov.providers || {})
    .map(([k, v]) => `${k}:${v.loggedIn ? 'in' : 'out'}`)
    .join(' ')
  ok('/music/online/providers', summary)
} catch (err) {
  bad('/music/online/providers', err.message)
}

try {
  const likes = await getJson('/music/likes')
  ok('/music/likes', `${(likes.tracks || []).length} tracks`)
} catch (err) {
  bad('/music/likes', err.message)
}

try {
  const stats = await getJson('/music/stats?range=month')
  ok('/music/stats', `plays=${stats.totals?.plays ?? 0}, tracks=${stats.totals?.trackCount ?? 0}`)
} catch (err) {
  bad('/music/stats', err.message)
}

try {
  const ssrf = await fetch(`${BASE}/music/online/cover?url=${encodeURIComponent('http://127.0.0.1/secret.jpg')}`)
  if (ssrf.status === 400) ok('SSRF cover guard', 'HTTP 400 blocked')
  else bad('SSRF cover guard', `unexpected status ${ssrf.status}`)
} catch (err) {
  bad('SSRF cover guard', err.message)
}

console.log(`\nSummary: ${pass} passed, ${fail} failed`)
process.exit(fail > 0 ? 1 : 0)
