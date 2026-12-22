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


describe('image description cache versions', () => {
  it('loads existing descriptions for the selected person', async () => {
    const readJson = vi.spyOn(window.electronAPI, 'readJson').mockResolvedValue(JSON.stringify([{
      imagePath: '/images/one.png',
      description: '一只橘猫',
      context: '',
      version: 2
    }]))

    await expect(ImageDescService.loadForPerson('person')).resolves.toHaveLength(1)
    expect(readJson).toHaveBeenCalledWith('/data/image-descriptions/person.json')
  })

  it('reprocesses legacy descriptions instead of treating them as current results', async () => {
    vi.spyOn(window.electronAPI, 'readJson').mockResolvedValue(JSON.stringify([{
      imagePath: '/images/one.png',
      description: '旧版错误描述：一只猫',
      context: ''
    }]))
    const describe = vi.spyOn(DeepSeekService, 'describeImage').mockResolvedValue('聊天软件界面截图')

    await expect(ImageDescService.buildDescriptions(
      'person', [imageMessage('one')], config
    )).resolves.toEqual([{
      imagePath: '/images/one.png',
      description: '聊天软件界面截图',
      context: '',
      version: 2
    }])
    expect(describe).toHaveBeenCalledTimes(1)
    expect(saveJson).toHaveBeenCalledTimes(1)
  })

  it('reuses descriptions produced by the current recognition rules', async () => {
    vi.spyOn(window.electronAPI, 'readJson').mockResolvedValue(JSON.stringify([{
      imagePath: '/images/one.png',
      description: '一只橘猫趴在窗边',
      context: '',
      version: 2
    }]))
    const describe = vi.spyOn(DeepSeekService, 'describeImage')

    await expect(ImageDescService.buildDescriptions(
      'person', [imageMessage('one')], config
    )).resolves.toHaveLength(1)
    expect(describe).not.toHaveBeenCalled()
    expect(saveJson).not.toHaveBeenCalled()
  })
})
