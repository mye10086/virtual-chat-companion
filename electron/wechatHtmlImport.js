import path from 'path'
import fs from 'fs'

export function parseWeChatHtml(htmlContent, baseDir, imageIndex = {}) {
  const messages = []
  const participants = new Set()
  const participantAvatars = {}

  const match = htmlContent.match(/window\.WEFLOW_DATA\s*=\s*(\[[\s\S]*?\]);/)
  if (!match) {
    return { messages, participants: [], participantAvatars: {} }
  }

  let rawData
  try {
    rawData = JSON.parse(match[1])
  } catch (e) {
    return { messages, participants: [], participantAvatars: {} }
  }

  for (const item of rawData) {
    let senderName = ''
    if (item.a) {
      const altMatch = item.a.match(/alt="([^"]*)"/)
      if (altMatch) senderName = altMatch[1]

      if (senderName && !participantAvatars[senderName]) {
        const srcMatch = item.a.match(/src="([^"]*)"/)
        if (srcMatch) {
          const avatarPath = path.resolve(baseDir, 'texts', srcMatch[1])
          if (fs.existsSync(avatarPath)) {
            participantAvatars[senderName] = avatarPath
          }
        }
      }
    }

    if (senderName) {
      participants.add(senderName)
    }

    const timestamp = item.t ? new Date(item.t * 1000).toISOString() : new Date().toISOString()

    let content = ''
    let isImage = false
    let imagePath = undefined
    let isEmoji = false
    let emojiPath = undefined

    if (item.b) {
      const textMatch = item.b.match(/<div class="message-text">([\s\S]*?)<\/div>/)
      if (textMatch) {
        content = textMatch[1]
          .replace(/<img\b[^>]*class="[^"]*\binline-emoji\b[^"]*"[^>]*>/g, tag => {
            const altMatch = tag.match(/\balt="([^"]*)"/)
            return altMatch ? altMatch[1] : ''
          })
          .replace(/<[^>]+>/g, '')
          .trim()
      }

      if (content === '[图片]') {
        isImage = true
        content = '[图片]'
        if (imageIndex[item.i]) {
          imagePath = imageIndex[item.i]
        }
      }

      if (content === '你撤回了一条消息') {
        continue
      }

      const customEmojiTag = item.b.match(/<img\b(?![^>]*class="[^"]*\binline-emoji\b)[^>]*class="[^"]*\bemoji\b[^"]*"[^>]*>/)
      const emojiSrcMatch = customEmojiTag?.[0].match(/\bsrc="([^"]*)"/)
      if (emojiSrcMatch) {
        isEmoji = true
        const src = emojiSrcMatch[1]
        if (src.startsWith('../emojis/')) {
          emojiPath = path.resolve(baseDir, src.replace('../', ''))
        } else if (src.startsWith('data:')) {
          emojiPath = undefined
        } else {
          emojiPath = path.resolve(baseDir, src)
        }
        if (!content || content === '[表情包]') {
          content = '[表情包]'
        }
      }

      if (!content) {
        const anyText = item.b.replace(/<[^>]+>/g, '').trim()
        if (anyText && anyText !== '[图片]') {
          content = anyText
        }
      }
    }

    if (!content && !isImage && !isEmoji) continue
    if (!senderName) continue

    let imageContext = ''
    if (isImage && messages.length > 0) {
      const prevMsg = messages[messages.length - 1]
      imageContext = prevMsg.content.length > 30 ? prevMsg.content.substring(0, 30) + '...' : prevMsg.content
    }

    messages.push({
      id: 'msg-' + item.i + '-' + item.t,
      senderName,
      content,
      timestamp,
      isImage,
      imagePath,
      isEmoji,
      emojiPath,
      imageContext
    })
  }

  return { messages, participants: Array.from(participants), participantAvatars }
}
