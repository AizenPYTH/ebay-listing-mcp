/** Lecture / écriture JSON atomique (fichier temporaire puis renommage) avec verrou par fichier. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'

const locks = new Map<string, Promise<unknown>>()

export function withFileLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(path) ?? Promise.resolve()
  const run = previous.then(fn, fn)
  locks.set(
    path,
    run.then(
      () => undefined,
      () => undefined
    )
  )
  return run
}

export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as T
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`Fichier local illisible (${path}) : ${err instanceof Error ? err.message : String(err)}`, {
      cause: err
    })
  }
}

export async function writeJsonAtomic(path: string, value: unknown, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf-8', mode })
  await rename(tmp, path)
}
