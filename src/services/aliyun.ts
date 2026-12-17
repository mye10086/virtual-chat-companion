import { AliyunConfig } from '../types'

const DEFAULT_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
export const DEFAULT_CHAT_MODEL = 'qwen-plus-character'
const DEFAULT_EMBEDDING_MODEL = 'text-embedding-v4'
const DEFAULT_VISION_MODEL = 'qwen-vl-plus'

export function getDefaultAliyunConfig(): AliyunConfig {
  return {
    apiKey: '',
    endpoint: DEFAULT_ENDPOINT,
    chatModel: DEFAULT_CHAT_MODEL,
    embeddingModel: DEFAULT_EMBEDDING_MODEL,
    visionModel: DEFAULT_VISION_MODEL
  }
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
        model: config.embeddingModel || DEFAULT_EMBEDDING_MODEL,
        input: texts,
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

  static async describeImage(
    config: AliyunConfig | undefined,
    imageDataUrl: string,
    contextHint?: string,
    signal?: AbortSignal
  ): Promise<string> {
    ensureConfig(config)
    const endpoint = config.endpoint.replace(/\/+$/, '')
    const url = `${endpoint}/chat/completions`

    const userText = contextHint
      ? `请用一句中文描述这张图片的内容（不要加'这是一张图片'之类的废话，直接描述）。聊天上下文："${contextHint}"`
      : `请用一句中文描述这张图片的内容（不要加'这是一张图片'之类的废话，直接描述）。`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.visionModel || DEFAULT_VISION_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: imageDataUrl } },
              { type: 'text', text: userText }
            ]
          }
        ],
        max_tokens: 150
      }),
      signal
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(`阿里云视觉 API 失败 (${response.status}): ${text.slice(0, 200)}`)
    }
    const data = await response.json()
    return (data.choices?.[0]?.message?.content || '').trim()
  }
}
