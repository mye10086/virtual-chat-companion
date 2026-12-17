import { ChatMessage, ApiConfig } from '../types'
import { concurrentExecute } from './concurrent'
import { DEFAULT_DEEPSEEK_MODEL, DeepSeekThinkingMode, getDeepSeekThinkingParams } from './deepseek'

export interface ExtractProgress {
  currentBatch: number
  totalBatches: number
  partialFacts: string
}

const BATCH_SIZE = 200
const MAX_BATCHES = 40
const LLM_CONCURRENCY = 5

function buildBatches(history: ChatMessage[], batchSize = BATCH_SIZE): ChatMessage[][] {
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
  return batch.map(m => `[${m.timestamp.slice(0, 10)}] ${m.senderName}: ${m.content}`).join('\n')
}

async function callLlm(
  config: ApiConfig,
  system: string,
  user: string,
  signal?: AbortSignal,
  maxTokens = 1500,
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

export class FactsService {
  static async extract(
    personName: string,
    history: ChatMessage[],
    config: ApiConfig,
    onProgress?: (p: ExtractProgress) => void,
    signal?: AbortSignal,
    mode: 'fast' | 'deep' | 'extreme' = 'fast'
  ): Promise<string> {
    const batchSize = mode === 'fast' ? 200 : mode === 'deep' ? 100 : 50
    const batches = buildBatches(history, batchSize)
    const thinkingMode: DeepSeekThinkingMode = mode === 'fast' ? 'disabled' : 'enabled'
    if (batches.length === 0) return ''

    const batchSystem = `你是一个信息抽取助手。从聊天记录中抽取关于"${personName}"这个人的客观事实。

抽取目标：
- 宠物（名字、种类、数量）
- 工作（职业、公司、岗位）
- 家庭（家人、关系）
- 居住地、籍贯
- 爱好、习惯
- 重要时间节点（生日、纪念日、入职等）
- 健康/身体相关
- 明确否定的事实（"我不养狗"、"我不喝酒"等）
- 人际关系（朋友、对象、宠物名字）

规则：
- 只抽取明确说过的事实，不要推测
- 每条事实标注消息中可推断的时间范围，格式：[- 时间范围] 事实描述
- 时间格式举例："[- 2023.03] 说养了一只猫" 或 "[- 2023.03 ~ 2024.06] 有女朋友"
- 如果只提到过一次，标注单个日期；如果多次提到且时间跨度明确，标注范围
- 如果某条信息只是${personName}本人陈述的，更可信；对方陈述的标注 "（对方说）"
- 如果这一批没有任何明确事实，输出："无新事实"
- 不要分类标题，直接列要点`

    const collected: string[] = []
    const { errors } = await concurrentExecute(
      batches,
      LLM_CONCURRENCY,
      async (batch, i) => {
        const dates = batch.map(m => m.timestamp.slice(0, 10)).sort()
        const dateRange = dates.length > 1 ? `${dates[0]} ~ ${dates[dates.length - 1]}` : dates[0] || '未知'
        const userMsg = `以下是聊天记录第 ${i + 1}/${batches.length} 批（时间跨度：${dateRange}）：\
\
${formatBatch(batch)}\
\
请抽取关于"${personName}"的事实。`
        const result = await callLlm(config, batchSystem, userMsg, signal, 1500, 'disabled')
        if (result && !result.includes('无新事实')) {
          collected.push(result.trim())
        }
        return result
      },
      (completed, total) => {
        onProgress?.({ currentBatch: completed, totalBatches: total, partialFacts: collected.join('\
') })
      },
      signal
    )

    if (errors.length > 0) console.error(`[facts] ${errors.length}/${batches.length} batches failed:`, errors.slice(0, 3).map(e => e.message))
    if (collected.length === 0 && errors.length > 0) throw errors[0]
    if (collected.length === 0) return ''
    if (collected.length === 1) return collected[0]

    return await this.consolidate(personName, collected, config, signal, thinkingMode)
  }

  static async extractIncremental(
    personName: string,
    history: ChatMessage[],
    sinceTimestamp: string,
    existingProfile: string,
    config: ApiConfig,
    onProgress?: (p: ExtractProgress) => void,
    signal?: AbortSignal
  ): Promise<string> {
    const thinkingMode: DeepSeekThinkingMode = 'enabled'
    const since = new Date(sinceTimestamp).getTime()
    const newMessages = history.filter(m => {
      const t = new Date(m.timestamp).getTime()
      return !isNaN(t) && t > since && !m.isEmoji && !m.isImage && m.content && m.content.length > 1
    })

    if (newMessages.length === 0) {
      onProgress?.({ currentBatch: 0, totalBatches: 0, partialFacts: '' })
      return existingProfile
    }

    const batchSize = 100 // 增量固定用深度模式
    const maxBatches = Math.ceil(8000 / batchSize)
    const batches: ChatMessage[][] = []
    for (let i = 0; i < newMessages.length; i += batchSize) {
      batches.push(newMessages.slice(i, i + batchSize))
      if (batches.length >= maxBatches) break
    }

    const batchSystem = `你是一个信息抽取助手。从聊天记录中抽取关于"${personName}"这个人的新客观事实（即上一次档案之后的新内容）。

抽取目标：宠物、工作、家庭、居住、爱好、健康、明确否定的事、人际关系。

规则：
- 只抽取明确说过的事实，不要推测
- 每条事实标注时间范围，格式："[- 时间范围] 事实描述"
- 如果某条信息只是${personName}本人陈述的，更可信；对方陈述的标注 "（对方说）"
- 如果这一批没有任何明确事实，输出："无新事实"
- 不要分类标题，直接列要点`

    const collected: string[] = []
    const { errors } = await concurrentExecute(
      batches,
      LLM_CONCURRENCY,
      async (batch, i) => {
        const dates = batch.map(m => m.timestamp.slice(0, 10)).sort()
        const dateRange = dates.length > 1 ? `${dates[0]} ~ ${dates[dates.length - 1]}` : dates[0] || '未知'
        const userMsg = `以下是新增聊天记录第 ${i + 1}/${batches.length} 批（时间跨度：${dateRange}）：\
\
${formatBatch(batch)}\
\
请抽取关于"${personName}"的新事实。`
        const result = await callLlm(config, batchSystem, userMsg, signal, 1500, 'disabled')
        if (result && !result.includes('无新事实')) {
          collected.push(result.trim())
        }
        return result
      },
      (completed, total) => {
        onProgress?.({ currentBatch: completed, totalBatches: total, partialFacts: collected.join('\
') })
      },
      signal
    )

    if (errors.length > 0) console.error(`[facts] ${errors.length}/${batches.length} batches failed:`, errors.slice(0, 3).map(e => e.message))
    if (collected.length === 0 && errors.length > 0) throw errors[0]
    if (collected.length === 0) return existingProfile

    return await this.mergeWithExisting(personName, existingProfile, collected, config, signal, thinkingMode)
  }

  private static async mergeWithExisting(
    personName: string,
    existing: string,
    newPartials: string[],
    config: ApiConfig,
    signal: AbortSignal | undefined,
    thinkingMode: DeepSeekThinkingMode
  ): Promise<string> {
    if (signal?.aborted) throw new Error('已取消')

    const mergeSystem = `你是信息整理助手。把已有的人物档案和新增的事实合并，输出更新后的时间线档案。

要求：
- 保留旧档案里仍然有效的所有事实及其时间标记
- 把新事实（带时间）整合进对应分类
- 去重：新事实和旧事实重复的，合并时间范围
- 处理矛盾：如果旧事实和新事实矛盾（如"有对象"→"单身"），新事实优先，旧事实标记 ~~删除线~~ 并说明变化，放到分类末尾
- 保持时间标记格式："- [时间范围] 事实描述"，已变更为 "- ~~[旧时间] 旧事实~~ → 变化说明"
- 保持原有分类结构【宠物】【工作】【家庭】【感情】等
- 直接输出档案内容，不要加任何开头语或结尾语`

    const userMsg = `【已有档案】\
${existing.trim()}\
\
【本次新增的事实（带时间标记）】\
${newPartials.join('\
\
---\
\
')}\
\
请输出合并后的完整时间线档案。`

    const merged = await callLlm(config, mergeSystem, userMsg, signal, 8192, thinkingMode)
    const trimmed = merged.trim()
    if (trimmed) return trimmed
    return existing + '\
\
' + newPartials.join('\
\
')
  }

  private static async consolidate(
    personName: string,
    partials: string[],
    config: ApiConfig,
    signal: AbortSignal | undefined,
    thinkingMode: DeepSeekThinkingMode
  ): Promise<string> {
    if (signal?.aborted) throw new Error('已取消')

    const consolidateSystem = `你是一个信息整理助手。把多批次抽取出的人物事实合并成一份带有时间线的人物档案。

要求：
- 去重：同一事实多次出现只保留一次，合并时间范围
- 每条事实必须保留时间标注，格式："- [时间范围] 事实描述"
- 解决矛盾：如果同一话题出现矛盾陈述（如"有对象"和"单身"），保留最新作为当前状态，旧状态标记 ~~删除线~~ 并说明大约何时变化，放到所属分类末尾
- 已变更的旧事实不要删除，移到该分类最下面，格式："- ~~[旧时间范围] 旧事实~~ → 变化说明"
- 分类组织：按【宠物】【工作】【家庭】【感情】【居住】【爱好】【重要事件】【健康】【明确否定】【其他】等类别归类
- 不要主观评价或推测
- 直接输出档案内容，不要加任何开头语或结尾语`

    const userMsg = `以下是关于"${personName}"的多批抽取结果（带时间标记），请合并成完整时间线档案：\
\
${partials.join('\
\
---\
\
')}`

    const consolidated = await callLlm(config, consolidateSystem, userMsg, signal, 8192, thinkingMode)
    const trimmed = consolidated.trim()
    if (trimmed) return trimmed
    return partials.join('\
\
') || ''
  }
}
