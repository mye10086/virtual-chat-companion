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
  stage?: 'batches' | 'review'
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
      "aspect": "品种",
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

function extractionSystem(personName: string, userName?: string): string {
  const userIdentity = userName?.trim() || '未指定'
  return `你从聊天记录中抽取关于"${personName}"的长期记忆。只输出 JSON，不要 Markdown，不要解释。

【双方身份】
- 数字人／target："${personName}"。
- 聊天对方／用户："${userIdentity}"。聊天对方的事实不要进入数字人档案。

【归属规则】
- target 只指"${personName}"本人。
- 对方转述关于"${personName}"的信息可以输出，但 confidence 最多为 medium。
- 必须区分本人、朋友、家人和聊天对方。朋友拥有的宠物、物品或经历不能写成 target 自己拥有。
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
- aspect 填写事实方面，例如“品种”“毛色”“关系状态”“当前城市”“游戏偏好”，用于合并同类核心事实。
- fact 不要重复数字人昵称，直接使用“有一只布偶猫”这类无主语表述。
- timeStart/timeEnd 使用消息中的 YYYY-MM-DD；只有一个时间点时 timeEnd 为 null。
- status 只能是 current、historical、uncertain；confidence 只能是 high、medium、low。
- sourceMessageIds 必须逐字复制输入消息的 id，且只能引用真正支持该事实的消息。没有有效来源就不要输出该事实。

输出结构：${FACT_SCHEMA}`
}

function consolidationSystem(personName: string, userName?: string): string {
  const userIdentity = userName?.trim() || '未指定'
  return `你负责审查、合并并压缩关于"${personName}"的结构化记忆。只输出 JSON，不要 Markdown，不要解释。

【身份】数字人／target 是"${personName}"；聊天对方／用户是"${userIdentity}"。

【原文校验】
- 输入包含 facts 和 sources。必须对照 sources 中的原始消息审查事实，不能只看摘要。
- 检查人物归属和所有权：朋友的宠物、家人的经历、聊天对方的事实，不得写成 target 自己拥有或经历。
- 摘要超出原文、把推测写成事实、把玩笑或反讽写成事实时，修正或归入 low_confidence。
- 检查性别、健康、关系、居住等明显矛盾；无法可靠消解的矛盾放入 low_confidence，不得任选一条当成真相。
- “孕吐”等可能是玩笑或特殊语境的表达，没有明确可靠证据时必须放入 low_confidence。

【核心压缩】
- core 只保留当前有效、长期有用的状态；一次性事件、临时行为和已结束状态全部放入 timeline。
- 同一 category＋entity＋aspect 只保留一个当前核心结论，其余具体经历放入 timeline。
- 例如“有对象”只保留一条核心状态，约会、生病、礼物等经历进入 timeline；当前城市只保留一条，历史居住记录进入 timeline。
- 不输出“在上课”“舍友当时在睡觉”“某次晚上去上班”等临时流水。

【合并规则】
- 合并重复记录，保留全部有效 sourceMessageIds 和最早、最晚时间。
- 新旧状态冲突时，最新状态作为 current，旧状态保留为 historical；无法判断时归入 low_confidence。
- fact 不要重复数字人昵称。context 只保留理解事实所需的上下文，不要复述无关细节。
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
    mode: 'fast' | 'deep' | 'extreme' = 'fast',
    userName?: string
  ): Promise<FactsExtractionResult> {
    const batchSize = mode === 'fast' ? 100 : mode === 'deep' ? 75 : 50
    const batches = buildBatches(history, batchSize)
    const thinkingMode: DeepSeekThinkingMode = mode === 'fast' ? 'disabled' : 'enabled'
    const availableSources = sourceMapForMessages(batches.flat())
    if (batches.length === 0) return createFactsResult([], availableSources)

    const { facts, errors } = await this.extractBatches(personName, userName, batches, config, onProgress, signal)
    if (facts.length === 0 && errors.length > 0) throw errors[0]
    if (facts.length === 0) return createFactsResult([], availableSources)

    const hasReliableFacts = facts.some(fact => fact.tier !== 'low_confidence')
    if (hasReliableFacts) {
      onProgress?.({ currentBatch: batches.length, totalBatches: batches.length, partialFacts: renderFactsProfile(facts), stage: 'review' })
    }
    const consolidated = hasReliableFacts
      ? await this.consolidateFacts(personName, userName, facts, availableSources, config, signal, thinkingMode)
      : deduplicateFacts(facts)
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
    signal?: AbortSignal,
    userName?: string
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
    if (!existingData) return this.extract(personName, history, config, onProgress, signal, 'deep', userName)

    const batches = buildBatches(newMessages, 75)
    const newSources = sourceMapForMessages(batches.flat())
    const previousSources = new Map<string, FactSource>(Object.entries(existingData.sources))
    const availableSources = mergeSourceMaps(previousSources, newSources)
    const { facts: newFacts, errors } = await this.extractBatches(personName, userName, batches, config, onProgress, signal)
    if (newFacts.length === 0 && errors.length > 0) throw errors[0]
    if (newFacts.length === 0) return { profile: existingProfile, data: existingData }

    const combined = [...existingData.facts, ...newFacts]
    const hasReliableNewFacts = newFacts.some(fact => fact.tier !== 'low_confidence')
    if (hasReliableNewFacts) {
      onProgress?.({ currentBatch: batches.length, totalBatches: batches.length, partialFacts: renderFactsProfile(newFacts), stage: 'review' })
    }
    const consolidated = hasReliableNewFacts
      ? await this.consolidateFacts(personName, userName, combined, availableSources, config, signal, 'enabled')
      : deduplicateFacts(combined)
    return createFactsResult(consolidated, availableSources)
  }

  private static async extractBatches(
    personName: string,
    userName: string | undefined,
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
        const response = await callLlm(config, extractionSystem(personName, userName), userMessage, signal, 3000, 'disabled')
        const facts = parseFactsResponse(response, batchSources, personName)
        collected.push(...facts)
        return facts
      },
      (completed, total) => {
        onProgress?.({ currentBatch: completed, totalBatches: total, partialFacts: renderFactsProfile(collected), stage: 'batches' })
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
    userName: string | undefined,
    facts: StructuredFact[],
    availableSources: Map<string, FactSource>,
    config: ApiConfig,
    signal: AbortSignal | undefined,
    thinkingMode: DeepSeekThinkingMode
  ): Promise<StructuredFact[]> {
    if (signal?.aborted) throw new Error('已取消')
    const sources: Record<string, FactSource> = {}
    for (const id of new Set(facts.flatMap(fact => fact.sourceMessageIds))) {
      const source = availableSources.get(id)
      if (source) sources[id] = source
    }
    const response = await callLlm(
      config,
      consolidationSystem(personName, userName),
      `请对照原始消息审查、合并并压缩以下关于"${personName}"的结构化记忆：\n${JSON.stringify({ facts, sources })}`,
      signal,
      8192,
      thinkingMode
    )
    const consolidated = parseFactsResponse(response, availableSources, personName)
    return consolidated.length > 0 ? consolidated : deduplicateFacts(facts)
  }
}
