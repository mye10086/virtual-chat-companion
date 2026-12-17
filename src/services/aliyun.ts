import { AliyunConfig } from '../types'

const DEFAULT_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
export const DEFAULT_CHAT_MODEL = 'qwen-plus-character'
export const DEFAULT_EMBEDDING_MODEL = 'qwen3.7-text-embedding'
export const EMBEDDING_DIMENSIONS = 1024

export function getDefaultAliyunConfig(): AliyunConfig {
  return {
    apiKey: '',
    endpoint: DEFAULT_ENDPOINT,
    chatModel: DEFAULT_CHAT_MODEL,
    embeddingModel: DEFAULT_EMBEDDING_MODEL
  }
}

export function getAliyunEmbeddingModel(config: AliyunConfig | undefined): string {
  return config?.embeddingModel?.trim() || DEFAULT_EMBEDDING_MODEL
}

function ensureConfig(config: AliyunConfig | undefined): asserts config is AliyunConfig {
  if (!config?.apiKey?.trim()) throw new Error('未配置阿里云 API Key')
  if (!config.endpoint?.trim()) throw new Error('未配置阿里云 Endpoint')
}

export class AliyunService {
  static async embed(
    config: AliyunConfig | undefined,
    texts: string[],
    signal?: AbortSignal
  ): Promise<number[][]> {
    ensureConfig(config)
    if (texts.length === 0) return []

    const endpoint = config.endpoint.replace(/\/+$/, '')
    const url = `${endpoint}/embeddings`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: getAliyunEmbeddingModel(config),
        input: texts,
        dimensions: EMBEDDING_DIMENSIONS,
        encoding_format: 'float'
      }),
      signal
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(`阿里云 embedding 失败 (${response.status}): ${text.slice(0, 200)}`)
    }
    const data = await response.json()
    if (!data.data || !Array.isArray(data.data)) {
      throw new Error(`阿里云 embedding 返回格式异常: ${JSON.stringify(data).slice(0, 200)}`)
    }
    return data.data
      .sort((a: any, b: any) => a.index - b.index)
      .map((item: any) => item.embedding as number[])
  }

}
