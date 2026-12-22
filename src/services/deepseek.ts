import { ApiConfig } from '../types'

export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash'
export const DEFAULT_DEEPSEEK_CHAT_MODEL = 'deepseek-chat'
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

    const recognitionRules = '请根据图片实际可见的内容，用一句中文描述主体、动作和场景。先判断图片类型；如果是聊天、网页或界面截图，必须明确写“截图”。不要根据聊天上下文猜测画面，也不要编造看不清的细节。不要加开场白。'
    const userText = contextHint
      ? `${recognitionRules}\n聊天上下文（仅辅助，不是图片内容）：“${contextHint}”`
      : recognitionRules

    const official = isOfficialDeepSeekConfig(config)
    const response = await fetch(`${apiUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        // 官方图像理解使用 deepseek-flash；卡片模型可能是文本专用的 v4-pro。
        model: official ? DEFAULT_DEEPSEEK_MODEL : (config.model || DEFAULT_DEEPSEEK_MODEL),
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: imageDataUrl, ...(official ? { detail: 'original' } : {}) } },
            { type: 'text', text: userText }
          ]
        }],
        // 部分兼容接口会把 reasoning_tokens 也计入此额度，150 可能只剩空回复。
        max_tokens: 400,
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
