import { MemoryChunk } from './chunking'

export interface VectorRecord extends MemoryChunk {
  vector: number[]
}

export interface SearchResult {
  chunk: MemoryChunk
  score: number
}

export interface VectorStore {
  load(personId: string): Promise<void>
  save(personId: string, records: VectorRecord[]): Promise<void>
  search(queryVector: number[], topK: number): SearchResult[]
  size(): number
  clear(): void
  list(): MemoryChunk[]
  listRecords(): VectorRecord[]
}

function isValidVector(vector: unknown): vector is number[] {
  return Array.isArray(vector) && vector.length > 0 && vector.every(value =>
    typeof value === 'number' && Number.isFinite(value)
  )
}

function isValidRecord(record: unknown): record is VectorRecord {
  if (!record || typeof record !== 'object') return false
  const candidate = record as Partial<VectorRecord>
  return typeof candidate.id === 'string' &&
    typeof candidate.text === 'string' &&
    typeof candidate.startTimestamp === 'string' &&
    typeof candidate.endTimestamp === 'string' &&
    Array.isArray(candidate.senderNames) &&
    Array.isArray(candidate.messageIds) &&
    isValidVector(candidate.vector)
}

function cloneRecord(record: VectorRecord): VectorRecord {
  return {
    ...record,
    senderNames: [...record.senderNames],
    messageIds: [...record.messageIds],
    vector: [...record.vector]
  }
}

function dot(a: number[], b: number[]): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

function magnitude(v: number[]): number {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  return Math.sqrt(s)
}

function cosine(a: number[], b: number[]): number {
  const denom = magnitude(a) * magnitude(b)
  if (denom === 0) return 0
  return dot(a, b) / denom
}

async function vectorsFile(personId: string): Promise<string> {
  const base = await window.electronAPI.getAppDataPath()
  return `${base}/vectors/${personId}.json`
}

export class JsonVectorStore implements VectorStore {
  private records: VectorRecord[] = []
  private magnitudes: number[] = []

  async load(personId: string): Promise<void> {
    const path = await vectorsFile(personId)
    const raw = await window.electronAPI.readJson(path)
    if (!raw) {
      this.records = []
      this.magnitudes = []
      return
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) throw new Error('向量索引不是数组')
      // 旧版本可能写入缺失 vector 的记录；忽略损坏项，增量更新会重新生成。
      this.records = parsed.filter(isValidRecord).map(cloneRecord)
      this.magnitudes = this.records.map(r => magnitude(r.vector))
    } catch {
      this.records = []
      this.magnitudes = []
    }
  }

  async save(personId: string, records: VectorRecord[]): Promise<void> {
    if (!records.every(isValidRecord)) {
      throw new Error('拒绝保存缺失或无效向量的索引')
    }
    const path = await vectorsFile(personId)
    const snapshots = records.map(cloneRecord)
    await window.electronAPI.saveJson(path, JSON.stringify(snapshots))
    this.records = snapshots
    this.magnitudes = snapshots.map(r => magnitude(r.vector))
  }

  search(queryVector: number[], topK: number): SearchResult[] {
    if (this.records.length === 0) return []
    const qMag = magnitude(queryVector)
    if (qMag === 0) return []

    const scored: SearchResult[] = []
    for (let i = 0; i < this.records.length; i++) {
      const r = this.records[i]
      const denom = qMag * this.magnitudes[i]
      const score = denom === 0 ? 0 : dot(queryVector, r.vector) / denom
      scored.push({
        chunk: {
          id: r.id,
          text: r.text,
          startTimestamp: r.startTimestamp,
          endTimestamp: r.endTimestamp,
          senderNames: r.senderNames,
          messageIds: r.messageIds
        },
        score
      })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, topK)
  }

  size(): number {
    return this.records.length
  }

  listRecords(): VectorRecord[] {
    return this.records.map(cloneRecord)
  }

  list(): MemoryChunk[] {
    return this.records.map(r => ({
      id: r.id,
      text: r.text,
      startTimestamp: r.startTimestamp,
      endTimestamp: r.endTimestamp,
      senderNames: r.senderNames,
      messageIds: r.messageIds
    }))
  }

  clear(): void {
    this.records = []
    this.magnitudes = []
  }
}

export const vectorStore: VectorStore = new JsonVectorStore()
export { cosine, magnitude }
