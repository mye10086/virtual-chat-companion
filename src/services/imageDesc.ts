import { ChatMessage, AliyunConfig } from '../types'
import { AliyunService } from './aliyun'
import { concurrentExecute } from './concurrent'

export interface ImageDescription {
  imagePath: string
  description: string
  context: string
}

export interface ImageDescProgress {
  current: number
  total: number
  stage: string
}

const IMAGE_CONCURRENCY = 3

export class ImageDescService {
  static async buildDescriptions(
    personId: string,
    history: ChatMessage[],
    aliyunConfig: AliyunConfig,
    onProgress?: (p: ImageDescProgress) => void,
    signal?: AbortSignal
  ): Promise<ImageDescription[]> {
    if (signal?.aborted) throw new Error('已取消')

    const imageMessages = history.filter(m => m.isImage && m.imagePath)
    if (imageMessages.length === 0) return []

    const cachePath = await this.getCachePath(personId)
    const existing = await this.loadCache(cachePath)
    const existingMap = new Map(existing.map(d => [d.imagePath, d]))

    const results: ImageDescription[] = [...existing]
    const toProcess = imageMessages.filter(m => !existingMap.has(m.imagePath!))

    if (toProcess.length === 0) {
      onProgress?.({ current: imageMessages.length, total: imageMessages.length, stage: '所有图片已有描述' })
      return results
    }

    const { errors } = await concurrentExecute(
      toProcess,
      IMAGE_CONCURRENCY,
      async (msg, _i) => {
        const imageDataUrl = await this.readImageAsDataUrl(msg.imagePath!)
        if (!imageDataUrl) throw new Error(`无法读取图片：${msg.imagePath}`)
        const description = await AliyunService.describeImage(
          aliyunConfig,
          imageDataUrl,
          msg.imageContext || undefined,
          signal
        )
        if (!description?.trim()) throw new Error(`图片识别返回空结果：${msg.imagePath}`)
        results.push({
          imagePath: msg.imagePath!,
          description,
          context: msg.imageContext || ''
        })
        return description
      },
      (completed, total) => {
        onProgress?.({ current: completed, total, stage: `正在分析照片 ${completed}/${total}` })
      },
      signal
    )

    if (signal?.aborted) throw new Error('已取消')
    if (errors.length > 0) {
      throw new Error(`有 ${errors.length} 张图片识别失败，缓存未更新：${errors[0].message}`)
    }
    await this.saveCache(cachePath, results)
    return results
  }

  private static async getCachePath(personId: string): Promise<string> {
    const base = await window.electronAPI.getAppDataPath()
    return `${base}/image-descriptions/${personId}.json`
  }

  private static async loadCache(path: string): Promise<ImageDescription[]> {
    const raw = await window.electronAPI.readJson(path)
    if (!raw) return []
    try { return JSON.parse(raw) } catch { return [] }
  }

  private static async saveCache(path: string, data: ImageDescription[]): Promise<void> {
    await window.electronAPI.saveJson(path, JSON.stringify(data))
  }

  private static async readImageAsDataUrl(imagePath: string): Promise<string | null> {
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
}
