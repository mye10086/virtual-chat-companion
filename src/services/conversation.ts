import { ConversationMessage } from '../types'

export function resetConversation(
  conversations: Record<string, ConversationMessage[]>,
  personId: string
): Record<string, ConversationMessage[]> {
  return { ...conversations, [personId]: [] }
}

export function appendToConversation(
  conversations: Record<string, ConversationMessage[]>,
  personId: string,
  messages: ConversationMessage[]
): Record<string, ConversationMessage[]> {
  return {
    ...conversations,
    [personId]: [...(conversations[personId] || []), ...messages]
  }
}
