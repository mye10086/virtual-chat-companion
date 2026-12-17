import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiConfig, ChatMessage } from '../types'
import { DeepSeekService } from './deepseek'
import { EmojiDescService } from './emojiDesc'
import { ImageDescService } from './imageDesc'

const config: ApiConfig = {
  id: 'deepseek',
  name: 'DeepSeek',
  apiUrl: 'https://api.deepseek.com',
  apiKey: 'test-key',
  model: 'deepseek-flash',
  isActive: true
}
const saveJson = vi.fn(async () => true)
const readFileAsBase64 = vi.fn<(filePath: string) => Promise<string | null>>(async () => 'aW1hZ2U=')

function imageMessage(id: string): ChatMessage {
  return {
    id,
    senderName: '测试用户',
    content: '[图片]',
    timestamp: new Date(0).toISOString(),
    isImage: true,
    imagePath: `/images/${id}.png`,
    isEmoji: false
  }
}

beforeEach(() => {
  saveJson.mockClear()
  readFileAsBase64.mockReset()
  readFileAsBase64.mockResolvedValue('aW1hZ2U=')
  vi.stubGlobal('window', {
    electronAPI: {
      getAppDataPath: async () => '/data',
      readJson: async () => null,
      saveJson,
      readFileAsBase64
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('media description failure handling', () => {
  it('does not save a partial image cache when any recognition fails', async () => {
    vi.spyOn(DeepSeekService, 'describeImage')
      .mockResolvedValueOnce('有效描述')
      .mockRejectedValueOnce(new Error('模拟识别失败'))

    await expect(ImageDescService.buildDescriptions(
      'person', [imageMessage('one'), imageMessage('two')], config
    )).rejects.toThrow('缓存未更新')
    expect(saveJson).not.toHaveBeenCalled()
  })

  it('does not save a partial emoji cache when any recognition fails', async () => {
    vi.spyOn(DeepSeekService, 'describeImage')
      .mockResolvedValueOnce('有效描述')
      .mockRejectedValueOnce(new Error('模拟识别失败'))

    await expect(EmojiDescService.buildDescriptions(
      'person', ['/emoji/one.png', '/emoji/two.png'], config
    )).rejects.toThrow('缓存未更新')
    expect(saveJson).not.toHaveBeenCalled()
  })

  it('treats an unreadable image as a failure instead of a successful empty result', async () => {
    readFileAsBase64.mockResolvedValue(null)
    const describe = vi.spyOn(DeepSeekService, 'describeImage')

    await expect(ImageDescService.buildDescriptions(
      'person', [imageMessage('missing')], config
    )).rejects.toThrow('无法读取图片')
    expect(describe).not.toHaveBeenCalled()
    expect(saveJson).not.toHaveBeenCalled()
  })

  it('does not save partial results when the operation is cancelled', async () => {
    const controller = new AbortController()
    vi.spyOn(DeepSeekService, 'describeImage').mockImplementation(async () => {
      controller.abort()
      return '有效描述'
    })

    await expect(ImageDescService.buildDescriptions(
      'person', [imageMessage('one')], config, undefined, controller.signal
    )).rejects.toThrow('已取消')
    expect(saveJson).not.toHaveBeenCalled()
  })

  it('saves the cache only after all descriptions succeed', async () => {
    vi.spyOn(DeepSeekService, 'describeImage').mockResolvedValue('有效描述')

    await expect(EmojiDescService.buildDescriptions(
      'person', ['/emoji/one.png'], config
    )).resolves.toEqual([{ emojiPath: '/emoji/one.png', description: '有效描述' }])
    expect(saveJson).toHaveBeenCalledTimes(1)
  })
})
