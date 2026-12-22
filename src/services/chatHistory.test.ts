import { describe, expect, it } from 'vitest'
import { ChatMessage } from '../types'
import { mergeChatHistory } from './chatHistory'

function message(id: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    senderName: '对方',
    content: '[图片]',
    timestamp: '2026-01-01T00:00:00.000Z',
    isImage: true,
    isEmoji: false,
    ...overrides
  }
}

describe('mergeChatHistory', () => {
  it('enriches an existing text-only import with media instead of rejecting duplicates', () => {
    const existing = message('same-id')
    const imported = message('same-id', {
      imagePath: '/export/fitness.jpg',
      imageContext: '前文：最近健身成果',
      isVoice: true,
      voicePath: '/export/voice.mp3',
      voiceOriginalPath: '/export/voice.silk',
      voiceDuration: 4
    })

    const result = mergeChatHistory([existing], [imported])
    expect(result.newCount).toBe(0)
    expect(result.existingCount).toBe(1)
    expect(result.updatedCount).toBe(1)
    expect(result.imageChangedCount).toBe(1)
    expect(result.messages[0]).toMatchObject({
      id: 'same-id',
      imagePath: '/export/fitness.jpg',
      imageContext: '前文：最近健身成果',
      voicePath: '/export/voice.mp3',
      voiceOriginalPath: '/export/voice.silk',
      voiceDuration: 4
    })
  })

  it('keeps existing valid media and does not count an unchanged duplicate as updated', () => {
    const existing = message('same-id', { imagePath: '/kept/original.jpg' })
    const result = mergeChatHistory(
      [existing],
      [message('same-id', { imagePath: '/new/duplicate.jpg' })]
    )

    expect(result.updatedCount).toBe(0)
    expect(result.messages).toEqual([existing])
  })

  it('adds genuinely new messages and sorts the merged history by time', () => {
    const result = mergeChatHistory(
      [message('old', { timestamp: '2026-01-01T00:00:00.000Z' })],
      [message('new', { timestamp: '2025-12-01T00:00:00.000Z' })]
    )

    expect(result.newCount).toBe(1)
    expect(result.messages.map(item => item.id)).toEqual(['new', 'old'])
  })

  it('repairs legacy inline emoji flags and placeholders when updating an existing person', () => {
    const result = mergeChatHistory(
      [
        message('inline', { content: '[表情包]', isImage: false, isEmoji: true }),
        message('quoted', { content: '你电脑黑色', isImage: false, isEmoji: true })
      ],
      [
        message('inline', { content: '[嘿哈]', isImage: false, isEmoji: false }),
        message('quoted', { content: '你电脑黑色', isImage: false, isEmoji: false })
      ]
    )

    expect(result.updatedCount).toBe(2)
    expect(result.messages).toEqual([
      expect.objectContaining({ id: 'inline', content: '[嘿哈]', isEmoji: false }),
      expect.objectContaining({ id: 'quoted', content: '你电脑黑色', isEmoji: false })
    ])
  })
})
