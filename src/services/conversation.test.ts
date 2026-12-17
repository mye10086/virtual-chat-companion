import { describe, expect, it } from 'vitest'
import { ConversationMessage } from '../types'
import { appendToConversation } from './conversation'

function message(id: string, role: ConversationMessage['role'] = 'user'): ConversationMessage {
  return { id, role, content: id, timestamp: new Date(0).toISOString() }
}

describe('appendToConversation', () => {
  it('preserves a newer user message when an earlier AI reply arrives', () => {
    let conversations: Record<string, ConversationMessage[]> = {}
    conversations = appendToConversation(conversations, 'person-a', [message('user-1')])
    conversations = appendToConversation(conversations, 'person-a', [message('user-2')])
    conversations = appendToConversation(conversations, 'person-a', [message('ai-1', 'assistant')])
    conversations = appendToConversation(conversations, 'person-a', [message('ai-2', 'assistant')])

    expect(conversations['person-a'].map(m => m.id)).toEqual([
      'user-1', 'user-2', 'ai-1', 'ai-2'
    ])
  })

  it('keeps conversations for different people independent', () => {
    let conversations: Record<string, ConversationMessage[]> = {}
    conversations = appendToConversation(conversations, 'person-a', [message('user-a')])
    conversations = appendToConversation(conversations, 'person-b', [message('user-b')])
    conversations = appendToConversation(conversations, 'person-a', [message('ai-a', 'assistant')])

    expect(conversations['person-a'].map(m => m.id)).toEqual(['user-a', 'ai-a'])
    expect(conversations['person-b'].map(m => m.id)).toEqual(['user-b'])
  })

  it('does not lose proactive messages appended while AI is generating', () => {
    let conversations: Record<string, ConversationMessage[]> = {}
    conversations = appendToConversation(conversations, 'person-a', [message('user-1')])
    conversations = appendToConversation(conversations, 'person-a', [message('proactive', 'assistant')])
    conversations = appendToConversation(conversations, 'person-a', [message('ai-1', 'assistant')])

    expect(conversations['person-a'].map(m => m.id)).toEqual([
      'user-1', 'proactive', 'ai-1'
    ])
  })
})
