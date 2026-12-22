import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiConfig, ConversationMessage, DigitalPerson } from '../types'
import { AutomaticUserMemoryService } from './automaticUserMemory'
import { BiographyService } from './biography'
import { UserPersonaService } from './userPersona'

const config: ApiConfig = {
  id: 'deepseek', name: 'DeepSeek', apiUrl: 'https://llm.example.com/v1',
  apiKey: 'synthetic-key', model: 'deepseek-flash', isActive: true
}

const person: DigitalPerson = {
  id: 'synthetic-person', name: '小林', userName: '小周', chatHistory: [],
  styleDescription: '', createdAt: new Date(0).toISOString(), sourceFile: 'synthetic-test',
  userPersona: '【爱好】\n- [2026-01-01] 喜欢徒步',
  userPersonaStatus: 'ready',
  userPersonaUpdatedAt: '2026-01-01T00:00:00.000Z',
  personaBio: '小林性格随和。',
  userBio: '小周喜欢徒步。',
  currentState: '两人保持联系。',
  bioStatus: 'ready',
  bioUpdatedAt: '2026-01-01T00:00:00.000Z'
}

function messages(count: number): ConversationMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index + 1}`,
    role: 'user',
    content: index === 0 ? '我健身三年了' : `第 ${index + 1} 条消息`,
    timestamp: `2026-12-22T04:${String(index).padStart(2, '0')}:00.000Z`
  }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('automatic user memory', () => {
  it('waits for a full batch and an analysis key', async () => {
    const learn = vi.spyOn(UserPersonaService, 'learnFromConversations')
    await expect(AutomaticUserMemoryService.prepare(person, messages(19), config)).resolves.toBe(person)
    await expect(AutomaticUserMemoryService.prepare(person, messages(20), undefined)).resolves.toBe(person)
    expect(learn).not.toHaveBeenCalled()
  })

  it('updates stable user facts and synchronizes only the user biography', async () => {
    const nextProfile = '【爱好】\n- [2026-01-01] 喜欢徒步\n- [2026-12-22] 自述当时已健身三年'
    const learn = vi.spyOn(UserPersonaService, 'learnFromConversations').mockResolvedValue(nextProfile)
    const biography = vi.spyOn(BiographyService, 'generate').mockResolvedValue({
      personaBio: '不应覆盖数字人小传',
      userBio: '小周喜欢徒步，有多年健身经历。',
      currentState: '不应覆盖当前状态'
    })

    const result = await AutomaticUserMemoryService.prepare(person, messages(20), config)
    expect(result).toMatchObject({
      userPersona: nextProfile,
      userPersonaLearnedThroughId: 'm20',
      userPersonaStatus: 'ready',
      userBio: '小周喜欢徒步，有多年健身经历。',
      personaBio: '小林性格随和。',
      currentState: '两人保持联系。',
      bioStatus: 'ready'
    })
    expect(result.userPersonaUpdatedAt).not.toBe(person.userPersonaUpdatedAt)
    expect(learn).toHaveBeenCalledTimes(1)
    expect(biography).toHaveBeenCalledTimes(1)
    expect(biography.mock.calls[0][0].userPersona).toBe(nextProfile)
  })

  it('advances the learning position without rewriting biography when nothing changed', async () => {
    vi.spyOn(UserPersonaService, 'learnFromConversations').mockResolvedValue(`${person.userPersona}\n`)
    const biography = vi.spyOn(BiographyService, 'generate')

    const result = await AutomaticUserMemoryService.prepare(person, messages(20), config)
    expect(result.userPersona).toBe(person.userPersona)
    expect(result.userPersonaLearnedThroughId).toBe('m20')
    expect(result.userPersonaUpdatedAt).toBe(person.userPersonaUpdatedAt)
    expect(result.bioUpdatedAt).toBe(person.bioUpdatedAt)
    expect(biography).not.toHaveBeenCalled()
  })

  it('never clears an existing profile when the model reports no new facts', async () => {
    vi.spyOn(UserPersonaService, 'learnFromConversations').mockResolvedValue('无新事实')
    const biography = vi.spyOn(BiographyService, 'generate')

    const result = await AutomaticUserMemoryService.prepare(person, messages(20), config)
    expect(result.userPersona).toBe(person.userPersona)
    expect(result.userPersonaLearnedThroughId).toBe('m20')
    expect(biography).not.toHaveBeenCalled()
  })

  it('does not process the same batch twice', async () => {
    const learn = vi.spyOn(UserPersonaService, 'learnFromConversations')
    const learnedPerson = { ...person, userPersonaLearnedThroughId: 'm20' }
    await expect(AutomaticUserMemoryService.prepare(learnedPerson, messages(21), config)).resolves.toBe(learnedPerson)
    expect(learn).not.toHaveBeenCalled()
  })

  it('keeps the detailed profile and falls back when biography synchronization fails', async () => {
    vi.spyOn(UserPersonaService, 'learnFromConversations').mockResolvedValue('【爱好】\n- [2026-12-22] 自述当时已健身三年')
    vi.spyOn(BiographyService, 'generate').mockRejectedValue(new Error('synthetic failure'))

    const result = await AutomaticUserMemoryService.prepare(person, messages(20), config)
    expect(result.userPersona).toContain('健身三年')
    expect(result.userPersonaLearnedThroughId).toBe('m20')
    expect(result.userBio).toBe(person.userBio)
    expect(result.bioStatus).toBe('pending')
    expect(result.bioError).toContain('手动重新生成')
  })

  it('does not block chat when incremental learning fails', async () => {
    vi.spyOn(UserPersonaService, 'learnFromConversations').mockRejectedValue(new Error('synthetic failure'))
    await expect(AutomaticUserMemoryService.prepare(person, messages(20), config)).resolves.toBe(person)
  })

  it('flushes only the unlearned tail when closing, including a partial batch', async () => {
    const learnedPerson = { ...person, userPersonaLearnedThroughId: 'm20' }
    const learn = vi.spyOn(UserPersonaService, 'learnFromConversations').mockResolvedValue(person.userPersona!)

    const result = await AutomaticUserMemoryService.prepare(
      learnedPerson,
      messages(22),
      config,
      { force: true, throwOnError: true }
    )
    expect(learn).toHaveBeenCalledTimes(1)
    expect(learn.mock.calls[0][3].map(message => message.id)).toEqual(['m21', 'm22'])
    expect(result.userPersonaLearnedThroughId).toBe('m22')

    await AutomaticUserMemoryService.prepare(learnedPerson, messages(20), config, { force: true })
    expect(learn).toHaveBeenCalledTimes(1)
  })

  it('reports close-time learning failures so the dialog can offer a retry', async () => {
    vi.spyOn(UserPersonaService, 'learnFromConversations').mockRejectedValue(new Error('synthetic close failure'))
    await expect(AutomaticUserMemoryService.prepare(
      person,
      messages(3),
      config,
      { force: true, throwOnError: true }
    )).rejects.toThrow('synthetic close failure')
  })

  it('requires source dates and correct first-person ownership when learning', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '【爱好】\n- [2026-12-22] 自述当时已健身三年' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    await UserPersonaService.learnFromConversations('小周', '小林', '', messages(1), config)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.messages[0].content).toContain('用户消息中的“我”指 小周 本人')
    expect(body.messages[0].content).toContain('自述当时已健身三年')
    expect(body.messages[0].content).toContain('不得在以后自动增加年数')
    expect(body.messages[0].content).toContain('没有值得加入或更正的稳定事实')
    expect(body.messages[1].content).toContain('[2026-12-22] 小周: 我健身三年了')
  })
})
