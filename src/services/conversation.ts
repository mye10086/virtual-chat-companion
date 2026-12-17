import { ConversationMessage } from '../types'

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
