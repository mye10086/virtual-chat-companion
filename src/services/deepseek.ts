import { ApiConfig } from '../types'

export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash'
export type DeepSeekThinkingMode = 'enabled' | 'disabled'

export function isOfficialDeepSeekConfig(config: ApiConfig): boolean {
  try {
    const value = config.apiUrl.includes('://') ? config.apiUrl : `https://${config.apiUrl}`
    return new URL(value).hostname === 'api.deepseek.com'
  } catch {
    return false
  }
}

export function getDeepSeekThinkingParams(
  config: ApiConfig,
  mode: DeepSeekThinkingMode
): { thinking?: { type: DeepSeekThinkingMode }; reasoning_effort?: 'high' } {
  if (!isOfficialDeepSeekConfig(config)) return {}
  return mode === 'enabled'
    ? { thinking: { type: 'enabled' }, reasoning_effort: 'high' }
    : { thinking: { type: 'disabled' } }
}

export class DeepSeekService {
  static async describeImage(
    config: ApiConfig | undefined,
    imageDataUrl: string,
    contextHint?: string,
    signal?: AbortSignal
  ): Promise<string> {
    if (!config?.apiKey?.trim()) throw new Error('未配置 DeepSeek API Key')
    const apiUrl = config.apiUrl?.replace(/\/+$/, '')
    if (!apiUrl) throw new Error('未配置 DeepSeek API 地址')

    const userText = contextHint
      ? `请用一句中文描述这张图片的内容（不要加“这是一张图片”之类的废话，直接描述）。聊天上下文：“${contextHint}”`
      : '请用一句中文描述这张图片的内容（不要加“这是一张图片”之类的废话，直接描述）。'

    const response = await fetch(`${apiUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.model || DEFAULT_DEEPSEEK_MODEL,
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: imageDataUrl } },
            { type: 'text', text: userText }
          ]
        }],
        max_tokens: 150,
        ...getDeepSeekThinkingParams(config, 'disabled')
      }),
      signal
    })

    if (!response.ok) {
      const text = await response.text()
      throw new Error(`DeepSeek 视觉 API 失败 (${response.status}): ${text.slice(0, 200)}`)
    }
    const data = await response.json()
    return (data.choices?.[0]?.message?.content || '').trim()
  }
}
