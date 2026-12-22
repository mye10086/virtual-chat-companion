import { ApiConfig, ConversationMessage, DigitalPerson } from '../types'
import { BiographyService } from './biography'
import { UserPersonaService } from './userPersona'

export const AUTO_USER_MEMORY_BATCH_SIZE = 20

export class AutomaticUserMemoryService {
  static async prepare(
    person: DigitalPerson,
    context: ConversationMessage[],
    config?: ApiConfig,
    options: { force?: boolean; throwOnError?: boolean } = {}
  ): Promise<DigitalPerson> {
    if (!person.userName?.trim() || !config?.apiKey?.trim()) return person

    const messages = context.filter(message => !message.content.startsWith('[错误]'))
    const anchorIndex = person.userPersonaLearnedThroughId
      ? messages.findIndex(message => message.id === person.userPersonaLearnedThroughId)
      : -1
    const pending = messages.slice(anchorIndex >= 0 ? anchorIndex + 1 : 0)
    if (pending.length === 0 || (!options.force && pending.length < AUTO_USER_MEMORY_BATCH_SIZE)) return person

    const learnedThroughId = pending[pending.length - 1].id
    const positionOnlyUpdate: DigitalPerson = { ...person, userPersonaLearnedThroughId: learnedThroughId }

    try {
      const result = await UserPersonaService.learnFromConversations(
        person.userName,
        person.name,
        person.userPersona || '',
        pending,
        config
      )
      if (result.trim() === '无新事实') return positionOnlyUpdate
      const nextProfile = result.trim()
      const previousProfile = person.userPersona?.trim() || ''
      if (nextProfile === previousProfile) return positionOnlyUpdate

      const updatedAt = new Date().toISOString()
      let updated: DigitalPerson = {
        ...positionOnlyUpdate,
        userPersona: nextProfile,
        userPersonaUpdatedAt: updatedAt,
        userPersonaStatus: 'ready',
        userPersonaError: undefined
      }

      const hasBiography = Boolean(person.personaBio?.trim() || person.userBio?.trim() || person.currentState?.trim())
      if (person.bioStatus === 'ready' && hasBiography) {
        try {
          const biography = await BiographyService.generate(updated, config)
          updated = {
            ...updated,
            userBio: biography.userBio,
            bioUpdatedAt: new Date().toISOString(),
            bioStatus: 'ready',
            bioError: undefined
          }
        } catch (error) {
          console.warn('用户小传自动同步失败，保留详细档案，可稍后手动重新生成:', error)
          updated = {
            ...updated,
            bioStatus: 'pending',
            bioError: '用户小传自动同步失败，可稍后手动重新生成'
          }
        }
      } else if (person.bioStatus === 'ready') {
        updated = { ...updated, bioStatus: 'pending' }
      }
      return updated
    } catch (error) {
      if (options.throwOnError) throw error
      console.warn('关于你自动增量学习失败，本轮继续聊天:', error)
      return person
    }
  }
}
