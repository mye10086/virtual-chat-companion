import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JsonVectorStore, VectorRecord } from './vectorStore'

const files = new Map<string, string>()

function record(id = 'chunk-1'): VectorRecord {
  return {
    id,
    text: '测试记忆',
    startTimestamp: '2026-01-01T00:00:00.000Z',
    endTimestamp: '2026-01-01T00:00:00.000Z',
    senderNames: ['测试用户'],
    messageIds: ['message-1'],
    vector: [3, 4]
  }
}

beforeEach(() => {
  files.clear()
  vi.stubGlobal('window', {
    electronAPI: {
      getAppDataPath: async () => '/data',
      readJson: async (path: string) => files.get(path) ?? null,
      saveJson: async (path: string, raw: string) => { files.set(path, raw) }
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('JsonVectorStore', () => {
  it('returns full vectors for indexing but omits them from the UI list', async () => {
    const store = new JsonVectorStore()
    await store.save('person', [record()])

    expect(store.list()[0]).not.toHaveProperty('vector')
    expect(store.listRecords()[0].vector).toEqual([3, 4])

    store.listRecords()[0].vector[0] = 99
    expect(store.listRecords()[0].vector).toEqual([3, 4])
  })

  it('rejects records with missing or non-finite vectors', async () => {
    const store = new JsonVectorStore()
    const missing = { ...record(), vector: undefined } as unknown as VectorRecord
    const nonFinite = { ...record(), vector: [Number.NaN] }

    await expect(store.save('person', [missing])).rejects.toThrow('拒绝保存')
    await expect(store.save('person', [nonFinite])).rejects.toThrow('拒绝保存')
    expect(files.size).toBe(0)
  })

  it('ignores corrupt legacy records without breaking vector search', async () => {
    files.set('/data/vectors/person.json', JSON.stringify([
      { ...record('broken'), vector: undefined },
      record('valid')
    ]))
    const store = new JsonVectorStore()
    await store.load('person')

    expect(store.size()).toBe(1)
    expect(store.listRecords()[0].id).toBe('valid')
    expect(store.search([3, 4], 1)[0].score).toBe(1)
  })
})
