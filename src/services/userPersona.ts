import { ChatMessage, ApiConfig, ConversationMessage } from '../types'
import { callLlm } from './facts'
import { concurrentExecute } from './concurrent'
import { DeepSeekThinkingMode } from './deepseek'

export interface UserExtractProgress {
  currentBatch: number
  totalBatches: number
}

const BATCH_SIZE = 200
const MAX_BATCHES = 40
const LLM_CONCURRENCY = 5

function buildBatches(history: ChatMessage[], userName: string, batchSize = BATCH_SIZE): ChatMessage[][] {
  const relevant = history.filter(m => !m.isEmoji && !m.isImage && m.content && m.content.length > 1)
  const maxBatches = Math.ceil(8000 / batchSize)
  const batches: ChatMessage[][] = []
  for (let i = 0; i < relevant.length; i += batchSize) {
    batches.push(relevant.slice(i, i + batchSize))
    if (batches.length >= maxBatches) break
  }
  return batches.filter(b => b.some(m => m.senderName === userName))
}

function formatBatch(batch: ChatMessage[]): string {
  return batch.map(m => `[${m.timestamp.slice(0, 10)}] ${m.senderName}: ${m.content}`).join('\n')
}

export class UserPersonaService {
  static async extract(
    userName: string,
    personName: string,
    history: ChatMessage[],
    config: ApiConfig,
    onProgress?: (p: UserExtractProgress) => void,
    signal?: AbortSignal,
    mode: 'fast' | 'deep' | 'extreme' = 'fast'
  ): Promise<string> {
    const batchSize = mode === 'fast' ? 200 : mode === 'deep' ? 100 : 50
    const batches = buildBatches(history, userName, batchSize)
    const thinkingMode: DeepSeekThinkingMode = mode === 'fast' ? 'disabled' : 'enabled'
    if (batches.length === 0) return ''

    const batchSystem = `你是一个信息抽取助手。从聊天记录中抽取关于"${userName}"这个人的客观事实。注意：${userName}是和"${personName}"聊天的对面那个人。

抽取目标：
- 工作 / 学习状态（公司、岗位、学校、专业）
- 家庭（家人、关系）
- 居住地、籍贯
- 兴趣爱好
- 重要时间节点（生日、纪念日、入职、毕业等）
- 健康 / 身体相关
- 明确否定的事实（"我不养狗"、"我不喝酒"等）
- 人际关系（朋友、对象）
- 性格 / 习惯（比如"晚睡"、"喜欢吃辣"）

规则：
- 只抽取明确说过的事实，不要推测
- 每条事实标注时间范围，格式："[- 时间范围] 事实描述"
- 优先 ${userName} 本人陈述的（最可信）；${personName} 提到 ${userName} 的也算
- 不要抽取关于 ${personName} 的事实，那是另外的档案
- 如果这一批没有任何明确事实，输出："无新事实"`

    const collected: string[] = []
    const { errors } = await concurrentExecute(
      batches,
      LLM_CONCURRENCY,
      async (batch, i) => {
        const dates = batch.map(m => m.timestamp.slice(0, 10)).sort()
        const dateRange = dates.length > 1 ? `${dates[0]} ~ ${dates[dates.length - 1]}` : dates[0] || '未知'
        const userMsg = `以下是聊天记录第 ${i + 1}/${batches.length} 批（时间跨度：${dateRange}）：\n\n${formatBatch(batch)}\n\n请抽取关于"${userName}"的事实。`
        const result = await callLlm(config, batchSystem, userMsg, signal, 1500, thinkingMode)
        if (result && !result.includes('无新事实')) {
          collected.push(result.trim())
        }
        return result
      },
      (completed, total) => { onProgress?.({ currentBatch: completed, totalBatches: total }) },
      signal
    )

    if (errors.length > 0) console.error(`[userPersona] ${errors.length}/${batches.length} batches failed:`, errors.slice(0, 3).map(e => e.message))
    if (collected.length === 0 && errors.length > 0) throw errors[0]
    if (collected.length === 0) return ''
    if (collected.length === 1) return collected[0]

    if (signal?.aborted) throw new Error('已取消')
    const consolidateSystem = `你是信息整理助手。把多批次抽取出的事实合并成一份关于"${userName}"的带时间线档案。

要求：
- 去重：同一事实多次出现只保留一次，合并时间范围
- 每条事实必须保留时间标注，格式："- [时间范围] 事实描述"
- 解决矛盾：同一话题出现矛盾时，保留最新的作为当前状态，旧状态标记 ~~删除线~~ 并说明变化，放到分类末尾
- 分类组织：按【工作/学习】【家庭】【居住】【爱好】【重要事件】【健康】【明确否定】【其他】等类别归类
- 直接输出档案内容，不要加任何开头语或结尾语`

    const consolidateUserMsg = `以下是关于"${userName}"的多批抽取结果（带时间标记），请合并成完整时间线档案：\n\n${collected.join('\n\n---\n\n')}`
    const consolidated = await callLlm(config, consolidateSystem, consolidateUserMsg, signal, 1500, thinkingMode)
    const trimmed = consolidated.trim()
    if (trimmed) return trimmed
    // 合并失败时降级为直接拼接（保留已有时间标记）
    const fallback = collected.join('\n\n')
    return fallback || ''
  }

  static async learnFromConversations(
    userName: string,
    personName: string,
    existingProfile: string,
    conversations: ConversationMessage[],
    config: ApiConfig,
    signal?: AbortSignal
  ): Promise<string> {
    if (signal?.aborted) throw new Error('已取消')

    const userMessages = conversations
      .filter(m => m.role === 'user' && !m.isEmoji && !m.isImage && m.content && m.content.length > 2)
      .map(m => `[${m.timestamp.slice(0, 10)}] ${userName}: ${m.content}`)

    if (userMessages.length === 0) return existingProfile || ''

    const recentText = userMessages.slice(-200).join('\n')

    const system = `你是信息整理助手。用户在对话中说了一些关于自己的新事实，请把这些新事实和已有档案合并。

要求：
- 保留已有档案里仍然有效的所有事实
- 只把长期有效的身份、经历、爱好、习惯、关系和明确更正整合进对应分类；寒暄、情绪、一次性琐事和未确认的临时安排不要写入
- 用户消息中的“我”指 ${userName} 本人，不是 ${personName}
- 每条事实保留说话日期，格式为 "- [YYYY-MM-DD] 事实描述"；经历时长必须写成“截至说话日期已经……”，例如“我健身三年了”应记为“[说话日期] 自述当时已健身三年”，不得在以后自动增加年数
- 去重：新旧事实重复的只保留一份
- 处理冲突：新事实优先（更近期）
- 保持分类结构【工作/学习】【家庭】【居住】【爱好】【重要事件】【健康】【明确否定】【其他】等
- 每条 "- " 开头，简短
- 只记录明确陈述过的事实，不要推测
- 不要主观评价
- 如果没有值得加入或更正的稳定事实，必须原样返回已有档案，不要改写措辞；已有档案为空且没有新事实时返回空字符串`

    const existingBlock = existingProfile
      ? `【已有档案】\n${existingProfile.trim()}\n\n`
      : '（目前还没有关于这个人的档案，请从以下对话中创建一份）\n\n'

    const userMsg = `${existingBlock}【${userName}最近在对话中说过的事】\n${recentText}\n\n请输出合并后的完整档案。`

    return (await callLlm(config, system, userMsg, signal)).trim()
  }
}
