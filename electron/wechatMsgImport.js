import path from 'path'
import { isPathInside } from './fileAccess'

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])
const VOICE_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac'])

function resolveMediaPath(value, options, extensions) {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const raw = value.trim()
  if (!path.isAbsolute(raw) && !options?.baseDir) return undefined
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(options.baseDir, raw)
  if (options?.mediaRoot && !isPathInside(options.mediaRoot, resolved)) return undefined
  return extensions.has(path.extname(resolved).toLowerCase()) ? resolved : undefined
}

function firstImagePath(extra, options) {
  const images = Array.isArray(extra?.images) ? extra.images : []
  for (const image of images) {
    const resolved = resolveMediaPath(image, options, IMAGE_EXTENSIONS)
    if (resolved) return resolved
  }
  return undefined
}

function isSystemMessage(item, senderName) {
  return item.kind === 'system' ||
    Number(item.type) === 10000 ||
    Number(item.raw_type) === 10000 ||
    (senderName === '系统' && !item.sender_wxid)
}

function addImageContexts(messages) {
  const isUsefulText = message => !message.isImage && !message.isEmoji && !message.isVoice &&
    message.content && !/^\[.+\]$/.test(message.content)
  const clip = value => value.length > 60 ? `${value.slice(0, 60)}...` : value

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message.isImage) continue
    const before = messages.slice(Math.max(0, index - 6), index).reverse()
      .find(candidate => candidate.sessionId === message.sessionId && isUsefulText(candidate))
    const after = messages.slice(index + 1, index + 7)
      .find(candidate => candidate.sessionId === message.sessionId && isUsefulText(candidate))
    const parts = []
    if (before) parts.push(`前文：${clip(before.content)}`)
    if (after) parts.push(`后文：${clip(after.content)}`)
    message.imageContext = parts.join('；')
  }
}

function stableFingerprint(value) {
  let left = 2166136261
  let right = 2166136261 ^ 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    left = Math.imul(left ^ code, 16777619)
    right = Math.imul(right ^ code, 2246822519)
  }
  return (left >>> 0).toString(16).padStart(8, '0') + (right >>> 0).toString(16).padStart(8, '0')
}

function normalizeTimestamp(item) {
  const seconds = Number(item.create_time)
  if (Number.isFinite(seconds) && seconds > 0) {
    const date = new Date(seconds * 1000)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }

  if (typeof item.time_str === 'string' && item.time_str.trim()) {
    const date = new Date(item.time_str.replace(' ', 'T'))
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }

  return new Date(0).toISOString()
}

function messageId(item, session, index) {
  const shard = item.shard === undefined || item.shard === null ? '' : String(item.shard)
  if (item.server_id !== undefined && item.server_id !== null && String(item.server_id) !== '') {
    return `wx4:${session}:${shard}:s${item.server_id}`
  }
  if (item.local_id !== undefined && item.local_id !== null && String(item.local_id) !== '') {
    return `wx4:${session}:${shard}:l${item.local_id}`
  }

  const fingerprint = stableFingerprint(JSON.stringify([
    session, item.create_time, item.sender_wxid, item.sender,
    item.text, item.packed_hex, item.raw_type, index
  ]))
  return `wx4:${session}:${shard}:h${fingerprint}`
}

function parseWechatMsgJson(input, options = {}) {
  const data = typeof input === 'string' ? JSON.parse(input) : input
  if (!data || typeof data !== 'object' || !Array.isArray(data.messages)) {
    throw new Error('不是有效的 WeChatMsg JSON：缺少 messages 数组')
  }

  const messages = []
  const participants = new Set()
  const selfMessageCounts = new Map()
  const defaultSession = String(data.session || data.wxid || 'unknown-session')

  data.messages.forEach((item, index) => {
    if (!item || typeof item !== 'object') return
    const senderName = typeof item.sender === 'string' ? item.sender.trim() : ''
    if (!senderName || isSystemMessage(item, senderName)) return

    const messageType = typeof item.type_name === 'string' ? item.type_name : '未知'
    const isImage = messageType === '图片' || item.kind === 'image' || Number(item.type) === 3
    const isEmoji = messageType === '动画表情' || messageType === '表情包' || item.kind === 'emoji'
    const isVoice = messageType === '语音' || item.kind === 'voice' || Number(item.type) === 34
    let content = typeof item.text === 'string'
      ? item.text.trim()
      : typeof item.content === 'string' ? item.content.trim() : ''
    if (!content && isImage) content = '[图片]'
    if (!content && isVoice) content = '[语音]'
    if (!content) return

    const session = String(item.session || defaultSession)
    const isSender = item.is_sender === true
    const extra = item.extra && typeof item.extra === 'object' ? item.extra : {}
    const voiceLength = Number(extra.voice_length)
    participants.add(senderName)
    if (isSender) selfMessageCounts.set(senderName, (selfMessageCounts.get(senderName) || 0) + 1)

    messages.push({
      id: messageId(item, session, index),
      senderName,
      content,
      timestamp: normalizeTimestamp(item),
      isImage,
      imagePath: isImage ? firstImagePath(extra, options) : undefined,
      isEmoji,
      isVoice,
      voicePath: isVoice ? resolveMediaPath(extra.voice_mp3, options, VOICE_EXTENSIONS) : undefined,
      voiceOriginalPath: isVoice ? resolveMediaPath(extra.voice_file, options, new Set(['.silk'])) : undefined,
      voiceDuration: isVoice && Number.isFinite(voiceLength) && voiceLength > 0 ? Math.round(voiceLength / 1000) : undefined,
      isSender,
      senderWxid: typeof item.sender_wxid === 'string' ? item.sender_wxid : undefined,
      messageType,
      sessionId: session
    })
  })
  addImageContexts(messages)

  const selfNames = [...selfMessageCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)

  return {
    messages,
    participants: [...participants],
    participantAvatars: {},
    selfNames
  }
}

function combineWechatMsgImports(imports) {
  const messagesById = new Map()
  const participants = new Set()
  const selfMessageCounts = new Map()

  for (const parsed of imports) {
    for (const message of parsed.messages) {
      if (!messagesById.has(message.id)) messagesById.set(message.id, message)
    }
    for (const name of parsed.participants) participants.add(name)
    for (const message of parsed.messages) {
      if (message.isSender) {
        selfMessageCounts.set(message.senderName, (selfMessageCounts.get(message.senderName) || 0) + 1)
      }
    }
  }

  const messages = [...messagesById.values()].sort((a, b) =>
    new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  )
  const selfNames = [...selfMessageCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)

  return {
    messages,
    participants: [...participants],
    participantAvatars: {},
    selfNames
  }
}

export { parseWechatMsgJson, combineWechatMsgImports }
