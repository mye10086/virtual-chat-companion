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
      this.records = JSON.parse(raw)
      this.magnitudes = this.records.map(r => magnitude(r.vector))
    } catch {
      this.records = []
      this.magnitudes = []
    }
  }

  async save(personId: string, records: VectorRecord[]): Promise<void> {
    const path = await vectorsFile(personId)
    await window.electronAPI.saveJson(path, JSON.stringify(records))
    this.records = records
    this.magnitudes = records.map(r => magnitude(r.vector))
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
