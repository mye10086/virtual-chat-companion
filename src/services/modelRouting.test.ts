import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AliyunConfig, ApiConfig, ChatMessage, DigitalPerson } from '../types'
import { AiService } from './ai'
import { FactsService } from './facts'

const aliyunConfig: AliyunConfig = {
  apiKey: 'synthetic-aliyun-key',
  endpoint: 'https://dashscope.example.com/compatible-mode/v1',
  chatModel: 'qwen-plus-character',
  embeddingModel: 'text-embedding-v4',
  visionModel: 'qwen-vl-plus'
}

const deepSeekConfig: ApiConfig = {
  id: 'deepseek',
  name: 'DeepSeek',
  apiUrl: 'https://api.deepseek.com',
  apiKey: 'synthetic-deepseek-key',
  model: 'deepseek-flash',
  isActive: true
}

const person: DigitalPerson = {
  id: 'synthetic-person',
  name: '小林',
  chatHistory: [],
  styleDescription: '',
  createdAt: new Date(0).toISOString(),
  sourceFile: 'synthetic-test'
}

function completion(content: string) {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] })
  } as Response
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>, call = 0) {
  return JSON.parse(fetchMock.mock.calls[call][1].body)
}

beforeEach(() => {
  vi.stubGlobal('window', {
    electronAPI: {
      getAppDataPath: async () => '/data',
      readJson: async () => null
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('model request routing', () => {
  it('uses the Aliyun key and qwen-plus-character for realtime chat', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('收到|||马上来'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(person, [], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '收到', emoji: undefined, image: undefined }, { text: '马上来', emoji: undefined, image: undefined }]
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://dashscope.example.com/compatible-mode/v1/chat/completions')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer synthetic-aliyun-key')
    expect(requestBody(fetchMock).model).toBe('qwen-plus-character')
  })

  it('uses the same Aliyun role model for proactive chat', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('刚看到一家新店'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.proactiveChat(person, [], aliyunConfig)).resolves.toBe('刚看到一家新店')
    expect(requestBody(fetchMock).model).toBe('qwen-plus-character')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer synthetic-aliyun-key')
  })

  it('disables thinking for fast facts extraction', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('[- 2026.01] 喜欢露营'))
    vi.stubGlobal('fetch', fetchMock)
    const history: ChatMessage[] = [{
      id: 'm1', senderName: '小林', content: '我上周末去露营了', timestamp: '2026-01-01T08:00:00.000Z', isImage: false, isEmoji: false
    }]

    await FactsService.extract('小林', history, deepSeekConfig, undefined, undefined, 'fast')
    const body = requestBody(fetchMock)
    expect(body.model).toBe('deepseek-flash')
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('enables high-effort thinking only for deep facts extraction', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('[- 2026.01] 喜欢露营'))
    vi.stubGlobal('fetch', fetchMock)
    const history: ChatMessage[] = [{
      id: 'm1', senderName: '小林', content: '我上周末去露营了', timestamp: '2026-01-01T08:00:00.000Z', isImage: false, isEmoji: false
    }]

    await FactsService.extract('小林', history, deepSeekConfig, undefined, undefined, 'deep')
    const body = requestBody(fetchMock)
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(body.reasoning_effort).toBe('high')
  })

  it('does not send DeepSeek-only thinking fields to custom providers', async () => {
    const customConfig = { ...deepSeekConfig, apiUrl: 'https://llm.example.com/v1' }
    const fetchMock = vi.fn().mockResolvedValue(completion('[- 2026.01] 喜欢露营'))
    vi.stubGlobal('fetch', fetchMock)
    const history: ChatMessage[] = [{
      id: 'm1', senderName: '小林', content: '我上周末去露营了', timestamp: '2026-01-01T08:00:00.000Z', isImage: false, isEmoji: false
    }]

    await FactsService.extract('小林', history, customConfig, undefined, undefined, 'deep')
    const body = requestBody(fetchMock)
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBeUndefined()
  })
})
