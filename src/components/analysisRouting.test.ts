import { describe, expect, it, vi } from 'vitest'
import { partitionAnalysisKeys } from './ImportPage'
import { runDynamicTaskPool } from '../services/concurrent'

describe('import analysis provider routing', () => {
  it('routes image and emoji tasks to DeepSeek and only RAG to Aliyun', () => {
    expect(partitionAnalysisKeys(['facts', 'style', 'user', 'image', 'emoji', 'rag'])).toEqual({
      deepseek: ['facts', 'style', 'user', 'image', 'emoji'],
      aliyun: ['rag']
    })
  })

  it('runs every analysis sequentially when only one key is available', async () => {
    const started: string[] = []
    await runDynamicTaskPool(['facts', 'style', 'image'], ['key1'], async (task, key) => {
      started.push(`${task}:${key}`)
    })

    expect(started).toEqual(['facts:key1', 'style:key1', 'image:key1'])
  })

  it('lets the first idle key take the next task instead of waiting for a preassigned key', async () => {
    const started: string[] = []
    const releases: Record<string, () => void> = {}
    const gates: Record<string, Promise<void> | undefined> = Object.fromEntries(['facts', 'style', 'user'].map(task => [
      task,
      new Promise<void>(resolve => { releases[task] = resolve })
    ]))

    const running = runDynamicTaskPool(
      ['facts', 'style', 'user', 'image'],
      ['key1', 'key2', 'key3'],
      async (task, key) => {
        started.push(`${task}:${key}`)
        if (gates[task]) await gates[task]
      }
    )

    await vi.waitFor(() => expect(started).toHaveLength(3))
    releases.style()
    await vi.waitFor(() => expect(started).toContain('image:key2'))
    expect(started).not.toContain('image:key1')

    releases.facts()
    releases.user()
    await running
  })
})
