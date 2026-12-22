import { ChatMessage } from '../types'

export interface ChatHistoryMergeResult {
  messages: ChatMessage[]
  newCount: number
  existingCount: number
  updatedCount: number
  imageChangedCount: number
}

function enrichExistingMessage(existing: ChatMessage, incoming: ChatMessage): ChatMessage {
  const repairsInlineEmoji = existing.isEmoji && !existing.emojiPath && !incoming.isEmoji && !incoming.emojiPath
  return {
    ...existing,
    content: repairsInlineEmoji && existing.content === '[表情包]' && incoming.content.trim()
      ? incoming.content
      : existing.content,
    isImage: existing.isImage || incoming.isImage,
    isEmoji: repairsInlineEmoji ? false : existing.isEmoji || incoming.isEmoji,
    isVoice: existing.isVoice || incoming.isVoice,
    imagePath: existing.imagePath || incoming.imagePath,
    emojiPath: existing.emojiPath || incoming.emojiPath,
    voicePath: existing.voicePath || incoming.voicePath,
    voiceOriginalPath: existing.voiceOriginalPath || incoming.voiceOriginalPath,
    voiceDuration: existing.voiceDuration ?? incoming.voiceDuration,
    imageContext: existing.imageContext?.trim() ? existing.imageContext : incoming.imageContext,
    senderWxid: existing.senderWxid || incoming.senderWxid,
    messageType: existing.messageType || incoming.messageType,
    sessionId: existing.sessionId || incoming.sessionId
  }
}

export function mergeChatHistory(
  existingMessages: ChatMessage[],
  importedMessages: ChatMessage[]
): ChatHistoryMergeResult {
  const existingIds = new Set(existingMessages.map(message => message.id))
  const importedById = new Map(importedMessages.map(message => [message.id, message]))
  const newMessages = importedMessages.filter(message => !existingIds.has(message.id))
  let updatedCount = 0
  let imageChangedCount = newMessages.filter(message => message.isImage && message.imagePath).length

  const enriched = existingMessages.map(existing => {
    const incoming = importedById.get(existing.id)
    if (!incoming) return existing
    const merged = enrichExistingMessage(existing, incoming)
    if (JSON.stringify(merged) === JSON.stringify(existing)) return existing
    updatedCount += 1
    if (merged.isImage !== existing.isImage || merged.imagePath !== existing.imagePath ||
        merged.imageContext !== existing.imageContext) imageChangedCount += 1
    return merged
  })

  return {
    messages: [...enriched, ...newMessages].sort((a, b) =>
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    ),
    newCount: newMessages.length,
    existingCount: importedMessages.length - newMessages.length,
    updatedCount,
    imageChangedCount
  }
}
