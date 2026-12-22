import { matchImageCategory } from './imageCategories'

export interface ImageSearchItem {
  index: number
  path: string
  context?: string
  visualDesc?: string
  timestamp?: string
}

const GENERIC_TERMS = new Set(['图片', '照片', '一张', '看看', '给我', '发来', '发张', '这张'])
const REQUEST_PREFIX = /^(?:(?:请|麻烦|能不能|可以|给我|让我|我想|我要|看看|看下|看一下|发张|发一张|发来|展示一下|你的|我的|你|我)\s*)+/

function requestTopic(query: string): string {
  const normalized = query.toLowerCase().trim()
  const topic = normalized.replace(REQUEST_PREFIX, '').trim()
  return topic || normalized
}

function queryTerms(query: string): string[] {
  const normalized = query.toLowerCase().trim()
  const words = normalized.split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean)
  const terms = new Set<string>()

  for (const word of words) {
    if (/^[a-z0-9]+$/.test(word) || word.length === 2) {
      terms.add(word)
      continue
    }
    if (word.length <= 4 && !GENERIC_TERMS.has(word)) terms.add(word)
    for (let index = 0; index < word.length - 1; index += 1) {
      const term = word.slice(index, index + 2)
      if (!GENERIC_TERMS.has(term)) terms.add(term)
    }
  }
  return [...terms]
}

function relevance(item: ImageSearchItem, query: string): number {
  const haystack = `${item.visualDesc || ''} ${item.context || ''}`.toLowerCase()
  const normalized = requestTopic(query)
  if (!haystack.trim() || !normalized || GENERIC_TERMS.has(normalized)) return 0
  if (haystack.includes(normalized)) return 1

  const queryCategory = matchImageCategory(normalized)
  if (queryCategory && matchImageCategory(item.visualDesc || '') === queryCategory) return 0.8

  const terms = queryTerms(normalized)
  if (terms.length === 0) return 0
  const matched = terms.filter(term => haystack.includes(term)).length
  return matched / terms.length
}

export function findImageByDescription<T extends ImageSearchItem>(
  catalog: T[],
  query: string,
  minimumScore = 0.34
): T | undefined {
  let best: { item: T; score: number } | undefined
  for (const item of catalog) {
    const score = relevance(item, query)
    if (score < minimumScore) continue
    const isNewer = best && score === best.score &&
      new Date(item.timestamp || 0).getTime() > new Date(best.item.timestamp || 0).getTime()
    if (!best || score > best.score || isNewer) best = { item, score }
  }
  return best?.item
}
