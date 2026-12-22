import { describe, expect, it } from 'vitest'
import { getPersonArtifactPaths, normalizeSettings, waitForPendingWrites } from './storage'
import { AppSettings } from '../types'

describe('waitForPendingWrites', () => {
  it('does not finish until every queued write has completed', async () => {
    let finishWrite!: () => void
    const write = new Promise<void>(resolve => { finishWrite = resolve })
    let flushed = false
    const flushing = waitForPendingWrites([write]).then(() => { flushed = true })

    await Promise.resolve()
    expect(flushed).toBe(false)

    finishWrite()
    await flushing
    expect(flushed).toBe(true)
  })

  it('reports a failed write instead of allowing a silent close', async () => {
    const error = new Error('磁盘不可写')
    await expect(waitForPendingWrites([
      Promise.resolve(),
      Promise.reject(error)
    ])).rejects.toThrow('磁盘不可写')
  })
})

describe('normalizeSettings', () => {
  it('migrates retired official DeepSeek models without losing keys or custom providers', () => {
    const settings: AppSettings = {
      activeDigitalPersonId: null,
      apiConfigs: [
        {
          id: 'official', name: 'Official', apiUrl: 'https://api.deepseek.com',
          apiKey: 'synthetic-key', model: 'deepseek-chat', isActive: true
        },
        {
          id: 'custom', name: 'Custom', apiUrl: 'https://llm.example.com/v1',
          apiKey: 'custom-key', model: 'deepseek-chat', isActive: true
        }
      ],
      aliyunConfig: {
        apiKey: 'synthetic-aliyun-key', endpoint: 'https://dashscope.example.com/v1',
        embeddingModel: 'text-embedding-v4'
      }
    }

    const normalized = normalizeSettings(settings)
    expect(normalized.apiConfigs[0]).toMatchObject({
      apiKey: 'synthetic-key', model: 'deepseek-flash', isActive: true
    })
    expect(normalized.apiConfigs[1]).toMatchObject({
      apiKey: 'custom-key', model: 'deepseek-chat', isActive: true
    })
    expect(normalized.apiConfigs.filter(config => config.apiUrl.includes('deepseek.com'))).toHaveLength(3)
    expect(normalized.aliyunConfig).toMatchObject({
      apiKey: 'synthetic-aliyun-key',
      endpoint: 'https://dashscope.example.com/v1',
      chatModel: 'qwen-plus-latest',
      embeddingModel: 'qwen3.7-text-embedding'
    })
    expect(settings.apiConfigs[0].model).toBe('deepseek-chat')
  })

  it('defaults existing installs to Qwen and preserves an explicit DeepSeek choice', () => {
    const settings: AppSettings = { activeDigitalPersonId: null, apiConfigs: [] }
    expect(normalizeSettings(settings).chatProvider).toBe('aliyun')
    expect(normalizeSettings({ ...settings, chatProvider: 'deepseek' }).chatProvider).toBe('deepseek')
  })

  it('migrates the character chat model while preserving a custom model', () => {
    const settings: AppSettings = {
      activeDigitalPersonId: null,
      apiConfigs: [],
      aliyunConfig: {
        apiKey: 'synthetic-aliyun-key',
        endpoint: 'https://dashscope.example.com/v1',
        chatModel: 'qwen-plus-character',
        embeddingModel: 'qwen3.7-text-embedding'
      }
    }

    expect(normalizeSettings(settings).aliyunConfig?.chatModel).toBe('qwen-plus-latest')
    expect(normalizeSettings({
      ...settings,
      aliyunConfig: { ...settings.aliyunConfig!, chatModel: 'custom-role-model' }
    }).aliyunConfig?.chatModel).toBe('custom-role-model')
  })
})

describe('getPersonArtifactPaths', () => {
  it('includes every per-person generated JSON store for deletion cleanup', () => {
    expect(getPersonArtifactPaths('/data-root', 'person-1')).toEqual([
      '/data-root/data/conversations/person-1.json',
      '/data-root/data/emojis-person-1.json',
      '/data-root/vectors/person-1.json',
      '/data-root/image-descriptions/person-1.json',
      '/data-root/emoji-descriptions/person-1.json',
      '/data-root/checkpoints/import-person-1.json'
    ])
  })
})
