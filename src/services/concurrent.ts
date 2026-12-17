export async function runDynamicTaskPool<T, K>(
  items: T[],
  keys: K[],
  worker: (item: T, key: K) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (keys.length === 0) return
  let cursor = 0

  const run = async (key: K) => {
    while (!signal?.aborted) {
      const index = cursor++
      if (index >= items.length) return
      await worker(items[index], key)
    }
  }

  await Promise.all(keys.map(run))
}

export async function concurrentExecute<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number, signal?: AbortSignal) => Promise<R>,
  onProgress?: (completed: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ results: R[]; errors: Error[] }> {
  if (signal?.aborted) throw new Error('已取消')

  const results: R[] = new Array(items.length)
  const errors: Error[] = []
  let cursor = 0
  let completed = 0
  let aborted = false

  const abortHandler = () => { aborted = true }
  signal?.addEventListener('abort', abortHandler, { once: true })

  async function run() {
    while (cursor < items.length && !aborted) {
      const idx = cursor++
      try {
        results[idx] = await worker(items[idx], idx, signal)
      } catch (err) {
        errors.push(err instanceof Error ? err : new Error(String(err)))
      }
      completed++
      onProgress?.(completed, items.length)
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => run())
  await Promise.all(workers)

  signal?.removeEventListener('abort', abortHandler)

  return { results, errors }
}

export async function saveCheckpoint(key: string, data: unknown): Promise<void> {
  const base = await window.electronAPI.getAppDataPath()
  const path = `${base}/checkpoints/${key}.json`
  await window.electronAPI.saveJson(path, JSON.stringify(data))
}

export async function loadCheckpoint<T>(key: string): Promise<T | null> {
  const base = await window.electronAPI.getAppDataPath()
  const path = `${base}/checkpoints/${key}.json`
  const raw = await window.electronAPI.readJson(path)
  if (!raw) return null
  try { return JSON.parse(raw) as T } catch { return null }
}

export async function deleteCheckpoint(key: string): Promise<void> {
  const base = await window.electronAPI.getAppDataPath()
  const path = `${base}/checkpoints/${key}.json`
  await window.electronAPI.deleteFile(path)
}
