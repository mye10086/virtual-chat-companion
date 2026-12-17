import { describe, expect, it } from 'vitest'
import { KeyedSerialQueue } from './keyedSerialQueue'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

describe('KeyedSerialQueue', () => {
  it('runs tasks for the same key in order', async () => {
    const queue = new KeyedSerialQueue()
    const gate = deferred()
    const started = deferred()
    const events: string[] = []

    const first = queue.enqueue('person-a', async () => {
      events.push('first:start')
      started.resolve()
      await gate.promise
      events.push('first:end')
    })
    const second = queue.enqueue('person-a', async () => {
      events.push('second')
    })

    await started.promise
    expect(events).toEqual(['first:start'])

    gate.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['first:start', 'first:end', 'second'])
    expect(queue.isBusy('person-a')).toBe(false)
  })

  it('does not block one key behind another key', async () => {
    const queue = new KeyedSerialQueue()
    const gate = deferred()
    const events: string[] = []

    const first = queue.enqueue('person-a', async () => {
      await gate.promise
      events.push('person-a')
    })
    const second = queue.enqueue('person-b', async () => {
      events.push('person-b')
    })

    await second
    expect(events).toEqual(['person-b'])

    gate.resolve()
    await first
    expect(events).toEqual(['person-b', 'person-a'])
  })

  it('continues after a failed task and reports busy transitions', async () => {
    const transitions: boolean[] = []
    const queue = new KeyedSerialQueue((_key, busy) => transitions.push(busy))
    const events: string[] = []

    const failed = queue.enqueue('person-a', async () => {
      throw new Error('expected failure')
    })
    const next = queue.enqueue('person-a', async () => {
      events.push('next')
    })

    await expect(failed).rejects.toThrow('expected failure')
    await next
    expect(events).toEqual(['next'])
    expect(transitions).toEqual([true, false])
    expect(queue.isBusy('person-a')).toBe(false)
  })
})
