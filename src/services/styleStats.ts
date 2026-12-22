import { ChatMessage } from '../types'

export interface StyleStats {
  totalMessages: number
  textMessages: number
  emojiCount: number
  imageCount: number
  avgPerDay: number
  totalDays: number
  lengthDistribution: {
    veryShort: number
    short: number
    medium: number
    long: number
    avg: number
  }
  bursts: {
    avgBubblesPerBurst: number
    burstRatio: number
    maxBubbles: number
    bubbleLengths: number[]
    sampleBursts: string[][]
  }
  punctuation: Record<string, number>
  topNgrams: Array<{ phrase: string; count: number }>
  topOpenings: Array<{ phrase: string; count: number }>
  topEndings: Array<{ phrase: string; count: number }>
  emojiFaceUsage: Array<{ char: string; count: number }>
}

const STOP_NGRAMS = new Set([
  '的', '了', '是', '我', '你', '他', '她', '们', '在', '和',
  '就', '有', '也', '都', '很', '不', '一个', '什么', '没有',
  '可以', '这个', '那个', '我们', '你们', '他们', '一下', '现在',
  '应该', '但是', '不是', '因为', '所以', '如果', '这样', '那样'
])

function isPureChinese(s: string): boolean {
  return /^[一-龥]+$/.test(s)
}

function countNgrams(texts: string[], n: number, top: number, position?: 'start' | 'end' | 'any'): Array<{ phrase: string; count: number }> {
  const counter = new Map<string, number>()
  for (const text of texts) {
    const clean = text.replace(/[，。！？、：；,.!?:;~～\s]+/g, ' ')
    const segments = clean.split(/\s+/).filter(s => s.length >= n)
    for (const seg of segments) {
      if (position === 'start') {
        const slice = seg.slice(0, n)
        if (slice.length === n && isPureChinese(slice)) {
          counter.set(slice, (counter.get(slice) || 0) + 1)
        }
      } else if (position === 'end') {
        const slice = seg.slice(-n)
        if (slice.length === n && isPureChinese(slice)) {
          counter.set(slice, (counter.get(slice) || 0) + 1)
        }
      } else {
        for (let i = 0; i <= seg.length - n; i++) {
          const slice = seg.slice(i, i + n)
          if (isPureChinese(slice)) {
            counter.set(slice, (counter.get(slice) || 0) + 1)
          }
        }
      }
    }
  }
  return Array.from(counter.entries())
    .filter(([phrase, count]) => count >= 3 && !STOP_NGRAMS.has(phrase))
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([phrase, count]) => ({ phrase, count }))
}

function detectBursts(history: ChatMessage[], targetSender: string): {
  avgBubblesPerBurst: number
  burstRatio: number
  maxBubbles: number
  bubbleLengths: number[]
  sampleBursts: string[][]
} {
  const groups: ChatMessage[][] = []
  let current: ChatMessage[] = []
  const flush = () => {
    if (current.length > 0) groups.push(current)
    current = []
  }

  for (const msg of history) {
    if (msg.senderName !== targetSender || msg.isEmoji || msg.isImage || !msg.content.trim()) {
      flush()
      continue
    }
    const prev = current[current.length - 1]
    const dt = prev
      ? new Date(msg.timestamp).getTime() - new Date(prev.timestamp).getTime()
      : 0
    if (prev && (!Number.isFinite(dt) || dt < 0 || dt > 60000)) flush()
    current.push(msg)
  }
  flush()

  if (groups.length === 0) {
    return { avgBubblesPerBurst: 0, burstRatio: 0, maxBubbles: 0, bubbleLengths: [], sampleBursts: [] }
  }

  const burstGroups = groups.filter(g => g.length >= 2)
  const burstRatio = burstGroups.length / groups.length
  const maxBubbles = Math.max(...groups.map(g => g.length))
  const avgBubblesPerBurst = burstGroups.length > 0
    ? burstGroups.reduce((s, g) => s + g.length, 0) / burstGroups.length
    : 1

  const samples = burstGroups
    .filter(g => g.length >= 2 && g.length <= 5)
    .slice(0, 200)
    .sort(() => Math.random() - 0.5)
    .slice(0, 5)
    .map(g => g.map(m => m.content))

  return {
    avgBubblesPerBurst: Math.round(avgBubblesPerBurst * 10) / 10,
    burstRatio: Math.round(burstRatio * 100) / 100,
    maxBubbles,
    bubbleLengths: groups.map(group => group.length),
    sampleBursts: samples
  }
}

