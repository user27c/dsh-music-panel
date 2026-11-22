import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

let tmpCounter = 0

export async function writeFileAtomic(
  file: string,
  content: string,
  options: { mode?: number } = {},
): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const writeOpts: { encoding: 'utf8'; mode?: number } = {
    encoding: 'utf8',
    ...(options.mode !== undefined ? { mode: options.mode } : {}),
  }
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

export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}
