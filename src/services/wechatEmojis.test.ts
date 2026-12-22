import { describe, expect, it } from 'vitest'
import { getWechatEmoji, splitWechatEmojiText, WECHAT_EMOJIS } from './wechatEmojis'

describe('WeChat native emojis', () => {
  it('includes the common native expressions with local assets', () => {
    for (const name of ['微笑', '捂脸', '破涕为笑', '裂开', '嘿哈', '旺柴']) {
      const emoji = getWechatEmoji(name)
      expect(emoji, name).toBeDefined()
      expect(emoji?.src).toBeTruthy()
    }
    expect(WECHAT_EMOJIS.length).toBeGreaterThan(130)
  })

  it('renders native expressions inline and preserves ordinary text', () => {
    const parts = splitWechatEmojiText('笑死[破涕为笑]明天再说[裂开]')
    expect(parts.map(part => part.type)).toEqual(['text', 'emoji', 'text', 'emoji'])
    expect(parts.map(part => part.text)).toEqual(['笑死', '[破涕为笑]', '明天再说', '[裂开]'])
  })

  it('does not consume image markers or unknown bracket text', () => {
    for (const text of ['[图片]', '[IMAGE:#1]', '[未知表情]', '普通文字']) {
      expect(splitWechatEmojiText(text)).toEqual([{ type: 'text', text }])
    }
  })

  it('accepts official English aliases without brackets', () => {
    expect(getWechatEmoji('[Facepalm]')?.name).toBe('捂脸')
    expect(getWechatEmoji('Lol')?.name).toBe('破涕为笑')
  })
})
