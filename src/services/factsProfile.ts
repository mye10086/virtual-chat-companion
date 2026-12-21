import {
  ChatMessage,
  FactConfidence,
  FactSource,
  FactStatus,
  FactTier,
  FactsExtractionResult,
  StructuredFact
} from '../types'

const VALID_TIERS = new Set<FactTier>(['core', 'timeline', 'low_confidence'])
const VALID_STATUSES = new Set<FactStatus>(['current', 'historical', 'uncertain'])
const VALID_CONFIDENCES = new Set<FactConfidence>(['high', 'medium', 'low'])
const TARGET_SUBJECTS = new Set(['target', 'person', 'self'])

function text(value: unknown, maxLength = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function sourceIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(new Set(value.filter((id): id is string => typeof id === 'string' && !!id.trim()).map(id => id.trim())))
}

function earliestDate(sources: FactSource[]): string | undefined {
  const dates = sources.map(source => source.timestamp.slice(0, 10)).filter(Boolean).sort()
  return dates[0]
}

function stripPersonPrefix(value: string, personName?: string): string {
  const name = personName?.trim()
  if (!name) return value
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return value.replace(new RegExp(`^${escaped}(?:\\s*\\+)?\\s*[:：，,]?\\s*`, 'iu'), '').trim()
}

function normalizeFact(raw: unknown, index: number, sources: Map<string, FactSource>, personName?: string): StructuredFact | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const subject = text(item.subject, 30).toLowerCase()
  if (subject && !TARGET_SUBJECTS.has(subject)) return null

  const fact = stripPersonPrefix(text(item.fact), personName)
  if (!fact) return null
  const evidenceIds = sourceIds(item.sourceMessageIds).filter(id => sources.has(id))
  if (evidenceIds.length === 0) return null

  let confidence = VALID_CONFIDENCES.has(item.confidence as FactConfidence)
    ? item.confidence as FactConfidence
    : 'medium'
  let status = VALID_STATUSES.has(item.status as FactStatus)
    ? item.status as FactStatus
    : 'current'
  let tier = VALID_TIERS.has(item.tier as FactTier)
    ? item.tier as FactTier
    : 'timeline'
  if (confidence === 'low' || status === 'uncertain') tier = 'low_confidence'
  if (tier === 'core' && status === 'historical') tier = 'timeline'
  if (tier === 'low_confidence') {
    confidence = 'low'
    status = 'uncertain'
  }

  const evidence = evidenceIds.map(id => sources.get(id)!)
  const timeStart = text(item.timeStart, 30) || earliestDate(evidence)
  const timeEnd = text(item.timeEnd, 30) || undefined

  return {
    id: `fact-${index + 1}`,
    category: text(item.category, 30) || '其他',
    entity: text(item.entity, 80) || undefined,
    aspect: text(item.aspect, 60) || undefined,
    fact,
    context: text(item.context, 400) || undefined,
    timeStart,
    timeEnd,
    tier,
    status,
    confidence,
    sourceMessageIds: evidenceIds
  }
}

function parseJson(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(trimmed)
  } catch {}
  const objectStart = trimmed.indexOf('{')
  const objectEnd = trimmed.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) {
    return JSON.parse(trimmed.slice(objectStart, objectEnd + 1))
  }
  const arrayStart = trimmed.indexOf('[')
  const arrayEnd = trimmed.lastIndexOf(']')
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    return JSON.parse(trimmed.slice(arrayStart, arrayEnd + 1))
  }
  return null
}

export function sourceMapForMessages(messages: ChatMessage[]): Map<string, FactSource> {
  return new Map(messages.map(message => [message.id, {
    messageId: message.id,
    timestamp: message.timestamp,
    senderName: message.senderName,
    content: message.content
  }]))
}

export function mergeSourceMaps(...maps: Array<Map<string, FactSource>>): Map<string, FactSource> {
  const merged = new Map<string, FactSource>()
  for (const sources of maps) {
    for (const [id, source] of sources) merged.set(id, source)
  }
  return merged
}

export function parseFactsResponse(raw: string, sources: Map<string, FactSource>, personName?: string): StructuredFact[] {
  try {
    const parsed = parseJson(raw) as { facts?: unknown } | unknown[] | null
    const list = Array.isArray(parsed) ? parsed : parsed?.facts
    if (!Array.isArray(list)) return []
    return list.map((item, index) => normalizeFact(item, index, sources, personName))
      .filter((fact): fact is StructuredFact => !!fact)
  } catch {
    return []
  }
}

function timeRange(fact: StructuredFact): string {
  if (fact.timeStart && fact.timeEnd && fact.timeEnd !== fact.timeStart) return `${fact.timeStart} ~ ${fact.timeEnd}`
  return fact.timeStart || '时间未知'
}

