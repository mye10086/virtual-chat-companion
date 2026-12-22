import path from 'path'
import { describe, expect, it } from 'vitest'
import { computeStyleStats } from '../src/services/styleStats'
import { parseWeChatHtml } from './wechatHtmlImport'

function avatar(name: string) {
  return `<img src="avatars/person.jpg" alt="${name}" />`
}

function textMessage(content: string) {
  return `<div class="message-time">2025-10-21 13:23:21</div><div class="message-content"><div class="message-text">${content}</div></div>`
}

function exportHtml(items: Array<Record<string, unknown>>) {
  return `<script>window.WEFLOW_DATA = ${JSON.stringify(items)};</script>`
}

describe('parseWeChatHtml', () => {
  it('preserves inline WeChat emoji text without splitting a real burst', () => {
    const result = parseWeChatHtml(exportHtml([
      { i: 1, t: 1761024201, a: avatar('对方'), b: textMessage('你电脑黑色<img class="inline-emoji" src="data:image/png;base64,abc" alt="[嘿哈]" />') },
      { i: 2, t: 1761024203, a: avatar('对方'), b: textMessage('<img class="inline-emoji" src="data:image/png;base64,abc" alt="[破涕为笑]" />') },
      { i: 3, t: 1761024205, a: avatar('对方'), b: textMessage('怎么了') }
    ]), '/export')

    expect(result.messages.map(message => message.content)).toEqual([
      '你电脑黑色[嘿哈]', '[破涕为笑]', '怎么了'
    ])
    expect(result.messages.every(message => !message.isEmoji)).toBe(true)

    const stats = computeStyleStats(result.messages, '对方')
    expect(stats.textMessages).toBe(3)
    expect(stats.bursts.burstRatio).toBe(1)
    expect(stats.bursts.maxBubbles).toBe(3)
    expect(stats.bursts.sampleBursts).toEqual([['你电脑黑色[嘿哈]', '[破涕为笑]', '怎么了']])
  })

  it('does not let an inline emoji inside a quoted message mark the reply as an emoji', () => {
    const result = parseWeChatHtml(exportHtml([
      {
        i: 1,
        t: 1761024201,
        a: avatar('对方'),
        b: '<div class="message-content"><div class="quoted-message"><div class="quoted-text">我不喜欢花的<img class="inline-emoji" src="data:image/png;base64,abc" alt="[撇嘴]" /></div></div><div class="message-text">你电脑黑色</div></div>'
      }
    ]), '/export')

    expect(result.messages[0]).toMatchObject({ content: '你电脑黑色', isEmoji: false })
  })

  it('still treats a standalone custom sticker as an emoji with its media path', () => {
    const result = parseWeChatHtml(exportHtml([
      {
        i: 1,
        t: 1761024201,
        a: avatar('对方'),
        b: '<div class="message-content"><img class="message-media emoji" src="../emojis/custom.png" /></div>'
      }
    ]), '/export')

    expect(result.messages).toHaveLength(1)
    expect(result.messages[0]).toMatchObject({
      content: '[表情包]',
      isEmoji: true,
      emojiPath: path.resolve('/export', 'emojis/custom.png')
    })
  })
})
