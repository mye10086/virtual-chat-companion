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
