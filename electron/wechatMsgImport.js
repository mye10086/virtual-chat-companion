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

function parseWechatMsgJson(input) {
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
    const content = typeof item.text === 'string'
      ? item.text.trim()
      : typeof item.content === 'string' ? item.content.trim() : ''
    if (!senderName || !content) return

    const session = String(item.session || defaultSession)
    const messageType = typeof item.type_name === 'string' ? item.type_name : '未知'
    const isSender = item.is_sender === true
    participants.add(senderName)
    if (isSender) selfMessageCounts.set(senderName, (selfMessageCounts.get(senderName) || 0) + 1)

    messages.push({
      id: messageId(item, session, index),
      senderName,
      content,
      timestamp: normalizeTimestamp(item),
      isImage: messageType === '图片',
      isEmoji: messageType === '动画表情' || messageType === '表情包',
      isSender,
      senderWxid: typeof item.sender_wxid === 'string' ? item.sender_wxid : undefined,
      messageType,
      sessionId: session
    })
  })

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
