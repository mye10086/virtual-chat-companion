import { ChatMessage } from '../types'

export interface MemoryChunk {
  id: string
  text: string
  startTimestamp: string
  endTimestamp: string
  senderNames: string[]
  messageIds: string[]
}

const BURST_GAP_MS = 60_000
const CONTEXT_BEFORE = 2

export function buildChunks(history: ChatMessage[]): MemoryChunk[] {
  const chunks: MemoryChunk[] = []
  const textIndices: number[] = []
  for (let i = 0; i < history.length; i++) {
    const m = history[i]
    if (!m.isEmoji && !m.isImage && m.content && m.content.length > 0) {
      textIndices.push(i)
    }
  }

  let cursor = 0
  while (cursor < textIndices.length) {
    const startIdx = textIndices[cursor]
    const startMsg = history[startIdx]
    let endCursor = cursor
    while (
      endCursor + 1 < textIndices.length &&
      history[textIndices[endCursor + 1]].senderName === startMsg.senderName &&
      new Date(history[textIndices[endCursor + 1]].timestamp).getTime() -
        new Date(history[textIndices[endCursor]].timestamp).getTime() <= BURST_GAP_MS
    ) {
      endCursor++
    }

    const burstIndices = textIndices.slice(cursor, endCursor + 1)
    const burst = burstIndices.map(i => history[i])

    const contextStart = Math.max(0, burstIndices[0] - CONTEXT_BEFORE)
    const contextMsgs: ChatMessage[] = []
    for (let i = contextStart; i < burstIndices[0]; i++) {
      const m = history[i]
      if (!m.isEmoji && !m.isImage && m.content && m.content.length > 0) {
        contextMsgs.push(m)
      }
    }

    const lines: string[] = []
    if (contextMsgs.length > 0) {
      for (const m of contextMsgs) {
        lines.push(`[上下文] ${m.senderName}: ${m.content}`)
      }
    }
    for (const m of burst) {
      lines.push(`${m.senderName}: ${m.content}`)
    }

    const text = lines.join('\n')
    if (text.length >= 4) {
      const senderSet = new Set([...contextMsgs.map(m => m.senderName), ...burst.map(m => m.senderName)])
      chunks.push({
        id: `chunk-${burst[0].id}`,
        text,
        startTimestamp: contextMsgs.length > 0 ? contextMsgs[0].timestamp : burst[0].timestamp,
        endTimestamp: burst[burst.length - 1].timestamp,
        senderNames: Array.from(senderSet),
        messageIds: [...contextMsgs.map(m => m.id), ...burst.map(m => m.id)]
      })
    }

    cursor = endCursor + 1
  }

  return chunks
}
