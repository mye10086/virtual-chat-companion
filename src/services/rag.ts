import { ChatMessage, AliyunConfig, DigitalPerson } from '../types'
import { AliyunService } from './aliyun'
import { buildChunks, MemoryChunk } from './chunking'
import { JsonVectorStore, VectorRecord } from './vectorStore'
import { concurrentExecute } from './concurrent'

const EMBED_BATCH_SIZE = 10
const EMBED_CONCURRENCY = 3

function isSameChunk(record: MemoryChunk, chunk: MemoryChunk): boolean {
  return record.text === chunk.text &&
    record.startTimestamp === chunk.startTimestamp &&
    record.endTimestamp === chunk.endTimestamp &&
    JSON.stringify(record.senderNames) === JSON.stringify(chunk.senderNames) &&
    JSON.stringify(record.messageIds) === JSON.stringify(chunk.messageIds)
}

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

    if (errors.length > 0) {
      if (signal?.aborted) throw new Error('已取消')
      throw new Error(`有 ${errors.length} 批向量生成失败，索引未保存：${errors[0].message}`)
    }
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

    const store = new JsonVectorStore()
    await store.load(person.id)
    const existingRecords = store.listRecords()
    const existingById = new Map(existingRecords.map(record => [record.id, record]))

    onProgress?.({ current: 0, total: 0, stage: '正在检测新消息...' })
    const allChunks = buildChunks(person.chatHistory)
    const allChunksById = new Map(allChunks.map(chunk => [chunk.id, chunk]))
    const changedChunks = allChunks.filter(chunk => {
      const existing = existingById.get(chunk.id)
      return !existing || !isSameChunk(existing, chunk)
    })
    const knownMessageIds = new Set(existingRecords.flatMap(record => record.messageIds))
    const affectedMessageIds = new Set(changedChunks.flatMap(chunk =>
      chunk.messageIds.filter(id => !knownMessageIds.has(id))
    ))
    const newChunks = allChunks.filter(chunk =>
      !existingById.has(chunk.id) ||
      !isSameChunk(existingById.get(chunk.id)!, chunk) ||
      chunk.messageIds.some(id => affectedMessageIds.has(id))
    )
    const chunkIdsToEmbed = new Set(newChunks.map(chunk => chunk.id))
    const preserved = existingRecords.filter(record =>
      allChunksById.has(record.id) &&
      !chunkIdsToEmbed.has(record.id) &&
      !record.messageIds.some(id => affectedMessageIds.has(id))
    )

    if (newChunks.length === 0) {
      if (preserved.length !== existingRecords.length) {
        await store.save(person.id, preserved)
      }
      return {
        chunkCount: preserved.length,
        storedAt: preserved.length === existingRecords.length
          ? person.ragIndexedAt || new Date().toISOString()
          : new Date().toISOString(),
        newCount: 0
      }
    }

    onProgress?.({ current: 0, total: newChunks.length, stage: `发现 ${newChunks.length} 个新或变化的片段` })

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

    if (errors.length > 0) {
      if (signal?.aborted) throw new Error('已取消')
      throw new Error(`有 ${errors.length} 批向量生成失败，索引未更新：${errors[0].message}`)
    }
    onProgress?.({ current: total, total, stage: `合并索引中...` })

    const mergedById = new Map<string, VectorRecord>(
      preserved.map(record => [record.id, record] as const)
    )
    for (const record of records) mergedById.set(record.id, record)
    const deduped = [...mergedById.values()].sort((a, b) =>
      new Date(a.startTimestamp).getTime() - new Date(b.startTimestamp).getTime()
    )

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
