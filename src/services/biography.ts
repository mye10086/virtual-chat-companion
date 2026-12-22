import { ApiConfig, DigitalPerson } from '../types'
import { callLlm } from './facts'

export interface BiographyResult {
  personaBio: string
  userBio: string
  currentState: string
}

function localDateTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const UNRESOLVED_RELATIVE_DATE = /今年|明年|后年|去年|前年|本月|下月|上月|这周|本周|下周|上周|今天|今晚|明天|昨天|前天|后天/

function removeUnresolvedRelativeDates(text: string): string {
  const sentences = text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || []
  return sentences.filter(sentence => !UNRESOLVED_RELATIVE_DATE.test(sentence)).join('').trim()
}

function parseBiographyResponse(content: string): BiographyResult {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('小传生成失败：模型没有返回有效 JSON')

  let value: unknown
  try {
    value = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    throw new Error('小传生成失败：返回内容无法解析，请重试')
  }
  if (!value || typeof value !== 'object') throw new Error('小传生成失败：返回格式不正确')

  const raw = value as Record<string, unknown>
  const result = {
    personaBio: typeof raw.personaBio === 'string' ? raw.personaBio.trim() : '',
    userBio: typeof raw.userBio === 'string' ? raw.userBio.trim() : '',
    currentState: typeof raw.currentState === 'string' ? removeUnresolvedRelativeDates(raw.currentState) : ''
  }
  if (!result.personaBio && !result.userBio) throw new Error('小传生成失败：没有生成可用内容')
  return result
}

export function parseBiographyText(text: string): BiographyResult {
  const normalizedText = text.replace(/\r\n?/g, '\n')
  const result: BiographyResult = { personaBio: '', userBio: '', currentState: '' }
  const headings = Array.from(normalizedText.matchAll(/^【(人物小传|用户小传|当前状态)】[^\S\n]*$/gm))
  if (headings.length === 0) {
    result.personaBio = normalizedText.trim()
    return result
  }

  const keys = { 人物小传: 'personaBio', 用户小传: 'userBio', 当前状态: 'currentState' } as const
  headings.forEach((heading, index) => {
    const start = (heading.index || 0) + heading[0].length
    const end = headings[index + 1]?.index ?? normalizedText.length
    result[keys[heading[1] as keyof typeof keys]] = normalizedText.slice(start, end).trim()
  })
  return result
}

export function formatBiography(person: Pick<DigitalPerson, 'personaBio' | 'userBio' | 'currentState'>): string {
  return [
    person.personaBio?.trim() ? `【人物小传】\n${person.personaBio.trim()}` : '',
    person.userBio?.trim() ? `【用户小传】\n${person.userBio.trim()}` : '',
    person.currentState?.trim() ? `【当前状态】\n${person.currentState.trim()}` : ''
  ].filter(Boolean).join('\n\n')
}

export class BiographyService {
  static async generate(
    person: DigitalPerson,
    config: ApiConfig,
    signal?: AbortSignal
  ): Promise<BiographyResult> {
    const facts = person.factsProfile?.trim() || ''
    const userPersona = person.userPersona?.trim() || ''
    if (!facts && !userPersona) {
      throw new Error('请先生成事实档案或“关于你”档案，再整理人物小传')
    }

    const system = `你负责把详细聊天档案整理成剧本式人物小传。只输出 JSON，不要 Markdown，不要解释。

输出格式：
{
  "personaBio": "数字人的人物小传",
  "userBio": "用户的小传",
  "currentState": "双方当前仍有效的状态和近期安排"
}

要求：
- personaBio 用连贯自然的中文概括数字人是谁，包括稳定身份、性格、爱好、重要关系、宠物和与用户的关系；通常 300～600 字，信息较少时可以更短。
- userBio 用连贯自然的中文概括用户的稳定身份、爱好、习惯、重要关系和偏好；通常 150～350 字。没有用户档案时返回空字符串。
- currentState 只写现在仍有效的关系、居住、工作/学习状态，以及明确尚未过期的近期安排；不超过 200 字，没有则返回空字符串。
- 删除重复事实、一次性琐事、原文证据、消息编号和已经过期的安排。不要为了显得详细而罗列日期。
- 不得推测或编造档案中没有的信息。存在矛盾时采用日期最新的明确说法；无法判断就省略。
- 小传负责稳定人格，具体旧事留给记忆检索，不要把人物小传重新写成事实清单。

【时间归一化——必须执行】
- 用户消息会提供当前时间。档案方括号内的是记录日期；记录里的“今年、明年、去年、明天、下周”等相对日期，必须以该记录日期为锚点先换算成绝对日期，绝不能以当前时间重新解释。
- 例如：2025 年记录“明年出国”，目标是 2026 年。若当前时间已经是 2026 年 12 月，且没有后续确认，不得把它写成“正在准备明年出国”，也不能擅自改成 2027 年；currentState 中直接省略这项旧计划。
- currentState 不得保留“今年、明年、去年、明天、下周”等未换算的相对日期。仍需保留的有效安排必须写绝对日期。
- 计划日期已经过去且没有后续消息时，只能说明它是一项旧计划，不能推断计划已经实现、取消或仍然有效；小传和 currentState 都省略这项安排，原始事实仍留给记忆检索。`

    const user = `【当前时间】${localDateTime(new Date())}
【数字人】${person.name}
【用户】${person.userName?.trim() || '未指定'}
【数字人的详细事实档案】
${facts || '无'}
【用户的详细档案】
${userPersona || '无'}`

    const content = await callLlm(config, system, user, signal, 2500, 'disabled')
    return parseBiographyResponse(content)
  }
}