export function deduplicateFacts(facts: StructuredFact[]): StructuredFact[] {
  const merged = new Map<string, StructuredFact>()
  for (const fact of facts) {
    const key = `${fact.category}|${fact.entity || ''}|${fact.fact.replace(/\s+/g, '').toLowerCase()}`
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, { ...fact, sourceMessageIds: [...fact.sourceMessageIds] })
      continue
    }
    existing.sourceMessageIds = Array.from(new Set([...existing.sourceMessageIds, ...fact.sourceMessageIds]))
    const dates = [existing.timeStart, existing.timeEnd, fact.timeStart, fact.timeEnd]
      .filter((date): date is string => !!date).sort()
    existing.timeStart = dates[0]
    existing.timeEnd = dates.length > 1 && dates[dates.length - 1] !== dates[0] ? dates[dates.length - 1] : undefined
    if ((fact.context?.length || 0) > (existing.context?.length || 0)) existing.context = fact.context
    if (existing.confidence === 'low' && fact.confidence !== 'low') {
      existing.confidence = fact.confidence
      existing.status = fact.status
      existing.tier = fact.tier
    }
  }
  const tierOrder: Record<FactTier, number> = { core: 0, timeline: 1, low_confidence: 2 }
  return Array.from(merged.values()).sort((a, b) =>
    tierOrder[a.tier] - tierOrder[b.tier] ||
    a.category.localeCompare(b.category, 'zh-CN') ||
    (a.entity || '').localeCompare(b.entity || '', 'zh-CN') ||
    (a.timeStart || '').localeCompare(b.timeStart || '')
  ).map((fact, index) => ({ ...fact, id: `fact-${index + 1}` }))
}

function renderCore(facts: StructuredFact[]): string {
  const groups = new Map<string, StructuredFact[]>()
  for (const fact of facts) {
    const group = groups.get(fact.category) || []
    group.push(fact)
    groups.set(fact.category, group)
  }
  return Array.from(groups.entries()).map(([category, items]) => {
    const lines = items.map(fact => {
      const context = fact.context ? `\n  上下文：${fact.context}` : ''
      return `- ${fact.fact}（${timeRange(fact)}）${context}`
    })
    return `【${category}】\n${lines.join('\n')}`
  }).join('\n\n')
}

function renderTimeline(facts: StructuredFact[]): string {
  const groups = new Map<string, StructuredFact[]>()
  for (const fact of facts) {
    const key = `${fact.category}${fact.entity ? `｜${fact.entity}` : ''}`
    const group = groups.get(key) || []
    group.push(fact)
    groups.set(key, group)
  }
  return Array.from(groups.entries()).map(([group, items]) => {
    const lines = items.map(fact => {
      const context = fact.context ? `\n  上下文：${fact.context}` : ''
      const historical = fact.status === 'historical' ? '（历史状态）' : ''
      return `- [${timeRange(fact)}] ${fact.fact}${historical}${context}`
    })
    return `【${group}】\n${lines.join('\n')}`
  }).join('\n\n')
}

export function renderFactsProfile(facts: StructuredFact[]): string {
  const reliable = facts.filter(fact => fact.tier !== 'low_confidence')
  const sections: string[] = []
  const core = reliable.filter(fact => fact.tier === 'core')
  const timeline = reliable.filter(fact => fact.tier === 'timeline')
  if (core.length > 0) sections.push(`【核心档案】\n\n${renderCore(core)}`)
  if (timeline.length > 0) sections.push(`【实体与事件时间线】\n\n${renderTimeline(timeline)}`)
  return sections.join('\n\n')
}

function compressCoreFacts(facts: StructuredFact[]): StructuredFact[] {
  const result = facts.filter(fact => fact.tier !== 'core' || !fact.aspect)
  const groups = new Map<string, StructuredFact[]>()
  for (const fact of facts.filter(item => item.tier === 'core' && item.aspect)) {
    const key = `${fact.category}|${fact.entity || ''}|${fact.aspect}`
    const group = groups.get(key) || []
    group.push(fact)
    groups.set(key, group)
  }

  const confidenceRank: Record<FactConfidence, number> = { high: 3, medium: 2, low: 1 }
  for (const group of groups.values()) {
    if (group.length === 1) {
      result.push(group[0])
      continue
    }
    const ranked = [...group].sort((a, b) =>
      confidenceRank[b.confidence] - confidenceRank[a.confidence] ||
      a.fact.length - b.fact.length ||
      (b.timeStart || '').localeCompare(a.timeStart || '')
    )
    const chosen = ranked[0]
    const selected = { ...chosen, sourceMessageIds: [...chosen.sourceMessageIds] }
    for (const fact of group) {
      selected.sourceMessageIds = Array.from(new Set([...selected.sourceMessageIds, ...fact.sourceMessageIds]))
      if (!selected.context && fact.context) selected.context = fact.context
      if (fact !== chosen) result.push({ ...fact, tier: 'timeline' })
    }
    const dates = group.flatMap(fact => [fact.timeStart, fact.timeEnd])
      .filter((date): date is string => !!date).sort()
    selected.timeStart = dates[0]
    selected.timeEnd = dates.length > 1 && dates[dates.length - 1] !== dates[0] ? dates[dates.length - 1] : undefined
    result.push(selected)
  }
  return result
}

export function createFactsResult(facts: StructuredFact[], availableSources: Map<string, FactSource>): FactsExtractionResult {
  const normalized = deduplicateFacts(compressCoreFacts(deduplicateFacts(facts)))
  const usedIds = new Set(normalized.flatMap(fact => fact.sourceMessageIds))
  const sources: Record<string, FactSource> = {}
  for (const id of usedIds) {
    const source = availableSources.get(id)
    if (source) sources[id] = source
  }
  return {
    profile: renderFactsProfile(normalized),
    data: {
      version: 1,
      generatedAt: new Date().toISOString(),
      facts: normalized,
      sources
    }
  }
}
