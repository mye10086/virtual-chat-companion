import { ChatMessage, ApiConfig } from '../types'
import { callLlm } from './facts'
import { computeStyleStats, formatStatsForLlm } from './styleStats'

function pickSampleBursts(history: ChatMessage[], personName: string, count: number): ChatMessage[][] {
  const personMsgs = history.filter(m => m.senderName === personName)
  const groups: ChatMessage[][] = []
  let current: ChatMessage[] = []

  for (const msg of personMsgs) {
    const prev = current[current.length - 1]
    if (!prev) {
      current = [msg]
      continue
    }
    const dt = new Date(msg.timestamp).getTime() - new Date(prev.timestamp).getTime()
    if (dt <= 60000) {
      current.push(msg)
    } else {
      if (current.length > 0) groups.push(current)
      current = [msg]
    }
  }
  if (current.length > 0) groups.push(current)

  return groups
    .filter(g => g.every(m => !m.isEmoji && !m.isImage && m.content.length > 0))
    .sort(() => Math.random() - 0.5)
    .slice(0, count)
}

function pickContextualPairs(history: ChatMessage[], personName: string, count: number): Array<{ other: ChatMessage; reply: ChatMessage[] }> {
  const pairs: Array<{ other: ChatMessage; reply: ChatMessage[] }> = []

  for (let i = 0; i < history.length; i++) {
    const msg = history[i]
    if (msg.senderName === personName) continue
    if (msg.isEmoji || msg.isImage || !msg.content) continue

    const reply: ChatMessage[] = []
    for (let j = i + 1; j < history.length && j < i + 5; j++) {
      const next = history[j]
      if (next.senderName !== personName) break
      if (!next.isEmoji && !next.isImage && next.content) {
        reply.push(next)
      }
    }
    if (reply.length > 0) {
      pairs.push({ other: msg, reply })
    }
  }

  return pairs
    .sort(() => Math.random() - 0.5)
    .slice(0, count)
}

export class StyleService {
  static async extract(
    personName: string,
    history: ChatMessage[],
    config: ApiConfig,
    onProgress?: (stage: string) => void,
    signal?: AbortSignal,
    userName?: string
  ): Promise<string> {
    if (signal?.aborted) throw new Error('已取消')

    onProgress?.('正在统计语言特征...')
    const stats = computeStyleStats(history, personName, userName)
    const statsText = formatStatsForLlm(stats)

    onProgress?.('正在抓取典型对话样本...')
    const burstSamples = pickSampleBursts(history, personName, 8)
    const contextPairs = pickContextualPairs(history, personName, 12)

    const burstText = burstSamples.length > 0
      ? burstSamples.map((g, i) => `${i + 1}. [${g.length}个气泡连发] ${g.map(m => `"${m.content}"`).join(' → ')}`).join('\n')
      : '（没有明显的连发样本）'

    const pairText = contextPairs.length > 0
      ? contextPairs.map((p, i) => {
          const replyStr = p.reply.length > 1
            ? p.reply.map(r => `"${r.content}"`).join(' → ')
            : `"${p.reply[0].content}"`
          return `${i + 1}. 对方: "${p.other.content}"\n   ${personName}回复: ${replyStr}`
        }).join('\n')
      : '（没有合适的对话样本）'

    if (signal?.aborted) throw new Error('已取消')
    onProgress?.('正在生成风格档案...')

    const system = `你是一个语言风格分析师。基于客观统计数据和真实对话样本，写一份关于"${personName}"的说话风格档案。

要求：
- 完全基于给定的统计数据和样本，不要凭空推测
- 输出可读的中文档案，分为以下分类（如果某分类没有明显特征就不写）：
  【话量】 - 平均多少条/天，话多还是话少
  【气泡习惯】 - 喜欢长句一气呵成还是连发短句，连发时平均几个气泡
  【长度偏好】 - 平时是短句还是长句，什么场景写长
  【口头禅/高频词】 - 列出真实出现过的高频词，附上次数
  【常见开头】 - 列出真实的高频开头
  【常见结尾】 - 列出真实的高频结尾
  【标点习惯】 - 是否爱用波浪号/省略号/问号叹号等
  【emoji 偏好】 - 如果有偏好 emoji 就列出
  【情绪表达】 - 从样本里提炼出"开心/不爽/无奈"等情绪下他怎么说
  【典型回复模式】 - 提炼 3-5 个"对方说 X 时，他通常这样回"的模式

格式：
- 每个分类用 【】 包裹做小标题
- 内容用 "- " 开头的要点
- 引用真实样本时用引号包起来
- 不要给主观评价（如"很有趣"、"很活泼"），只描述客观特征
- 不要瞎编、不要补全、不要推测训练样本里没出现的特征
- 直接输出档案内容，不要加任何开头语或结尾语`

    const user = `【统计数据】
${statsText}

【连发样本】
${burstText}

【对话样本（对方说什么 → ${personName}怎么回）】
${pairText}

请基于以上数据生成风格档案。`

    const result = await callLlm(config, system, user, signal)
    return result.trim()
  }
}
