import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiConfig, DigitalPerson } from '../types'
import { BiographyService, formatBiography, parseBiographyText } from './biography'

const config: ApiConfig = {
  id: 'test', name: 'Test', apiUrl: 'https://llm.example.com/v1',
  apiKey: 'synthetic-key', model: 'test-model', isActive: true
}

const person: DigitalPerson = {
  id: 'synthetic-person', name: '小林', userName: '小周', chatHistory: [],
  styleDescription: '', createdAt: new Date(0).toISOString(), sourceFile: 'synthetic-test',
  factsProfile: '【核心档案】\n- [2026-01-01] 养了一只叫多多的布偶猫',
  userPersona: '【爱好】\n- [2026-01-01] 喜欢徒步'
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('character biography', () => {
  it('generates compact biographies and current state in one request', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 22, 11, 20))
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '```json\n{"personaBio":"小林性格随和，养着多多。","userBio":"小周喜欢徒步。","currentState":"两人保持联系。"}\n```' } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(BiographyService.generate(person, config)).resolves.toEqual({
      personaBio: '小林性格随和，养着多多。',
      userBio: '小周喜欢徒步。',
      currentState: '两人保持联系。'
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.messages[0].content).toContain('剧本式人物小传')
    expect(body.messages[0].content).toContain('已经过期的安排')
    expect(body.messages[1].content).toContain('2026-12-22 11:20')
    expect(body.messages[1].content).toContain('养了一只叫多多的布偶猫')
    expect(body.messages[1].content).toContain('喜欢徒步')
  })

  it('resolves relative plans from their source date and drops unresolved current-state sentences', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 22, 12, 0))
    const datedPerson: DigitalPerson = {
      ...person,
      factsProfile: '【重要事件】\n- [2025-03-01] 说明年准备出国'
    }
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({
        personaBio: '小林性格随和。',
        userBio: '小周喜欢徒步。',
        currentState: '小林正在准备明年出国。两人目前保持联系。'
      }) } }] })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(BiographyService.generate(datedPerson, config)).resolves.toEqual({
      personaBio: '小林性格随和。',
      userBio: '小周喜欢徒步。',
      currentState: '两人目前保持联系。'
    })

    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.messages[0].content).toContain('以该记录日期为锚点')
    expect(body.messages[0].content).toContain('目标是 2026 年')
    expect(body.messages[0].content).toContain('也不能擅自改成 2027 年')
    expect(body.messages[1].content).toContain('2026-12-22 12:00')
    expect(body.messages[1].content).toContain('[2025-03-01] 说明年准备出国')
  })

  it('formats the three sections for display', () => {
    expect(formatBiography({
      personaBio: '人物内容', userBio: '用户内容', currentState: '当前内容'
    })).toBe('【人物小传】\n人物内容\n\n【用户小传】\n用户内容\n\n【当前状态】\n当前内容')
  })

  it('parses manually edited sections without mixing their content', () => {
    const edited = '【用户小传】\r\n小周喜欢徒步。\r\n\r\n【人物小传】\r\n小林性格随和。\r\n喜欢露营。\r\n\r\n【当前状态】\r\n两人保持联系。'
    expect(parseBiographyText(edited)).toEqual({
      personaBio: '小林性格随和。\n喜欢露营。',
      userBio: '小周喜欢徒步。',
      currentState: '两人保持联系。'
    })
    expect(formatBiography(parseBiographyText('【人物小传】\n手动修改的小传'))).toBe('【人物小传】\n手动修改的小传')
  })

  it('treats heading-free manual text as the persona biography', () => {
    expect(parseBiographyText('只有一段手动填写的小传')).toEqual({
      personaBio: '只有一段手动填写的小传', userBio: '', currentState: ''
    })
  })

  it('requires an existing detailed profile without changing source data', async () => {
    const emptyPerson = { ...person, factsProfile: '', userPersona: '' }
    await expect(BiographyService.generate(emptyPerson, config)).rejects.toThrow('请先生成事实档案')
    expect(emptyPerson.chatHistory).toBe(person.chatHistory)
  })
})
