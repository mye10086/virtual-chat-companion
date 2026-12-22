import { AliyunConfig, ConversationMessage, DigitalPerson } from '../types'

export const RECENT_CONTEXT_LIMIT = 20
export const SUMMARY_BATCH_SIZE = 20

export interface SessionContext {
  recentContext: ConversationMessage[]
  summary: string
  pendingTranscript: string
}

function sessionMessages(context: ConversationMessage[]): ConversationMessage[] {
  return context.filter(message => !message.content.startsWith('[错误]'))
}

function speakerName(message: ConversationMessage, person: DigitalPerson): string {
  return message.role === 'user' ? `用户（${person.userName?.trim() || '对方'}）` : `数字人（${person.name}）`
}

function messageText(message: ConversationMessage): string {
  return message.isEmoji ? '[图片表情]' : message.isImage ? '[图片]' : message.content
}

export function formatSessionTranscript(person: DigitalPerson, messages: ConversationMessage[]): string {
  return messages.map(message =>
    `[${message.timestamp || '时间未知'}] ${speakerName(message, person)}: ${messageText(message)}`
  ).join('\n')
}

export function buildSessionContext(person: DigitalPerson, context: ConversationMessage[]): SessionContext {
  const messages = sessionMessages(context)
  const recentStart = Math.max(0, messages.length - RECENT_CONTEXT_LIMIT)
  const anchorIndex = person.sessionSummaryThroughId
    ? messages.findIndex(message => message.id === person.sessionSummaryThroughId)
    : -1
  const hasValidAnchor = !person.sessionSummaryThroughId || anchorIndex >= 0
  const pendingStart = anchorIndex >= 0 ? anchorIndex + 1 : 0
  const pending = messages.slice(Math.min(pendingStart, recentStart), recentStart)

  return {
    recentContext: messages.slice(recentStart),
    summary: hasValidAnchor ? person.sessionSummary?.trim() || '' : '',
    pendingTranscript: formatSessionTranscript(person, pending)
  }
}

export function resetSessionMemory(person: DigitalPerson): DigitalPerson {
  return {
    ...person,
    sessionSummary: undefined,
    sessionSummaryThroughId: undefined,
    sessionSummaryUpdatedAt: undefined
  }
}

export class SessionMemoryService {
  static async prepare(
    person: DigitalPerson,
    context: ConversationMessage[],
    config: AliyunConfig
  ): Promise<DigitalPerson> {
    const messages = sessionMessages(context)
    const olderMessages = messages.slice(0, Math.max(0, messages.length - RECENT_CONTEXT_LIMIT))
    const anchorIndex = person.sessionSummaryThroughId
      ? messages.findIndex(message => message.id === person.sessionSummaryThroughId)
      : -1
    const newOlderMessages = olderMessages.slice(anchorIndex >= 0 ? anchorIndex + 1 : 0)
    if (newOlderMessages.length < SUMMARY_BATCH_SIZE || newOlderMessages.length === 0) return person

    const previousSummary = hasValidSummaryAnchor(person, anchorIndex) ? person.sessionSummary?.trim() || '' : ''
    const endpoint = config.endpoint?.replace(/\/+$/, '')
    if (!endpoint || !config.apiKey?.trim()) return person

    try {
      const response = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${config.apiKey.trim()}`
        },
        body: JSON.stringify({
          model: config.chatModel || 'qwen-plus-latest',
          temperature: 0.2,
          max_tokens: 800,
          messages: [
            {
              role: 'system',
              content: `你负责维护一段当前会话的滚动摘要。只输出摘要正文，不要标题、Markdown 或解释。
- 合并已有摘要和新增消息，保留对后续聊天有用的用户事实、偏好、计划、数字、时间、承诺、争议和未解决问题。
- 用户消息中的“我”指用户本人，不是数字人；数字人消息中的“我”才指数字人，严禁混淆。
- 用户明确说过的信息必须优先保留，例如健身时长、工作经历、居住地和近期安排。
- 保留信息对应的说话日期；相对时间按该条消息时间理解，不得随意改成别的年份。
- 删除寒暄、重复内容和无后续价值的闲聊，不推测或编造。
- 摘要不超过 600 字。`
            },
            {
              role: 'user',
              content: `【已有摘要】\n${previousSummary || '无'}\n\n【需要并入的新增旧消息】\n${formatSessionTranscript(person, newOlderMessages)}`
            }
          ]
        }),
        signal: AbortSignal.timeout(45000)
      })
      if (!response.ok) throw new Error(`会话摘要请求失败 (${response.status})`)
      const data = await response.json()
      const summary = data.choices?.[0]?.message?.content?.trim()
      if (!summary) throw new Error('会话摘要返回为空')

      return {
        ...person,
        sessionSummary: summary,
        sessionSummaryThroughId: olderMessages[olderMessages.length - 1].id,
        sessionSummaryUpdatedAt: new Date().toISOString()
      }
    } catch (error) {
      console.warn('当前会话摘要生成失败，本轮继续使用原文上下文:', error)
      return person
    }
  }
}

function hasValidSummaryAnchor(person: DigitalPerson, anchorIndex: number): boolean {
  return !person.sessionSummaryThroughId || anchorIndex >= 0
}
