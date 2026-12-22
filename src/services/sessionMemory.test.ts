import { afterEach, describe, expect, it, vi } from 'vitest'
import { AliyunConfig, ConversationMessage, DigitalPerson } from '../types'
import { buildSessionContext, resetSessionMemory, SessionMemoryService } from './sessionMemory'

const config: AliyunConfig = {
  apiKey: 'synthetic-aliyun-key',
  endpoint: 'https://dashscope.example.com/v1',
  chatModel: 'qwen-plus-latest',
  embeddingModel: 'qwen3.7-text-embedding'
}

const person: DigitalPerson = {
  id: 'synthetic-person', name: '小林', userName: '小周', chatHistory: [],
  styleDescription: '', createdAt: new Date(0).toISOString(), sourceFile: 'synthetic-test'
}

function messages(count: number): ConversationMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index + 1}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: index === 0 ? '我健身三年了' : `第 ${index + 1} 条消息`,
    timestamp: `2026-12-22T04:${String(index).padStart(2, '0')}:00.000Z`
  }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('current session memory', () => {
  it('keeps short conversations entirely in recent context without another API call', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const context = messages(8)

    await expect(SessionMemoryService.prepare(person, context, config)).resolves.toBe(person)
    expect(buildSessionContext(person, context).recentContext).toHaveLength(8)
    expect(buildSessionContext(person, context).summary).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('summarizes older messages and retains the user first-person fact', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '用户小周从 2026 年 12 月 22 日起明确说自己健身三年。' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await SessionMemoryService.prepare(person, messages(40), config)
    expect(result).toMatchObject({
      sessionSummary: '用户小周从 2026 年 12 月 22 日起明确说自己健身三年。',
      sessionSummaryThroughId: 'm20'
    })
    expect(result.sessionSummaryUpdatedAt).toBeTruthy()
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.model).toBe('qwen-plus-latest')
    expect(body.messages[0].content).toContain('用户消息中的“我”指用户本人')
    expect(body.messages[1].content).toContain('用户（小周）: 我健身三年了')
    expect(body.messages[1].content).not.toContain('第 21 条消息')
  })

  it('fills the gap between the summary and recent twenty messages with original text', () => {
    const context = messages(42)
    const summarizedPerson: DigitalPerson = {
      ...person,
      sessionSummary: '用户健身三年。',
      sessionSummaryThroughId: 'm20'
    }
    const session = buildSessionContext(summarizedPerson, context)

    expect(session.summary).toBe('用户健身三年。')
    expect(session.pendingTranscript).toContain('第 21 条消息')
    expect(session.pendingTranscript).toContain('第 22 条消息')
    expect(session.pendingTranscript).not.toContain('第 23 条消息')
    expect(session.recentContext[0].id).toBe('m23')
    expect(session.recentContext).toHaveLength(20)
  })

  it('does not use a stale summary after its anchor disappears', () => {
    const session = buildSessionContext({
      ...person, sessionSummary: '旧会话内容', sessionSummaryThroughId: 'missing'
    }, messages(8))
    expect(session.summary).toBe('')
    expect(session.recentContext).toHaveLength(8)
  })

  it('clears only rolling session fields when starting a new topic', () => {
    const learnedPerson: DigitalPerson = {
      ...person,
      userPersona: '用户健身三年',
      sessionSummary: '旧会话摘要',
      sessionSummaryThroughId: 'm20',
      sessionSummaryUpdatedAt: '2026-12-22T04:00:00.000Z'
    }
    const reset = resetSessionMemory(learnedPerson)

    expect(reset.userPersona).toBe('用户健身三年')
    expect(reset.sessionSummary).toBeUndefined()
    expect(reset.sessionSummaryThroughId).toBeUndefined()
    expect(reset.sessionSummaryUpdatedAt).toBeUndefined()
    expect(learnedPerson.sessionSummary).toBe('旧会话摘要')
  })

  it('falls back to original context when summary generation fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    const context = messages(40)

    await expect(SessionMemoryService.prepare(person, context, config)).resolves.toBe(person)
    expect(buildSessionContext(person, context).pendingTranscript).toContain('我健身三年了')
    expect(buildSessionContext(person, context).recentContext[0].id).toBe('m21')
  })
})
