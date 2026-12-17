import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AliyunConfig, ChatMessage, DigitalPerson } from '../types'
import { AliyunService } from './aliyun'
import { RagService } from './rag'

const files = new Map<string, string>()
const config: AliyunConfig = {
  apiKey: 'test-key',
  endpoint: 'https://example.invalid',
  embeddingModel: 'test-embedding'
}

function message(id: string, senderName: string, content: string, seconds: number): ChatMessage {
  return {
    id,
    senderName,
    content,
    timestamp: new Date(seconds * 1000).toISOString(),
    isImage: false,
    isEmoji: false
  }
}

function person(chatHistory: ChatMessage[]): DigitalPerson {
  return {
    id: 'person',
    name: '测试数字人',
    chatHistory,
    styleDescription: '',
    createdAt: new Date(0).toISOString(),
    sourceFile: 'synthetic-test'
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('RagService incremental indexing', () => {
  it('preserves vectors of unchanged chunks when appending a message', async () => {
    let vectorSeed = 0
    const embed = vi.spyOn(AliyunService, 'embed').mockImplementation(async (_config, texts) =>
      texts.map(() => [++vectorSeed, 1])
    )
    const original = person([
      message('m1', '甲', '第一条测试消息', 0),
      message('m2', '乙', '第二条测试消息', 120)
    ])
    const built = await RagService.buildIndex(original, config)
    original.ragEmbeddingModel = built.embeddingModel
    const before = JSON.parse(files.get('/data/vectors/person.json')!)

    original.chatHistory.push(message('m3', '甲', '第三条测试消息', 240))
    const result = await RagService.buildIndexIncremental(original, config)
    const after = JSON.parse(files.get('/data/vectors/person.json')!)

    expect(result).toMatchObject({ chunkCount: 3, newCount: 1 })
    expect(embed.mock.calls.flatMap(call => call[1])).toHaveLength(3)
    expect(after).toHaveLength(3)
    expect(after[0].vector).toEqual(before[0].vector)
    expect(after[1].vector).toEqual(before[1].vector)
    expect(after[2].text).toContain('第三条测试消息')
  })

  it('rebuilds a same-id burst and chunks using its new message as context', async () => {
    let vectorSeed = 0
    vi.spyOn(AliyunService, 'embed').mockImplementation(async (_config, texts) =>
      texts.map(() => [++vectorSeed, 1])
    )
    const original = person([
      message('m1', '甲', '连续对话的第一句', 0),
      message('m3', '乙', '另一人的回复', 120)
    ])
    const built = await RagService.buildIndex(original, config)
    original.ragEmbeddingModel = built.embeddingModel

    original.chatHistory.splice(1, 0, message('m2', '甲', '一分钟内追加的话', 30))
    const result = await RagService.buildIndexIncremental(original, config)
    const records = JSON.parse(files.get('/data/vectors/person.json')!)

    expect(result).toMatchObject({ chunkCount: 2, newCount: 2 })
    expect(records[0].id).toBe('chunk-m1')
    expect(records[0].text).toContain('一分钟内追加的话')
    expect(records[0].vector).toEqual([3, 1])
    expect(records[1].text).toContain('[上下文] 甲: 一分钟内追加的话')
    expect(records[1].vector).toEqual([4, 1])
  })

  it('keeps the previous index file unchanged when embedding fails', async () => {
    vi.spyOn(AliyunService, 'embed').mockImplementation(async (_config, texts) =>
      texts.map(() => [1, 1])
    )
    const original = person([message('m1', '甲', '已有的测试消息', 0)])
    const built = await RagService.buildIndex(original, config)
    original.ragEmbeddingModel = built.embeddingModel
    const path = '/data/vectors/person.json'
    const before = files.get(path)

    original.chatHistory.push(message('m2', '乙', '需要生成的新消息', 120))
    vi.spyOn(AliyunService, 'embed').mockRejectedValue(new Error('模拟嵌入失败'))

    await expect(RagService.buildIndexIncremental(original, config))
      .rejects.toThrow('索引未更新')
    expect(files.get(path)).toBe(before)
  })

  it('skips retrieval instead of querying an incompatible old index', async () => {
    const embed = vi.spyOn(AliyunService, 'embed')

    await expect(RagService.retrieve('person', '合成查询', config, 8, 'text-embedding-v4'))
      .resolves.toEqual([])
    expect(embed).not.toHaveBeenCalled()
  })

  it('refuses to mix an old index with a different embedding model', async () => {
    vi.spyOn(AliyunService, 'embed').mockImplementation(async (_config, texts) =>
      texts.map(() => [1, 1])
    )
    const original = person([message('m1', '甲', '已有的测试消息', 0)])
    const built = await RagService.buildIndex(original, config)
    original.ragEmbeddingModel = built.embeddingModel
    const path = '/data/vectors/person.json'
    const before = files.get(path)
    const upgradedConfig = { ...config, embeddingModel: 'qwen3.7-text-embedding' }

    await expect(RagService.buildIndexIncremental(original, upgradedConfig))
      .rejects.toThrow('必须完整重建索引')
    expect(files.get(path)).toBe(before)

    const rebuilt = await RagService.buildIndex(original, upgradedConfig)
    expect(rebuilt.embeddingModel).toBe('qwen3.7-text-embedding')
    expect(JSON.parse(files.get(path)!)).toHaveLength(1)
  })
})
