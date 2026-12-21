import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiConfig, ChatMessage, StructuredFact } from '../types'
import { FactsService } from './facts'
import { createFactsResult, parseFactsResponse, sourceMapForMessages } from './factsProfile'

const config: ApiConfig = {
  id: 'test', name: 'Test', apiUrl: 'https://llm.example.com/v1', apiKey: 'synthetic-key', model: 'test-model', isActive: true
}

function message(id: string, senderName: string, content: string, timestamp: string): ChatMessage {
  return { id, senderName, content, timestamp, isImage: false, isEmoji: false }
}

function completion(facts: unknown[]) {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({ facts }) } }] })
  } as Response
}

function rawFact(overrides: Record<string, unknown> = {}) {
  return {
    subject: 'target', category: '宠物', entity: '多多', fact: '多多是一只布偶猫',
    context: '聊到家里的猫', timeStart: '2026-01-01', timeEnd: null,
    tier: 'core', status: 'current', confidence: 'high', sourceMessageIds: ['m1'],
    ...overrides
  }
}

function structuredFact(overrides: Partial<StructuredFact> = {}): StructuredFact {
  return {
    id: 'fact-1', category: '宠物', entity: '多多', fact: '多多是一只布偶猫',
    context: '聊到家里的猫', timeStart: '2026-01-01', tier: 'core', status: 'current',
    confidence: 'high', sourceMessageIds: ['m1'], ...overrides
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('structured facts profile', () => {
  it('keeps evidence, rejects other-person facts, and quarantines uncertainty', () => {
    const messages = [
      message('m1', '小林', '我家多多是布偶猫', '2026-01-01T08:00:00.000Z'),
      message('m2', '我', '我明天要码字', '2026-01-02T08:00:00.000Z'),
      message('m3', '小林', '我可能住在常州', '2026-01-03T08:00:00.000Z')
    ]
    const sources = sourceMapForMessages(messages)
    const parsed = parseFactsResponse(JSON.stringify({ facts: [
      rawFact(),
      rawFact({ subject: 'other', fact: '对方明天要码字', sourceMessageIds: ['m2'] }),
      rawFact({ category: '居住', entity: '居住', fact: '可能住在常州', status: 'uncertain', confidence: 'low', sourceMessageIds: ['m3'] }),
      rawFact({ fact: '没有证据的结论', sourceMessageIds: ['missing'] })
    ] }), sources)

    expect(parsed).toHaveLength(2)
    const result = createFactsResult(parsed, sources)
    expect(result.profile).toContain('多多是一只布偶猫')
    expect(result.profile).not.toContain('可能住在常州')
    expect(result.profile).not.toContain('对方明天要码字')
    expect(result.data?.facts.find(fact => fact.tier === 'low_confidence')?.fact).toBe('可能住在常州')
    expect(result.data?.sources.m1.content).toBe('我家多多是布偶猫')
    expect(result.data?.sources.m2).toBeUndefined()
  })

  it('deduplicates identical facts while preserving time range and all evidence', () => {
    const messages = [
      message('m1', '小林', '多多是布偶猫', '2026-01-01T08:00:00.000Z'),
      message('m2', '小林', '多多越养越黑', '2026-02-01T08:00:00.000Z')
    ]
    const result = createFactsResult([
      structuredFact(),
      structuredFact({ timeStart: '2026-02-01', sourceMessageIds: ['m2'] })
    ], sourceMapForMessages(messages))

    expect(result.data?.facts).toHaveLength(1)
    expect(result.data?.facts[0].sourceMessageIds).toEqual(['m1', 'm2'])
    expect(result.data?.facts[0].timeStart).toBe('2026-01-01')
    expect(result.data?.facts[0].timeEnd).toBe('2026-02-01')
    expect(Object.keys(result.data?.sources || {})).toEqual(['m1', 'm2'])
  })

  it('cleans repeated nickname prefixes from facts', () => {
    const sources = sourceMapForMessages([
      message('m1', 'GKL生子有风险', '我家多多是布偶猫', '2026-01-01T08:00:00.000Z')
    ])
    const parsed = parseFactsResponse(JSON.stringify({ facts: [
      rawFact({ fact: 'GKL生子有风险+多多是一只布偶猫' })
    ] }), sources, 'GKL生子有风险')
    expect(parsed[0].fact).toBe('多多是一只布偶猫')
  })

  it('keeps one current core fact per aspect and moves repeated details to timeline', () => {
    const messages = [
      message('m1', '小林', '我对象给我买了礼物', '2026-01-01T08:00:00.000Z'),
      message('m2', '小林', '我对象约我出去', '2026-02-01T08:00:00.000Z')
    ]
    const result = createFactsResult([
      structuredFact({ category: '感情', entity: '对象', aspect: '关系状态', fact: '有对象' }),
      structuredFact({ category: '感情', entity: '对象', aspect: '关系状态', fact: '有对象且对象会约其外出', timeStart: '2026-02-01', sourceMessageIds: ['m2'] })
    ], sourceMapForMessages(messages))

    expect(result.data?.facts.filter(fact => fact.tier === 'core')).toHaveLength(1)
    expect(result.data?.facts.find(fact => fact.tier === 'core')?.fact).toBe('有对象')
    expect(result.data?.facts.filter(fact => fact.tier === 'timeline')).toHaveLength(1)
    expect(result.data?.sources.m2.content).toBe('我对象约我出去')
  })

  it('sends both identities and original evidence to the final review', async () => {
    const history = [message('m1', 'GKL生子有风险', '我家多多是布偶猫', '2026-01-01T08:00:00.000Z')]
    const fetchMock = vi.fn().mockResolvedValue(completion([rawFact()]))
    vi.stubGlobal('fetch', fetchMock)

    const stages: Array<string | undefined> = []
    const result = await FactsService.extract(
      'GKL生子有风险', history, config,
      (progress) => stages.push(progress.stage),
      undefined, 'fast', '维生素COLA'
    )
    expect(stages).toEqual(['batches', 'review'])
    expect(result.profile).toContain('【核心档案】')
    expect(result.profile).toContain('多多是一只布偶猫')
    expect(result.data?.sources.m1.senderName).toBe('GKL生子有风险')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const reviewRequest = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(reviewRequest.messages[0].content).toContain('维生素COLA')
    expect(reviewRequest.messages[1].content).toContain('我家多多是布偶猫')
  })

  it('merges incremental facts without dropping previous evidence', async () => {
    const history = [
      message('m1', '小林', '我家多多是布偶猫', '2026-01-01T08:00:00.000Z'),
      message('m2', '小林', '我又养了一只金渐层', '2026-01-03T08:00:00.000Z')
    ]
    const previous = createFactsResult([structuredFact()], sourceMapForMessages(history))
    const newRawFact = rawFact({
      entity: '金渐层', fact: '2026 年又养了一只金渐层猫', context: '聊到新养的猫',
      timeStart: '2026-01-03', tier: 'timeline', sourceMessageIds: ['m2']
    })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completion([newRawFact]))
      .mockResolvedValueOnce(completion([rawFact(), newRawFact]))
    vi.stubGlobal('fetch', fetchMock)

    const result = await FactsService.extractIncremental(
      '小林', history, '2026-01-02T00:00:00.000Z', previous.profile, previous.data, config
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.profile).toContain('多多是一只布偶猫')
    expect(result.profile).toContain('金渐层')
    expect(result.data?.sources.m1.content).toBe('我家多多是布偶猫')
    expect(result.data?.sources.m2.content).toBe('我又养了一只金渐层')
  })

  it('rebuilds a legacy text profile before incremental updates', async () => {
    const history = [
      message('m1', '小林', '我家多多是布偶猫', '2026-01-01T08:00:00.000Z'),
      message('m2', '小林', '最近开始健身', '2026-01-03T08:00:00.000Z')
    ]
    const fetchMock = vi.fn().mockResolvedValue(completion([rawFact()]))
    vi.stubGlobal('fetch', fetchMock)

    const result = await FactsService.extractIncremental(
      '小林', history, '2026-01-02T00:00:00.000Z', '旧版纯文本档案', undefined, config
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.profile).toContain('【核心档案】')
    expect(result.data?.version).toBe(1)
    expect(result.data?.sources.m1.content).toBe('我家多多是布偶猫')
  })
})
