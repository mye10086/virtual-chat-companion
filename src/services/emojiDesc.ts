import { AliyunConfig } from '../types'
import { AliyunService } from './aliyun'
import { concurrentExecute } from './concurrent'

export interface EmojiDescription {
  emojiPath: string
  description: string
}

export interface EmojiDescProgress {
  current: number
  total: number
  stage: string
}

const EMOJI_CONCURRENCY = 3

export class EmojiDescService {
  static async buildDescriptions(
    personId: string,
    emojiPaths: string[],
    aliyunConfig: AliyunConfig,
    onProgress?: (p: EmojiDescProgress) => void,
    signal?: AbortSignal
  ): Promise<EmojiDescription[]> {
    if (signal?.aborted) throw new Error('已取消')
    if (emojiPaths.length === 0) return []

    const cachePath = await getCachePath(personId)
    const existing = await loadCache(cachePath)
    const existingMap = new Map(existing.map(d => [d.emojiPath, d]))

    const results: EmojiDescription[] = [...existing]
    const toProcess = emojiPaths.filter(p => !existingMap.has(p))

    if (toProcess.length === 0) {
      onProgress?.({ current: emojiPaths.length, total: emojiPaths.length, stage: '所有表情包已有描述' })
      return results
    }

    const { errors } = await concurrentExecute(
      toProcess,
      EMOJI_CONCURRENCY,
      async (emojiPath, _i) => {
        const imageDataUrl = await readImageAsDataUrl(emojiPath)
        if (!imageDataUrl) throw new Error(`无法读取表情包：${emojiPath}`)
        const description = await AliyunService.describeImage(
          aliyunConfig,
          imageDataUrl,
          undefined,
          signal
        )
        if (!description?.trim()) throw new Error(`表情包识别返回空结果：${emojiPath}`)
        results.push({ emojiPath, description })
        return description
      },
      (completed, total) => {
        onProgress?.({ current: completed, total, stage: `正在识别表情包 ${completed}/${total}` })
      },
      signal
    )

    if (signal?.aborted) throw new Error('已取消')
    if (errors.length > 0) {
      throw new Error(`有 ${errors.length} 个表情包识别失败，缓存未更新：${errors[0].message}`)
    }
    await saveCache(cachePath, results)
    return results
  }

  static async loadForPerson(personId: string): Promise<EmojiDescription[]> {
    const cachePath = await getCachePath(personId)
    return loadCache(cachePath)
  }

  static matchEmoji(descriptions: EmojiDescription[], query: string): string | undefined {
    if (descriptions.length === 0) return undefined
    const q = query.toLowerCase().trim()
    if (!q) return descriptions[Math.floor(Math.random() * descriptions.length)]?.emojiPath

    // 关键词匹配打分
    const scored = descriptions.map(d => {
      const desc = d.description.toLowerCase()
      let score = 0
      if (desc.includes(q)) score += 10
      // 拆词匹配
      for (const char of q) {
        if (desc.includes(char)) score += 1
      }
      return { ...d, score }
    })

    scored.sort((a, b) => b.score - a.score)
    return scored[0]?.score > 0 ? scored[0].emojiPath : undefined
  }
}

async function getCachePath(personId: string): Promise<string> {
  const base = await window.electronAPI.getAppDataPath()
  return `${base}/emoji-descriptions/${personId}.json`
}

async function loadCache(path: string): Promise<EmojiDescription[]> {
  const raw = await window.electronAPI.readJson(path)
  if (!raw) return []
  try { return JSON.parse(raw) } catch { return [] }
}

async function saveCache(path: string, data: EmojiDescription[]): Promise<void> {
  await window.electronAPI.saveJson(path, JSON.stringify(data))
}

async function readImageAsDataUrl(imagePath: string): Promise<string | null> {
  try {
    const raw = await window.electronAPI.readFileAsBase64(imagePath)
    if (!raw) return null
    const ext = imagePath.split('.').pop()?.toLowerCase() || 'png'
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : 'image/png'
    return `data:${mime};base64,${raw}`
  } catch {
    return null
  }
}
