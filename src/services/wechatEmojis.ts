import manifest from '../assets/wechat-emojis/manifest.json'

export interface WechatEmoji {
  name: string
  file: string
  src: string
  aliases: string[]
}

const assetModules = import.meta.glob('../assets/wechat-emojis/*.{png,gif}', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

export const WECHAT_EMOJIS: WechatEmoji[] = manifest.map(item => ({
  ...item,
  src: assetModules[`../assets/wechat-emojis/${item.file}`] || ''
}))

const emojiByName = new Map<string, WechatEmoji>()
for (const emoji of WECHAT_EMOJIS) {
  emojiByName.set(emoji.name.toLowerCase(), emoji)
  for (const alias of emoji.aliases) emojiByName.set(alias.toLowerCase(), emoji)
}

export function getWechatEmoji(name: string): WechatEmoji | undefined {
  const normalized = name.trim().replace(/^\[|\]$/g, '').toLowerCase()
  return emojiByName.get(normalized)
}

export type WechatEmojiTextPart =
  | { type: 'text'; text: string }
  | { type: 'emoji'; text: string; emoji: WechatEmoji }

export function splitWechatEmojiText(text: string): WechatEmojiTextPart[] {
  const parts: WechatEmojiTextPart[] = []
  const pattern = /\[([^\[\]\r\n]{1,24})\]/g
  let cursor = 0

  for (const match of text.matchAll(pattern)) {
    const index = match.index
    const emoji = getWechatEmoji(match[1])
    if (!emoji) continue
    if (index > cursor) parts.push({ type: 'text', text: text.slice(cursor, index) })
    parts.push({ type: 'emoji', text: match[0], emoji })
    cursor = index + match[0].length
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) })
  return parts.length > 0 ? parts : [{ type: 'text', text }]
}
