import { ChatMessage, AliyunConfig, DigitalPerson } from '../types'
import { AliyunService } from './aliyun'
import { buildChunks, MemoryChunk } from './chunking'
import { JsonVectorStore, VectorRecord } from './vectorStore'
import { concurrentExecute } from './concurrent'

const EMBED_BATCH_SIZE = 10
const EMBED_CONCURRENCY = 3

export interface RagProgress {
  current: number
  total: number
  stage: string
}

export class RagService {
  static async buildIndex(
    person: DigitalPerson,
    aliyunConfig: AliyunConfig,
    onProgress?: (p: RagProgress) => void,
    signal?: AbortSignal
  ): Promise<{ chunkCount: number; storedAt: string }> {
    if (signal?.aborted) throw new Error('已取消')

    onProgress?.({ current: 0, total: 0, stage: '正在切分聊天记录...' })
    const chunks = buildChunks(person.chatHistory)
    if (chunks.length === 0) {
      const store = new JsonVectorStore()
      await store.save(person.id, [])
      return { chunkCount: 0, storedAt: new Date().toISOString() }
    }

    const records: VectorRecord[] = []
    const total = chunks.length

    const embedBatches: { batch: typeof chunks; startIdx: number }[] = []
    for (let i = 0; i < chunks.length; i += EMBED_BATCH_SIZE) {
      embedBatches.push({ batch: chunks.slice(i, i + EMBED_BATCH_SIZE), startIdx: i })
    }

    const { errors } = await concurrentExecute(
      embedBatches,
      EMBED_CONCURRENCY,
      async ({ batch, startIdx }) => {
        const texts = batch.map(c => c.text)
        const vectors = await AliyunService.embed(aliyunConfig, texts, signal)
        for (let j = 0; j < batch.length; j++) {
          records.push({ ...batch[j], vector: vectors[j] })
        }
        return vectors
      },
      (completed) => {
        onProgress?.({ current: completed * EMBED_BATCH_SIZE, total, stage: `正在生成向量索引 ${completed * EMBED_BATCH_SIZE}/${total}` })
      },
      signal
    )

    if (errors.length > 0) console.error('[rag] embedding errors:', errors.map(e => e.message))
    onProgress?.({ current: total, total, stage: `保存索引中...` })
    const store = new JsonVectorStore()
    await store.save(person.id, records)
    return { chunkCount: records.length, storedAt: new Date().toISOString() }
  }

  static async buildIndexIncremental(
    person: DigitalPerson,
    aliyunConfig: AliyunConfig,
    onProgress?: (p: RagProgress) => void,
    signal?: AbortSignal
  ): Promise<{ chunkCount: number; storedAt: string; newCount: number }> {
    if (signal?.aborted) throw new Error('已取消')

    // Load existing
    const store = new JsonVectorStore()
    await store.load(person.id)
    const existingIds = new Set(store.list().flatMap(c => c.messageIds))

    // Build all chunks from full history
    onProgress?.({ current: 0, total: 0, stage: '正在检测新消息...' })
    const allChunks = buildChunks(person.chatHistory)
    const newChunks = allChunks.filter(c => c.messageIds.some(id => !existingIds.has(id)))

    if (newChunks.length === 0) {
      return { chunkCount: store.size(), storedAt: person.ragIndexedAt || new Date().toISOString(), newCount: 0 }
    }

    onProgress?.({ current: 0, total: newChunks.length, stage: `发现 ${newChunks.length} 个新片段` })

    const records: VectorRecord[] = []
    const total = newChunks.length

    const embedBatches: { batch: typeof newChunks; startIdx: number }[] = []
    for (let i = 0; i < newChunks.length; i += EMBED_BATCH_SIZE) {
      embedBatches.push({ batch: newChunks.slice(i, i + EMBED_BATCH_SIZE), startIdx: i })
    }

    const { errors } = await concurrentExecute(
      embedBatches,
      EMBED_CONCURRENCY,
      async ({ batch, startIdx }) => {
        const texts = batch.map(c => c.text)
        const vectors = await AliyunService.embed(aliyunConfig, texts, signal)
        for (let j = 0; j < batch.length; j++) {
          records.push({ ...batch[j], vector: vectors[j] })
        }
        return vectors
      },
      (completed) => {
        onProgress?.({ current: completed * EMBED_BATCH_SIZE, total, stage: `正在生成新向量 ${completed * EMBED_BATCH_SIZE}/${total}` })
      },
      signal
    )

    if (errors.length > 0) console.error('[rag] embedding errors:', errors.map(e => e.message))
    onProgress?.({ current: total, total, stage: `合并索引中...` })

    // Merge with existing
    const merged = [...store.list().map(c => {
      const existing = store.list().find(r => r.id === c.id)
      return existing ? { ...c, vector: (existing as any).vector } : c
    }), ...records]

    // Deduplicate by id
    const seen = new Set<string>()
    const deduped: VectorRecord[] = []
    for (const r of merged) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      deduped.push(r as VectorRecord)
    }

    await store.save(person.id, deduped)
    return { chunkCount: deduped.length, storedAt: new Date().toISOString(), newCount: newChunks.length }
  }

  static async retrieve(
    personId: string,
    queryText: string,
    aliyunConfig: AliyunConfig,
    topK: number = 8
  ): Promise<MemoryChunk[]> {
    if (!aliyunConfig?.apiKey?.trim()) return []
    const store = new JsonVectorStore()
    await store.load(personId)
    if (store.size() === 0) return []
    try {
      const [queryVector] = await AliyunService.embed(aliyunConfig, [queryText])
      const results = store.search(queryVector, topK)
      return results.filter(r => r.score >= 0.3).map(r => r.chunk)
    } catch (err) {
      console.error('RAG 检索失败:', err)
      return []
    }
  }

  static async listChunks(personId: string): Promise<MemoryChunk[]> {
    const store = new JsonVectorStore()
    await store.load(personId)
    return store.list()
  }

  static async searchPreview(
    personId: string,
    queryText: string,
    aliyunConfig: AliyunConfig,
    topK: number = 8
  ): Promise<Array<{ chunk: MemoryChunk; score: number }>> {
    if (!aliyunConfig?.apiKey?.trim() || !queryText.trim()) return []
    const store = new JsonVectorStore()
    await store.load(personId)
    if (store.size() === 0) return []
    const [queryVector] = await AliyunService.embed(aliyunConfig, [queryText])
    return store.search(queryVector, topK)
  }

  static formatChunksForPrompt(chunks: MemoryChunk[]): string {
    if (chunks.length === 0) return ''
    const lines: string[] = []
    chunks.forEach((c, i) => {
      const date = c.startTimestamp.slice(0, 10)
      lines.push(`【片段 ${i + 1}（${date}）】`)
      lines.push(c.text)
      lines.push('')
    })
    return lines.join('\n')
  }
}