function countPunctuation(texts: string[]): Record<string, number> {
  const totalChars = texts.reduce((s, t) => s + t.length, 0)
  if (totalChars === 0) return {}
  const punctuationMap: Record<string, RegExp> = {
    '句号': /[。\.]/g,
    '逗号': /[，,]/g,
    '问号': /[？?]/g,
    '感叹号': /[！!]/g,
    '省略号': /\.{3,}|…+/g,
    '波浪号': /[~～]/g,
    '冒号': /[：:]/g,
    '哈': /哈/g,
    '啊': /啊/g,
    '嗯': /嗯/g,
    '哦': /哦/g
  }
  const result: Record<string, number> = {}
  for (const [name, re] of Object.entries(punctuationMap)) {
    let total = 0
    for (const text of texts) {
      const matches = text.match(re)
      if (matches) total += matches.length
    }
    result[name] = Math.round((total / totalChars) * 1000 * 10) / 10
  }
  return result
}

function countEmojiFaces(texts: string[]): Array<{ char: string; count: number }> {
  const counter = new Map<string, number>()
  const re = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu
  for (const text of texts) {
    const matches = text.match(re)
    if (matches) {
      for (const m of matches) {
        counter.set(m, (counter.get(m) || 0) + 1)
      }
    }
  }
  return Array.from(counter.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([char, count]) => ({ char, count }))
}

export function computeStyleStats(history: ChatMessage[], personName: string, userName?: string): StyleStats {
  let actualSender = personName
  let personMessages = history.filter(m => m.senderName === personName)
  // 如果 personName 是自定义名称，可能不匹配原始微信昵称，自动检测
  if (personMessages.length === 0 && personName) {
    const counts = new Map<string, number>()
    for (const m of history) {
      if (m.isEmoji || m.isImage || !m.content || m.senderName === userName) continue
      counts.set(m.senderName, (counts.get(m.senderName) || 0) + 1)
    }
    let best = ''
    let bestCount = 0
    for (const [name, count] of counts) {
      if (count > bestCount) { best = name; bestCount = count }
    }
    if (best) {
      actualSender = best
      personMessages = history.filter(m => m.senderName === best)
    }
  }
  const textMessages = personMessages.filter(m => !m.isEmoji && !m.isImage && m.content.length > 0)
  const emojiCount = personMessages.filter(m => m.isEmoji).length
  const imageCount = personMessages.filter(m => m.isImage).length
  const texts = textMessages.map(m => m.content)

  const lengths = texts.map(t => t.length)
  const totalChars = lengths.reduce((s, l) => s + l, 0)
  const avg = textMessages.length > 0 ? Math.round(totalChars / textMessages.length) : 0
  const veryShort = lengths.filter(l => l <= 5).length
  const short = lengths.filter(l => l > 5 && l <= 15).length
  const medium = lengths.filter(l => l > 15 && l <= 30).length
  const long = lengths.filter(l => l > 30).length

  const timestamps = personMessages.map(m => new Date(m.timestamp).getTime()).filter(t => !isNaN(t))
  let totalDays = 1
  if (timestamps.length >= 2) {
    const span = Math.max(...timestamps) - Math.min(...timestamps)
    totalDays = Math.max(1, Math.round(span / (1000 * 60 * 60 * 24)))
  }
  const avgPerDay = Math.round((personMessages.length / totalDays) * 10) / 10

  return {
    totalMessages: personMessages.length,
    textMessages: textMessages.length,
    emojiCount,
    imageCount,
    avgPerDay,
    totalDays,
    lengthDistribution: {
      veryShort: textMessages.length > 0 ? Math.round((veryShort / textMessages.length) * 100) : 0,
      short: textMessages.length > 0 ? Math.round((short / textMessages.length) * 100) : 0,
      medium: textMessages.length > 0 ? Math.round((medium / textMessages.length) * 100) : 0,
      long: textMessages.length > 0 ? Math.round((long / textMessages.length) * 100) : 0,
      avg
    },
    bursts: detectBursts(history, actualSender),
    punctuation: countPunctuation(texts),
    topNgrams: [
      ...countNgrams(texts, 2, 15),
      ...countNgrams(texts, 3, 10),
      ...countNgrams(texts, 4, 5)
    ].sort((a, b) => b.count - a.count).slice(0, 25),
    topOpenings: [
      ...countNgrams(texts, 2, 10, 'start'),
      ...countNgrams(texts, 3, 5, 'start')
    ].sort((a, b) => b.count - a.count).slice(0, 10),
    topEndings: [
      ...countNgrams(texts, 1, 8, 'end'),
      ...countNgrams(texts, 2, 8, 'end')
    ].sort((a, b) => b.count - a.count).slice(0, 10),
    emojiFaceUsage: countEmojiFaces(texts)
  }
}

