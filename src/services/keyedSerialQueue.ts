export type AsyncTask = () => Promise<void>

/**
 * Serializes tasks per key while allowing different keys to run independently.
 * A failed task is reported to its caller but does not block the next task.
 */
export class KeyedSerialQueue {
  private tails = new Map<string, Promise<void>>()
  private pendingCounts = new Map<string, number>()

  constructor(
    private readonly onBusyChange?: (key: string, busy: boolean) => void
  ) {}

  enqueue(key: string, task: AsyncTask): Promise<void> {
    const previous = this.tails.get(key) || Promise.resolve()
    const pending = this.pendingCounts.get(key) || 0

    this.pendingCounts.set(key, pending + 1)
    if (pending === 0) this.onBusyChange?.(key, true)

    const run = previous.catch(() => undefined).then(task)
    const tail = run.catch(() => undefined)
    this.tails.set(key, tail)

    return run.finally(() => {
      const remaining = (this.pendingCounts.get(key) || 1) - 1
      if (remaining > 0) {
        this.pendingCounts.set(key, remaining)
        return
      }

      this.pendingCounts.delete(key)
      if (this.tails.get(key) === tail) this.tails.delete(key)
      this.onBusyChange?.(key, false)
    })
  }

  isBusy(key: string): boolean {
    return (this.pendingCounts.get(key) || 0) > 0
  }
}
