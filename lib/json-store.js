/**
 * Shared atomic JSON persistence helpers for dsh-music-panel.
 *
 * Writes go through a sibling temp file + rename and are serialized per store
 * instance so concurrent requests never interleave or truncate a JSON file.
 *
 * @module dsh-music-panel/json-store
 */

import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

let tmpCounter = 0

/**
 * Atomically write text to `file` via a sibling temp file + rename.
 * Falls back to a direct write if rename is rejected (e.g. locked target on Windows).
 *
 * @param {string} file
 * @param {string} content
 * @param {{ mode?: number }} [options]
 */
export async function writeFileAtomic(file, content, options = {}) {
  await mkdir(dirname(file), { recursive: true })
  const writeOpts = { encoding: 'utf8', ...(options.mode !== undefined ? { mode: options.mode } : {}) }
  tmpCounter += 1
  const temp = `${file}.${process.pid}.${Date.now()}.${tmpCounter}.tmp`
  try {
    await writeFile(temp, content, writeOpts)
    await rename(temp, file)
  } catch {
    await unlink(temp).catch(() => {})
    await writeFile(file, content, writeOpts)
  }
}

/**
 * Serialize async tasks onto a single FIFO chain so read-modify-write cycles
 * never race each other.
 */
export function createSerialQueue() {
  let tail = Promise.resolve()
  return function enqueue(task) {
    const run = tail.then(task, task)
    tail = run.then(
      () => {},
      () => {},
    )
    return run
  }
}
