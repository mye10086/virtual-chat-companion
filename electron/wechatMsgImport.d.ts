import type { ChatMessage } from '../src/types'

export interface WechatMsgImportResult {
  messages: ChatMessage[]
  participants: string[]
  participantAvatars: Record<string, string>
  selfNames: string[]
}

export interface WechatMsgImportOptions {
  baseDir?: string
  mediaRoot?: string
}

export function parseWechatMsgJson(input: string | object, options?: WechatMsgImportOptions): WechatMsgImportResult
export function combineWechatMsgImports(imports: WechatMsgImportResult[]): WechatMsgImportResult
