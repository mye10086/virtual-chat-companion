import { ChatMessage, ApiConfig, FactSource, FactsExtractionResult, FactsProfileData, StructuredFact } from '../types'
import { concurrentExecute } from './concurrent'
import { DEFAULT_DEEPSEEK_MODEL, DeepSeekThinkingMode, getDeepSeekThinkingParams } from './deepseek'
import {
  createFactsResult,
  deduplicateFacts,
  mergeSourceMaps,
  parseFactsResponse,
  renderFactsProfile,
  sourceMapForMessages
} from './factsProfile'

export interface ExtractProgress {
  currentBatch: number
  totalBatches: number
  partialFacts: string
}

const LLM_CONCURRENCY = 5

function buildBatches(history: ChatMessage[], batchSize: number): ChatMessage[][] {
  const textOnly = history.filter(m => !m.isEmoji && !m.isImage && m.content && m.content.length > 1)
  const maxBatches = Math.ceil(8000 / batchSize)
  const batches: ChatMessage[][] = []
  for (let i = 0; i < textOnly.length; i += batchSize) {
    batches.push(textOnly.slice(i, i + batchSize))
    if (batches.length >= maxBatches) break
  }
  return batches
}

function formatBatch(batch: ChatMessage[]): string {
  return JSON.stringify(batch.map(message => ({
    id: message.id,
    timestamp: message.timestamp,
    senderName: message.senderName,
    content: message.content
  })))
}