export interface TurnStylePlan {
  hasStyleData: boolean
  bubbleCount: number
  avgLength: number
  burstRatio: number
  periodPerThousand: number
  commaPerThousand: number
}

export function createTurnStylePlan(
  history: ChatMessage[],
  personName: string,
  userName: string | undefined,
  latestUserText: string,
  random: () => number = Math.random,
  trailingSingleBubbleTurns = 0
): TurnStylePlan {
  const stats = computeStyleStats(history, personName, userName)
  const lengths = stats.bursts.bubbleLengths
  const multiBubbleGroups = lengths.filter(length => length >= 2)
  let bubbleCount = 1
  const shouldBurst = multiBubbleGroups.length > 0 && (
    trailingSingleBubbleTurns >= 2 || random() < stats.bursts.burstRatio
  )

  if (lengths.length > 0 && shouldBurst) {
    const extendedBurstGroups = multiBubbleGroups.filter(length => length >= 3)
    // 大量两句组会把真正的长连发淹没；保留原始分布，同时给三句以上的真实样本一半抽样机会。
    const candidates = extendedBurstGroups.length > 0 && random() < 0.5
      ? extendedBurstGroups
      : multiBubbleGroups
    const selected = candidates[Math.floor(random() * candidates.length)]
    bubbleCount = Math.min(selected, 6)
  }

  if (/^\s*(在吗|在么|在|你好|您好|哈喽|hello|hi|嗯|哦|好|好的)[!！?？~～\s]*$/i.test(latestUserText)) {
    bubbleCount = 1
  }

  return {
    hasStyleData: stats.textMessages > 0,
    bubbleCount,
    avgLength: stats.lengthDistribution.avg,
    burstRatio: stats.bursts.burstRatio,
    periodPerThousand: stats.punctuation['句号'] || 0,
    commaPerThousand: stats.punctuation['逗号'] || 0
  }
}

export function formatStatsForLlm(stats: StyleStats): string {
  const ld = stats.lengthDistribution
  const lines: string[] = []
  lines.push(`总消息数: ${stats.totalMessages} (文本 ${stats.textMessages}、表情 ${stats.emojiCount}、图片 ${stats.imageCount})`)
  lines.push(`时间跨度: ${stats.totalDays} 天，平均每天 ${stats.avgPerDay} 条`)
  lines.push(`长度分布: ≤5字 ${ld.veryShort}% / 6-15字 ${ld.short}% / 16-30字 ${ld.medium}% / >30字 ${ld.long}%；平均 ${ld.avg} 字`)
  lines.push(`气泡连发: ${Math.round(stats.bursts.burstRatio * 100)}% 的消息组是连发，连发时平均 ${stats.bursts.avgBubblesPerBurst} 个气泡（最多一次连发 ${stats.bursts.maxBubbles} 个）`)
  if (stats.bursts.sampleBursts.length > 0) {
    lines.push(`连发样本:`)
    for (const burst of stats.bursts.sampleBursts) {
      lines.push(`  - [${burst.map(b => `"${b}"`).join(' → ')}]`)
    }
  }
  lines.push(`标点频率(每千字次数): ${Object.entries(stats.punctuation).map(([k, v]) => `${k}:${v}`).join('  ')}`)
  if (stats.topNgrams.length > 0) {
    lines.push(`高频词(2-4字片段): ${stats.topNgrams.map(n => `${n.phrase}(${n.count})`).join('、')}`)
  }
  if (stats.topOpenings.length > 0) {
    lines.push(`常见开头: ${stats.topOpenings.map(n => `${n.phrase}(${n.count})`).join('、')}`)
  }
  if (stats.topEndings.length > 0) {
    lines.push(`常见结尾: ${stats.topEndings.map(n => `${n.phrase}(${n.count})`).join('、')}`)
  }
  if (stats.emojiFaceUsage.length > 0) {
    lines.push(`emoji偏好: ${stats.emojiFaceUsage.map(e => `${e.char}(${e.count})`).join(' ')}`)
  }
  return lines.join('\n')
}
