export interface ChatMessage {
  id: string
  senderName: string
  content: string
  timestamp: string
  isImage: boolean
  imagePath?: string
  isEmoji: boolean
  emojiPath?: string
  isVoice?: boolean
  voicePath?: string
  voiceOriginalPath?: string
  voiceDuration?: number
  imageContext?: string
  isSender?: boolean
  senderWxid?: string
  messageType?: string
  sessionId?: string
}

export type FactsProfileStatus = 'pending' | 'extracting' | 'ready' | 'failed' | 'skipped'

export type FactTier = 'core' | 'timeline' | 'low_confidence'
export type FactStatus = 'current' | 'historical' | 'uncertain'
export type FactConfidence = 'high' | 'medium' | 'low'

export interface FactSource {
  messageId: string
  timestamp: string
  senderName: string
  content: string
}

export interface StructuredFact {
  id: string
  category: string
  entity?: string
  aspect?: string
  fact: string
  context?: string
  timeStart?: string
  timeEnd?: string
  tier: FactTier
  status: FactStatus
  confidence: FactConfidence
  sourceMessageIds: string[]
}

export interface FactsProfileData {
  version: 1
  generatedAt: string
  facts: StructuredFact[]
  sources: Record<string, FactSource>
}

export interface FactsExtractionResult {
  profile: string
  data?: FactsProfileData
}

export interface DigitalPerson {
  id: string
  name: string
  avatarPath?: string
  chatHistory: ChatMessage[]
  styleDescription: string
  createdAt: string
  sourceFile: string
  factsProfile?: string
  factsData?: FactsProfileData
  factsProfileUpdatedAt?: string
  factsProfileStatus?: FactsProfileStatus
  factsProfileError?: string
  personaBio?: string
  userBio?: string
  currentState?: string
  bioUpdatedAt?: string
  bioStatus?: FactsProfileStatus
  bioError?: string
  sessionSummary?: string
  sessionSummaryThroughId?: string
  sessionSummaryUpdatedAt?: string
  stylePersona?: string
  stylePersonaUpdatedAt?: string
  stylePersonaStatus?: FactsProfileStatus
  stylePersonaError?: string
  ragIndexedAt?: string
  ragEmbeddingModel?: string
  ragChunkCount?: number
  ragStatus?: FactsProfileStatus
  ragError?: string
  imageDescStatus?: FactsProfileStatus
  imageDescUpdatedAt?: string
  imageDescCount?: number
  imageDescError?: string
  emojiDescStatus?: FactsProfileStatus
  emojiDescUpdatedAt?: string
  emojiDescCount?: number
  emojiDescError?: string
  activeMode?: 'active' | 'normal' | 'quiet' | 'off'
  userName?: string
  userPersona?: string
  userPersonaUpdatedAt?: string
  userPersonaLearnedThroughId?: string
  userPersonaStatus?: FactsProfileStatus
  userPersonaError?: string
}

export interface ApiConfig {
  id: string
  name: string
  apiUrl: string
  apiKey: string
  model: string
  isActive: boolean
}

export interface AliyunConfig {
  apiKey: string
  endpoint: string
  chatModel?: string
  embeddingModel: string
}

export type ChatProvider = 'aliyun' | 'deepseek'

export interface AppSettings {
  apiConfigs: ApiConfig[]
  activeDigitalPersonId: string | null
  chatProvider?: ChatProvider
  userAvatarPath?: string
  aliyunConfig?: AliyunConfig
}

export interface EmojiItem {
  id: string
  path: string
  filename: string
  digitalPersonId: string
}

export interface ConversationMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  isEmoji?: boolean
  emojiPath?: string
  isImage?: boolean
  imagePath?: string
}