async function callLlm(
  config: ApiConfig,
  system: string,
  user: string,
  signal?: AbortSignal,
  maxTokens = 3000,
  thinkingMode: DeepSeekThinkingMode = 'disabled'
): Promise<string> {
  const apiKey = (config.apiKey || '').trim()
  if (!apiKey) throw new Error('未配置 API Key')
  const apiUrl = (config.apiUrl || '').replace(/\/+$/, '')
  if (!apiUrl) throw new Error('未配置 API 地址')

  const response = await fetch(`${apiUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: config.model || DEFAULT_DEEPSEEK_MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0.2,
      max_tokens: maxTokens,
      ...getDeepSeekThinkingParams(config, thinkingMode)
    }),
    signal
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`API 请求失败 (${response.status}): ${text.slice(0, 200)}`)
  }
  const data = await response.json()
  const message = data.choices?.[0]?.message
  const content = message?.content || ''
  if (!content.trim() && message?.reasoning_content && thinkingMode !== 'disabled') {
    if (signal?.aborted) throw new Error('已取消')
    return callLlm(config, system, user, signal, maxTokens, 'disabled')
  }
  return content
}

export { callLlm }

const FACT_SCHEMA = `{
  "facts": [
    {
      "subject": "target",
      "category": "宠物",
      "entity": "多多",
      "fact": "多多是一只布偶猫",
      "context": "当时在讨论猫的毛色变化",
      "timeStart": "2025-06-06",
      "timeEnd": null,
      "tier": "core",
      "status": "current",
      "confidence": "high",
      "sourceMessageIds": ["原始消息ID"]
    }
  ]
}`

function extractionSystem(personName: string): string {
  return `你从聊天记录中抽取关于"${personName}"的长期记忆。只输出 JSON，不要 Markdown，不要解释。

【归属规则】
- target 只指"${personName}"本人。聊天对方的事实不要输出。
- 对方转述关于"${personName}"的信息可以输出，但 confidence 最多为 medium。
- 无法判断事实属于谁时，放入 low_confidence，不要猜测。

【保留与过滤】
- core：当前仍有效、跨对话有用的稳定属性或状态，例如长期关系、职业、常住地、宠物、稳定偏好。
- timeline：有保留价值的事件、阶段状态及其变化，例如搬家、考试、工作变化、宠物去向。
- low_confidence：可能是玩笑、推测、指代不清、缺乏上下文或无法确认的内容。
- 不要输出“在洗澡”“去上课”“有快递”“搞好了”等无长期价值的聊天流水。
- 同一事实重复出现时只输出一次，并合并所有相关来源消息 ID。
- 每条 timeline 必须写清简短上下文；core 在容易产生歧义时也必须写上下文。
- 不得把猜测写成确定事实，不得补充聊天记录中不存在的信息。

【字段要求】
- category 使用宠物、工作、家庭、感情、居住、爱好、重要事件、健康、明确否定、其他。
- entity 填写事实围绕的对象，例如“多多”“工作”“居住”；没有明确实体时省略。
- timeStart/timeEnd 使用消息中的 YYYY-MM-DD；只有一个时间点时 timeEnd 为 null。
- status 只能是 current、historical、uncertain；confidence 只能是 high、medium、low。
- sourceMessageIds 必须逐字复制输入消息的 id，且只能引用真正支持该事实的消息。没有有效来源就不要输出该事实。

输出结构：${FACT_SCHEMA}`
}

function consolidationSystem(personName: string): string {
  return `你负责合并关于"${personName}"的结构化记忆。只输出 JSON，不要 Markdown，不要解释。

- 合并同一实体、同一事实的重复记录，保留全部有效 sourceMessageIds 和最早、最晚时间。
- 把长期稳定且当前有效的信息归入 core；有保留价值的事件和阶段变化归入 timeline。
- 按实体和时间组织 timeline，保留必要上下文，不要把事件改写成无来源的新结论。
- 新旧状态冲突时，最新状态作为 current，旧状态保留为 historical；无法判断先后或真伪时归入 low_confidence。
- 不输出聊天流水，不输出聊天对方的事实，不补充输入中不存在的信息。
- 所有 sourceMessageIds 必须来自输入，不得创造。没有来源的记录直接丢弃。
- 字段结构与输入一致，subject 固定为 target。

输出结构：${FACT_SCHEMA}`
}

export class FactsService {
  static async extract(
    personName: string,
    history: ChatMessage[],
    config: ApiConfig,
    onProgress?: (p: ExtractProgress) => void,
    signal?: AbortSignal,
    mode: 'fast' | 'deep' | 'extreme' = 'fast'
  ): Promise<FactsExtractionResult> {
    const batchSize = mode === 'fast' ? 100 : mode === 'deep' ? 75 : 50
    const batches = buildBatches(history, batchSize)
    const thinkingMode: DeepSeekThinkingMode = mode === 'fast' ? 'disabled' : 'enabled'
    const availableSources = sourceMapForMessages(batches.flat())
    if (batches.length === 0) return createFactsResult([], availableSources)

    const { facts, errors } = await this.extractBatches(personName, batches, config, onProgress, signal)
    if (facts.length === 0 && errors.length > 0) throw errors[0]
    if (facts.length === 0) return createFactsResult([], availableSources)

    const consolidated = batches.length === 1
      ? deduplicateFacts(facts)
      : await this.consolidateFacts(personName, facts, availableSources, config, signal, thinkingMode)
    return createFactsResult(consolidated, availableSources)
  }

  static async extractIncremental(
    personName: string,
    history: ChatMessage[],
    sinceTimestamp: string,
    existingProfile: string,
    existingData: FactsProfileData | undefined,
    config: ApiConfig,
    onProgress?: (p: ExtractProgress) => void,
    signal?: AbortSignal
  ): Promise<FactsExtractionResult> {
    const since = new Date(sinceTimestamp).getTime()
    const newMessages = history.filter(message => {
      const time = new Date(message.timestamp).getTime()
      return !isNaN(time) && time > since && !message.isEmoji && !message.isImage && message.content && message.content.length > 1
    })

    if (newMessages.length === 0) {
      onProgress?.({ currentBatch: 0, totalBatches: 0, partialFacts: existingProfile })
      return { profile: existingProfile, data: existingData }
    }

    // 旧版纯文本无法可靠还原证据，首次增量时重建一次结构。
    if (!existingData) return this.extract(personName, history, config, onProgress, signal, 'deep')

    const batches = buildBatches(newMessages, 75)
    const newSources = sourceMapForMessages(batches.flat())
    const previousSources = new Map<string, FactSource>(Object.entries(existingData.sources))
    const availableSources = mergeSourceMaps(previousSources, newSources)
    const { facts: newFacts, errors } = await this.extractBatches(personName, batches, config, onProgress, signal)
    if (newFacts.length === 0 && errors.length > 0) throw errors[0]
    if (newFacts.length === 0) return { profile: existingProfile, data: existingData }

    const combined = [...existingData.facts, ...newFacts]
    const hasReliableNewFacts = newFacts.some(fact => fact.tier !== 'low_confidence')
    const consolidated = hasReliableNewFacts
      ? await this.consolidateFacts(personName, combined, availableSources, config, signal, 'enabled')
      : deduplicateFacts(combined)
    return createFactsResult(consolidated, availableSources)
  }

  private static async extractBatches(
    personName: string,
    batches: ChatMessage[][],
    config: ApiConfig,
    onProgress?: (p: ExtractProgress) => void,
    signal?: AbortSignal
  ): Promise<{ facts: StructuredFact[]; errors: Error[] }> {
    const collected: StructuredFact[] = []
    const { errors } = await concurrentExecute(
      batches,
      LLM_CONCURRENCY,
      async (batch, index) => {
        const batchSources = sourceMapForMessages(batch)
        const dates = batch.map(message => message.timestamp.slice(0, 10)).sort()
        const dateRange = dates.length > 1 ? `${dates[0]} ~ ${dates[dates.length - 1]}` : dates[0] || '未知'
        const userMessage = `以下是第 ${index + 1}/${batches.length} 批消息（时间跨度：${dateRange}）。请抽取关于"${personName}"的记忆：\n${formatBatch(batch)}`
        const response = await callLlm(config, extractionSystem(personName), userMessage, signal, 3000, 'disabled')
        const facts = parseFactsResponse(response, batchSources)
        collected.push(...facts)
        return facts
      },
      (completed, total) => {
        onProgress?.({ currentBatch: completed, totalBatches: total, partialFacts: renderFactsProfile(collected) })
      },
      signal
    )

    if (errors.length > 0) {
      console.error(`[facts] ${errors.length}/${batches.length} batches failed:`, errors.slice(0, 3).map(error => error.message))
    }
    return { facts: collected, errors }
  }

  private static async consolidateFacts(
    personName: string,
    facts: StructuredFact[],
    availableSources: Map<string, FactSource>,
    config: ApiConfig,
    signal: AbortSignal | undefined,
    thinkingMode: DeepSeekThinkingMode
  ): Promise<StructuredFact[]> {
    if (signal?.aborted) throw new Error('已取消')
    const response = await callLlm(
      config,
      consolidationSystem(personName),
      `请合并以下关于"${personName}"的结构化记忆：\n${JSON.stringify({ facts })}`,
      signal,
      8192,
      thinkingMode
    )
    const consolidated = parseFactsResponse(response, availableSources)
    return consolidated.length > 0 ? consolidated : deduplicateFacts(facts)
  }
}
