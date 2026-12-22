import { useState, useEffect, useCallback, useRef } from 'react'
import { DigitalPerson, AppSettings, ConversationMessage } from './types'
import Sidebar from './components/Sidebar'
import ChatWindow from './components/ChatWindow'
import SettingsPage from './components/SettingsPage'
import ImportPage from './components/ImportPage'
import { StorageService, waitForPendingWrites } from './services/storage'
import { KeyedSerialQueue } from './services/keyedSerialQueue'
import { appendToConversation, resetConversation } from './services/conversation'
import { resetSessionMemory, SessionMemoryService } from './services/sessionMemory'
import { AutomaticUserMemoryService } from './services/automaticUserMemory'

type Page = 'chat' | 'settings' | 'import'

function App() {
  const [currentPage, setCurrentPage] = useState<Page>('chat')
  const [digitalPersons, setDigitalPersons] = useState<DigitalPerson[]>([])
  const [activePersonId, setActivePersonId] = useState<string | null>(null)
  const [conversations, setConversations] = useState<Record<string, ConversationMessage[]>>({})
  const [typingPersons, setTypingPersons] = useState<Record<string, boolean>>({})
  const [settings, setSettings] = useState<AppSettings>({ apiConfigs: [], activeDigitalPersonId: null })
  const [loading, setLoading] = useState(true)
  const [showCloseDialog, setShowCloseDialog] = useState(false)
  const [closeDialogLoading, setCloseDialogLoading] = useState(false)
  const [closeDialogProgress, setCloseDialogProgress] = useState('')
  const [closeDialogError, setCloseDialogError] = useState('')
  const [newTopicPersonId, setNewTopicPersonId] = useState<string | null>(null)
  const [newTopicLoading, setNewTopicLoading] = useState(false)
  const [newTopicProgress, setNewTopicProgress] = useState('')
  const [newTopicError, setNewTopicError] = useState('')
  const [isImporting, setIsImporting] = useState(false)

  const conversationsRef = useRef<Record<string, ConversationMessage[]>>({})
  const digitalPersonsRef = useRef<DigitalPerson[]>([])
  const settingsRef = useRef(settings)
  const sendTimersRef = useRef<Record<string, ReturnType<typeof setTimeout> | null>>({})
  const userVersionsRef = useRef<Record<string, number>>({})
  const handledVersionsRef = useRef<Record<string, number>>({})
  const personGenerationsRef = useRef<Record<string, number>>({})
  const storageChainsRef = useRef(new Map<string, Promise<void>>())
  const proactivePendingRef = useRef(new Set<string>())
  const newTopicPendingRef = useRef(false)
  const proactiveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const messageQueueRef = useRef<KeyedSerialQueue | null>(null)

  if (!messageQueueRef.current) {
    messageQueueRef.current = new KeyedSerialQueue((personId, busy) => {
      setTypingPersons(prev => {
        if (Boolean(prev[personId]) === busy) return prev
        const next = { ...prev }
        if (busy) next[personId] = true
        else delete next[personId]
        return next
      })
    })
  }

  const enqueueStorageOperation = useCallback((personId: string, operation: () => Promise<void>) => {
    const previous = storageChainsRef.current.get(personId) || Promise.resolve()
    const next = previous.catch(() => undefined).then(operation)
    storageChainsRef.current.set(personId, next)
    return next
  }, [])

  const appendConversationMessages = useCallback((personId: string, messages: ConversationMessage[]) => {
    if (messages.length === 0) return
    conversationsRef.current = appendToConversation(conversationsRef.current, personId, messages)
    const updated = conversationsRef.current[personId]
    setConversations(conversationsRef.current)

    void enqueueStorageOperation(
      personId,
      () => StorageService.saveConversation(personId, updated)
    ).catch(err => console.error(`保存 ${personId} 的会话失败:`, err))
  }, [enqueueStorageOperation])

  const activePerson = digitalPersons.find(p => p.id === activePersonId) || null
  const newTopicPerson = digitalPersons.find(p => p.id === newTopicPersonId) || null
  const activeConversation = activePersonId ? conversations[activePersonId] || [] : []
  const isAiTyping = activePersonId ? Boolean(typingPersons[activePersonId]) : false

  useEffect(() => {
    loadData()
  }, [])

  useEffect(() => {
    window.electronAPI.onBeforeClose(() => setShowCloseDialog(true))
  }, [])

  const requestProactiveChat = useCallback((personId: string, automatic = false) => {
    const queue = messageQueueRef.current!
    const currentSettings = settingsRef.current
    const provider = currentSettings.chatProvider || 'aliyun'
    const hasChatKey = provider === 'deepseek'
      ? currentSettings.apiConfigs.some(c => c.isActive && c.apiKey.trim())
      : Boolean(currentSettings.aliyunConfig?.apiKey.trim())
    if (!hasChatKey || proactivePendingRef.current.has(personId) || newTopicPendingRef.current) return

    if (automatic) {
      const hasPendingReply = (userVersionsRef.current[personId] || 0) !== (handledVersionsRef.current[personId] || 0)
      if (hasPendingReply || sendTimersRef.current[personId] || queue.isBusy(personId)) return
    }

    proactivePendingRef.current.add(personId)
    const generation = personGenerationsRef.current[personId] || 0

    void queue.enqueue(personId, async () => {
      if ((personGenerationsRef.current[personId] || 0) !== generation) return
      const person = digitalPersonsRef.current.find(p => p.id === personId)
      const latestSettings = settingsRef.current
      const latestProvider = latestSettings.chatProvider || 'aliyun'
      const currentConfig = latestSettings.aliyunConfig
      const deepseekConfig = latestSettings.apiConfigs.find(c => c.isActive && c.apiKey.trim())
      if (!person) return

      const startingUserVersion = userVersionsRef.current[personId] || 0
      try {
        const { AiService } = await import('./services/ai')
        const text = await AiService.proactiveChat(
          person,
          conversationsRef.current[personId] || [],
          currentConfig,
          deepseekConfig,
          latestProvider
        )
        if ((personGenerationsRef.current[personId] || 0) !== generation) return
        // A new user message takes priority over a proactive reply based on older context.
        if ((userVersionsRef.current[personId] || 0) !== startingUserVersion) return

        const parts = text.split('|||').flatMap(p => p.split(/\n+/)).map(p => p.trim()).filter(Boolean)
        appendConversationMessages(personId, parts.map(part => ({
          id: crypto.randomUUID(),
          role: 'assistant' as const,
          content: part,
          timestamp: new Date().toISOString()
        })))
      } catch (err) {
        console.error('proactive chat failed:', err)
      }
    }).catch(err => console.error('主动聊天队列执行失败:', err))
      .finally(() => proactivePendingRef.current.delete(personId))
  }, [appendConversationMessages])

  // 主动聊天定时器；真正的生成任务仍按角色串行执行。
  useEffect(() => {
    if (proactiveTimerRef.current) {
      clearTimeout(proactiveTimerRef.current)
      proactiveTimerRef.current = null
    }
    if (isAiTyping || !activePersonId || !activePerson) return
    const mode = activePerson.activeMode
    if (!mode || mode === 'off') return

    const ranges = { active: [3, 5], normal: [5, 10], quiet: [10, 15] }
    const [min, max] = ranges[mode]
    const delay = (min + Math.random() * (max - min)) * 60000

    proactiveTimerRef.current = setTimeout(() => {
      proactiveTimerRef.current = null
      requestProactiveChat(activePersonId, true)
    }, delay)
    return () => {
      if (proactiveTimerRef.current) clearTimeout(proactiveTimerRef.current)
    }
  }, [isAiTyping, activePersonId, activePerson?.activeMode, conversations, requestProactiveChat])

  const confirmCloseAfterSaving = async () => {
    await waitForPendingWrites(storageChainsRef.current.values())
    await window.electronAPI.confirmClose()
  }

  const handleCloseError = (err: unknown) => {
    console.error('关闭前保存失败:', err)
    const detail = err instanceof Error ? err.message : '未知错误'
    setCloseDialogProgress('')
    setCloseDialogError(`关闭前保存失败：${detail}。应用暂未关闭，请重试或选择直接关闭。`)
  }

  const handleCloseWithUpdate = async () => {
    setCloseDialogLoading(true)
    setCloseDialogError('')
    setCloseDialogProgress('正在检查尚未学习的对话…')
    try {
      const apiConfig = settingsRef.current.apiConfigs.find(c => c.isActive && c.apiKey.trim())
      if (!apiConfig) throw new Error('未配置可用的 DeepSeek API Key')

      const allConvs = conversationsRef.current
      const persons = digitalPersonsRef.current.filter(person => person.userName?.trim())
      let updatedPersons = [...digitalPersonsRef.current]
      const failures: string[] = []
      let hasUpdates = false

      for (let index = 0; index < persons.length; index++) {
        const person = persons[index]
        setCloseDialogProgress(`正在更新 ${index + 1} / ${persons.length}：${person.name}`)
        try {
          const learnedPerson = await AutomaticUserMemoryService.prepare(
            person,
            allConvs[person.id] || [],
            apiConfig,
            { force: true, throwOnError: true }
          )
          if (learnedPerson !== person) {
            updatedPersons = updatedPersons.map(item => item.id === person.id ? learnedPerson : item)
            hasUpdates = true
          }
        } catch (err) {
          console.error(`更新 ${person.name} 的关于你档案失败:`, err)
          failures.push(person.name)
        }
      }

      if (hasUpdates) {
        setCloseDialogProgress('正在保存更新后的档案…')
        digitalPersonsRef.current = updatedPersons
        setDigitalPersons(updatedPersons)
        await StorageService.saveDigitalPersons(updatedPersons)
      }

      if (failures.length > 0) {
        setCloseDialogProgress('')
        setCloseDialogError(`以下数字人更新失败：${failures.join('、')}。其他修改已保存，可以重试或直接关闭。`)
        return
      }

      setCloseDialogProgress('更新完成，正在关闭应用…')
      await confirmCloseAfterSaving()
    } catch (err) {
      handleCloseError(err)
    } finally {
      setCloseDialogLoading(false)
    }
  }

  const handleCloseWithoutUpdate = async () => {
    setCloseDialogLoading(true)
    setCloseDialogError('')
    setCloseDialogProgress('正在保存并关闭应用…')
    try {
      await confirmCloseAfterSaving()
    } catch (err) {
      handleCloseError(err)
    } finally {
      setCloseDialogLoading(false)
    }
  }

  const handleCancelClose = () => {
    setCloseDialogProgress('')
    setCloseDialogError('')
    setShowCloseDialog(false)
  }

  const handleRequestNewTopic = () => {
    if (!activePersonId) return
    setNewTopicError('')
    setNewTopicProgress('')
    setNewTopicPersonId(activePersonId)
  }

  const handleStartNewTopic = async (updateMemory: boolean) => {
    const personId = newTopicPersonId
    const person = digitalPersonsRef.current.find(item => item.id === personId)
    if (!personId || !person) return

    setNewTopicLoading(true)
    setNewTopicError('')
    newTopicPendingRef.current = true
    const timer = sendTimersRef.current[personId]
    if (timer) clearTimeout(timer)
    delete sendTimersRef.current[personId]
    personGenerationsRef.current[personId] = (personGenerationsRef.current[personId] || 0) + 1
    proactivePendingRef.current.delete(personId)

    try {
      let learnedPerson = person
      if (updateMemory) {
        const analysisConfig = settingsRef.current.apiConfigs.find(c => c.isActive && c.apiKey.trim())
        if (!analysisConfig) throw new Error('未配置可用的 DeepSeek API Key，无法增量更新')
        setNewTopicProgress(`正在增量更新 ${person.name} 的「关于你」…`)
        learnedPerson = await AutomaticUserMemoryService.prepare(
          person,
          conversationsRef.current[personId] || [],
          analysisConfig,
          { force: true, throwOnError: true }
        )
      }

      setNewTopicProgress('正在开启新话题…')
      const resetPerson = resetSessionMemory(learnedPerson)
      const updatedPersons = digitalPersonsRef.current.map(item => item.id === personId ? resetPerson : item)
      digitalPersonsRef.current = updatedPersons
      setDigitalPersons(updatedPersons)
      conversationsRef.current = resetConversation(conversationsRef.current, personId)
      setConversations(conversationsRef.current)
      userVersionsRef.current[personId] = 0
      handledVersionsRef.current[personId] = 0
      setTypingPersons(previous => {
        const next = { ...previous }
        delete next[personId]
        return next
      })

      await StorageService.saveDigitalPersons(updatedPersons)
      await enqueueStorageOperation(personId, () => StorageService.saveConversation(personId, []))
      setNewTopicPersonId(null)
      setNewTopicProgress('')
    } catch (error) {
      console.error('开启新话题失败:', error)
      setNewTopicProgress('')
      setNewTopicError(error instanceof Error ? error.message : '未知错误')
    } finally {
      newTopicPendingRef.current = false
      setNewTopicLoading(false)
    }
  }

  const loadData = async () => {
    try {
      const persons = await StorageService.loadDigitalPersons()
      const savedSettings = await StorageService.loadSettings()
      const savedConversations = await StorageService.loadAllConversations()

      digitalPersonsRef.current = persons
      settingsRef.current = savedSettings
      conversationsRef.current = savedConversations
      setDigitalPersons(persons)
      setSettings(savedSettings)
      setConversations(savedConversations)

      if (savedSettings.activeDigitalPersonId && persons.find(p => p.id === savedSettings.activeDigitalPersonId)) {
        setActivePersonId(savedSettings.activeDigitalPersonId)
      } else if (persons.length > 0) {
        setActivePersonId(persons[0].id)
      }
    } catch (e) {
      console.error('加载数据失败:', e)
    } finally {
      setLoading(false)
    }
  }

  const handleImportComplete = useCallback(async (person: DigitalPerson) => {
    const current = digitalPersonsRef.current
    const exists = current.some(p => p.id === person.id)
    const updated = exists
      ? current.map(p => p.id === person.id ? person : p)
      : [...current, person]
    digitalPersonsRef.current = updated
    setDigitalPersons(updated)
    setActivePersonId(person.id)

    const newSettings = { ...settingsRef.current, activeDigitalPersonId: person.id }
    settingsRef.current = newSettings
    setSettings(newSettings)
    await StorageService.saveSettings(newSettings)
    await StorageService.saveDigitalPersons(updated)

    setCurrentPage('chat')
  }, [])

  const handleSelectPerson = useCallback(async (personId: string) => {
    setActivePersonId(personId)
    const newSettings = { ...settingsRef.current, activeDigitalPersonId: personId }
    settingsRef.current = newSettings
    setSettings(newSettings)
    await StorageService.saveSettings(newSettings)
  }, [])

  const handleDeletePerson = useCallback(async (personId: string) => {
    const timer = sendTimersRef.current[personId]
    if (timer) clearTimeout(timer)
    delete sendTimersRef.current[personId]
    personGenerationsRef.current[personId] = (personGenerationsRef.current[personId] || 0) + 1
    delete userVersionsRef.current[personId]
    delete handledVersionsRef.current[personId]

    const updated = digitalPersonsRef.current.filter(p => p.id !== personId)
    digitalPersonsRef.current = updated
    setDigitalPersons(updated)

    const newConversations = { ...conversationsRef.current }
    delete newConversations[personId]
    conversationsRef.current = newConversations
    setConversations(newConversations)
    setTypingPersons(prev => {
      const next = { ...prev }
      delete next[personId]
      return next
    })

    let newActiveId = activePersonId
    if (activePersonId === personId) {
      newActiveId = updated.length > 0 ? updated[0].id : null
      setActivePersonId(newActiveId)
    }

    const newSettings = { ...settingsRef.current, activeDigitalPersonId: newActiveId }
    settingsRef.current = newSettings
    setSettings(newSettings)

    await StorageService.saveDigitalPersons(updated)
    await StorageService.saveSettings(newSettings)
    await enqueueStorageOperation(personId, () => StorageService.deletePersonArtifacts(personId))
  }, [activePersonId, enqueueStorageOperation])

  const enqueueAiReply = useCallback((personId: string) => {
    const queue = messageQueueRef.current!
    const generation = personGenerationsRef.current[personId] || 0

    void queue.enqueue(personId, async () => {
      if ((personGenerationsRef.current[personId] || 0) !== generation) return
      const targetVersion = userVersionsRef.current[personId] || 0
      if (targetVersion === 0 || targetVersion === (handledVersionsRef.current[personId] || 0)) return

      const person = digitalPersonsRef.current.find(p => p.id === personId)
      if (!person) return
      const currentConv = conversationsRef.current[personId] || []

      try {
        const currentSettings = settingsRef.current
        const aliyunConfig = currentSettings.aliyunConfig
        const provider = currentSettings.chatProvider || 'aliyun'
        const analysisConfig = currentSettings.apiConfigs.find(c => c.isActive && c.apiKey.trim())
        if (provider === 'deepseek' && !analysisConfig) {
          throw new Error('未配置 DeepSeek API Key，请在设置页面填写并启用')
        }
        if (provider === 'aliyun' && !aliyunConfig?.apiKey.trim()) {
          throw new Error('未配置阿里云 API Key，请在设置页面填写阿里云百炼的 Key')
        }

        const sessionPromise = aliyunConfig?.apiKey.trim()
          ? SessionMemoryService.prepare(person, currentConv, aliyunConfig)
          : Promise.resolve(person)
        const [sessionPerson, learnedPerson] = await Promise.all([
          sessionPromise,
          AutomaticUserMemoryService.prepare(person, currentConv, analysisConfig)
        ])
        let personForChat = person
        if (sessionPerson !== person || learnedPerson !== person) {
          if ((personGenerationsRef.current[personId] || 0) !== generation) return
          const latestPerson = digitalPersonsRef.current.find(p => p.id === personId)
          if (!latestPerson) return
          const memoryUpdate: Partial<DigitalPerson> = {}
          if (sessionPerson !== person) {
            Object.assign(memoryUpdate, {
              sessionSummary: sessionPerson.sessionSummary,
              sessionSummaryThroughId: sessionPerson.sessionSummaryThroughId,
              sessionSummaryUpdatedAt: sessionPerson.sessionSummaryUpdatedAt
            })
          }
          if (learnedPerson !== person) {
            memoryUpdate.userPersonaLearnedThroughId = learnedPerson.userPersonaLearnedThroughId
            const profileChanged = (learnedPerson.userPersona?.trim() || '') !== (person.userPersona?.trim() || '')
            if (profileChanged) {
              Object.assign(memoryUpdate, {
                userPersona: learnedPerson.userPersona,
                userPersonaUpdatedAt: learnedPerson.userPersonaUpdatedAt,
                userPersonaStatus: learnedPerson.userPersonaStatus,
                userPersonaError: learnedPerson.userPersonaError,
                userBio: learnedPerson.userBio,
                bioUpdatedAt: learnedPerson.bioUpdatedAt,
                bioStatus: learnedPerson.bioStatus,
                bioError: learnedPerson.bioError
              })
            }
          }
          personForChat = { ...latestPerson, ...memoryUpdate }
          const updatedPersons = digitalPersonsRef.current.map(p => p.id === personId ? personForChat : p)
          digitalPersonsRef.current = updatedPersons
          setDigitalPersons(updatedPersons)
          try {
            await StorageService.saveDigitalPersons(updatedPersons)
          } catch (error) {
            console.error('保存自动记忆更新失败，本轮继续聊天:', error)
          }
        }

        const { AiService } = await import('./services/ai')
        const reply = await AiService.chat(personForChat, currentConv, aliyunConfig, analysisConfig, provider)
        if ((personGenerationsRef.current[personId] || 0) !== generation) return

        const aiMsgs: ConversationMessage[] = reply.messages.flatMap(bubble => {
          const messages: ConversationMessage[] = []
          if (bubble.text) {
            messages.push({
              id: crypto.randomUUID(),
              role: 'assistant',
              content: bubble.text,
              timestamp: new Date().toISOString()
            })
          }
          if (bubble.emoji || bubble.image) {
            messages.push({
              id: crypto.randomUUID(),
              role: 'assistant',
              content: '',
              timestamp: new Date().toISOString(),
              isEmoji: Boolean(bubble.emoji),
              emojiPath: bubble.emoji || undefined,
              isImage: Boolean(bubble.image),
              imagePath: bubble.image || undefined
            })
          }
          return messages
        })
        appendConversationMessages(personId, aiMsgs)
        handledVersionsRef.current[personId] = targetVersion
      } catch (err) {
        if ((personGenerationsRef.current[personId] || 0) !== generation) return
        appendConversationMessages(personId, [{
          id: crypto.randomUUID(),
          role: 'assistant',
          content: `[错误] AI 回复失败: ${err instanceof Error ? err.message : '未知错误'}。请检查 API 配置或网络。`,
          timestamp: new Date().toISOString()
        }])
        handledVersionsRef.current[personId] = targetVersion
      }
    }).catch(err => console.error(`${personId} 的消息队列执行失败:`, err))
  }, [appendConversationMessages])

  const handleSendMessage = useCallback((content: string, isEmoji: boolean, emojiPath?: string) => {
    if (!activePersonId || !digitalPersonsRef.current.some(p => p.id === activePersonId)) return
    const personId = activePersonId
    const userMsg: ConversationMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      timestamp: new Date().toISOString(),
      isEmoji,
      emojiPath
    }

    appendConversationMessages(personId, [userMsg])
    userVersionsRef.current[personId] = (userVersionsRef.current[personId] || 0) + 1

    const previousTimer = sendTimersRef.current[personId]
    if (previousTimer) clearTimeout(previousTimer)
    sendTimersRef.current[personId] = setTimeout(() => {
      sendTimersRef.current[personId] = null
      enqueueAiReply(personId)
    }, 3000)
  }, [activePersonId, appendConversationMessages, enqueueAiReply])

  const handleSaveSettings = useCallback(async (newSettings: AppSettings) => {
    settingsRef.current = newSettings
    setSettings(newSettings)
    await StorageService.saveSettings(newSettings)
  }, [])

  const handleUpdatePerson = useCallback(async (updated: DigitalPerson) => {
    const newList = digitalPersonsRef.current.map(p => p.id === updated.id ? updated : p)
    digitalPersonsRef.current = newList
    setDigitalPersons(newList)
    await StorageService.saveDigitalPersons(newList)
  }, [])

  const activeApiConfig = settings.apiConfigs.find(c => c.isActive && c.apiKey.trim())

  if (loading) {
    return (
      <div className="app-loading">
        <div className="loading-spinner" />
        <span>加载中...</span>
      </div>
    )
  }

  return (
    <div className="app-container">
      <Sidebar
        digitalPersons={digitalPersons}
        activePersonId={activePersonId}
        onSelectPerson={handleSelectPerson}
        onDeletePerson={handleDeletePerson}
        currentPage={currentPage}
        onNavigate={(page) => {
          if (isImporting && page !== 'import') {
            if (!window.confirm('分析正在进行中，离开会中断分析。确定要离开吗？')) return
            setIsImporting(false)
          }
          setCurrentPage(page)
        }}
      />
      <main className="main-content">
        {currentPage === 'chat' && (
          <ChatWindow
            activePerson={activePerson}
            conversation={activeConversation}
            onSendMessage={handleSendMessage}
            emojis={activePerson ? [...new Map(activePerson.chatHistory.filter(m => m.isEmoji && m.emojiPath).map(m => [m.emojiPath, {
              id: m.id,
              path: m.emojiPath!,
              filename: m.emojiPath!.split(/[/\\]/).pop() || ''
            }])).values()] : []}
            isAiTyping={isAiTyping}
            userAvatarPath={settings.userAvatarPath}
            activeApiConfig={activeApiConfig}
            aliyunConfig={settings.aliyunConfig}
            onUpdatePerson={handleUpdatePerson}
            onNewTopic={handleRequestNewTopic}
            onProactiveChat={activePerson?.activeMode && activePerson.activeMode !== 'off' ? () => {
              if (activePersonId) requestProactiveChat(activePersonId)
            } : undefined}
          />
        )}
        {currentPage === 'settings' && (
          <SettingsPage
            settings={settings}
            onSave={handleSaveSettings}
          />
        )}
        {currentPage === 'import' && (
          <ImportPage
            onImportComplete={handleImportComplete}
            existingPersons={digitalPersons}
            onExtractingChange={setIsImporting}
          />
        )}
      </main>

      {newTopicPerson && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
          zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center'
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 28, width: 450, maxWidth: '90vw',
            boxShadow: '0 8px 40px rgba(0,0,0,0.2)'
          }}>
            <h3 style={{ marginTop: 0 }}>与 {newTopicPerson.name} 开启新话题</h3>
            <div style={{ fontSize: 14, color: '#666', lineHeight: 1.7 }}>
              <p>是否先将本次对话增量更新到当前数字人的「关于你」？</p>
              <p style={{ fontSize: 12, color: '#999' }}>
                只更新 {newTopicPerson.name}，不会影响其他数字人。开启后会清空当前会话及滚动摘要，原始微信聊天记录和既有档案都会保留。
              </p>
              {(conversations[newTopicPerson.id] || []).length === 0 && (
                <p style={{ fontSize: 12, color: '#999' }}>当前还没有对话，可以直接开启。</p>
              )}
              {!newTopicPerson.userName && (
                <p style={{ fontSize: 12, color: '#d46b08' }}>未设置你的聊天昵称，暂时无法增量更新「关于你」。</p>
              )}
            </div>
            {newTopicProgress && (
              <div role="status" aria-live="polite" style={{
                marginTop: 16, padding: '12px 14px', borderRadius: 8,
                background: '#f0f9ff', border: '1px solid #bae6fd', color: '#0369a1', fontSize: 13
              }}>{newTopicProgress}</div>
            )}
            {newTopicError && (
              <div role="alert" style={{
                marginTop: 16, padding: '12px 14px', borderRadius: 8,
                background: '#fff2f0', border: '1px solid #ffccc7', color: '#cf1322', fontSize: 13
              }}>开启失败：{newTopicError}。原对话仍保留，可重试或直接开启。</div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 22 }}>
              <button
                onClick={() => {
                  if (newTopicLoading) return
                  setNewTopicPersonId(null)
                  setNewTopicError('')
                  setNewTopicProgress('')
                }}
                disabled={newTopicLoading}
                style={{ padding: '8px 16px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer' }}
              >取消</button>
              <button
                onClick={() => handleStartNewTopic(false)}
                disabled={newTopicLoading}
                style={{ padding: '8px 16px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer' }}
              >直接开启</button>
              <button
                onClick={() => handleStartNewTopic(true)}
                disabled={newTopicLoading || !newTopicPerson.userName || (conversations[newTopicPerson.id] || []).length === 0 || !settings.apiConfigs.some(c => c.isActive && c.apiKey.trim())}
                style={{
                  padding: '8px 16px', border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer',
                  background: newTopicLoading || !newTopicPerson.userName || !settings.apiConfigs.some(c => c.isActive && c.apiKey.trim()) ? '#ccc' : '#07c160'
                }}
              >{newTopicLoading ? '处理中…' : '更新并开启'}</button>
            </div>
          </div>
        </div>
      )}

      {showCloseDialog && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
          zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center'
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 32, width: 440, maxWidth: '90vw',
            boxShadow: '0 8px 40px rgba(0,0,0,0.2)', textAlign: 'center'
          }}>
            <h3 style={{ marginTop: 0 }}>关闭应用</h3>
            <div style={{ fontSize: 14, color: '#666', lineHeight: 1.7, margin: '16px 0 8px', textAlign: 'left' }}>
              <p>是否更新所有数字人的「关于你」档案？</p>
              <p style={{ fontSize: 12, color: '#999' }}>
                将从最近的聊天对话中学习关于你的新事实，合并到各数字人的用户档案中。
              </p>
              {!settings.apiConfigs.find(c => c.isActive && c.apiKey) && (
                <p style={{ fontSize: 12, color: '#d46b08' }}>⚠ 未配置可用的 DeepSeek API Key，无法更新。</p>
              )}
            </div>
            {closeDialogProgress && (
              <div role="status" aria-live="polite" style={{
                marginTop: 16, padding: '12px 14px', borderRadius: 8,
                background: '#f0f9ff', border: '1px solid #bae6fd', color: '#0369a1', textAlign: 'left'
              }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{closeDialogProgress}</div>
                {closeDialogLoading && (
                  <div style={{ marginTop: 5, fontSize: 12, lineHeight: 1.6 }}>
                    正在整理新事实，调用模型时可能需要等待，请稍候。
                  </div>
                )}
              </div>
            )}
            {closeDialogError && (
              <div role="alert" style={{
                marginTop: 16, padding: '12px 14px', borderRadius: 8,
                background: '#fff2f0', border: '1px solid #ffccc7', color: '#cf1322',
                fontSize: 13, lineHeight: 1.6, textAlign: 'left'
              }}>
                {closeDialogError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 20 }}>
              <button onClick={handleCancelClose}
                disabled={closeDialogLoading}
                style={{ padding: '8px 20px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
                取消
              </button>
              <button onClick={handleCloseWithoutUpdate}
                disabled={closeDialogLoading}
                style={{ padding: '8px 20px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
                直接关闭
              </button>
              <button onClick={handleCloseWithUpdate}
                disabled={closeDialogLoading || !settings.apiConfigs.find(c => c.isActive && c.apiKey)}
                style={{
                  padding: '8px 20px', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13,
                  background: (closeDialogLoading || !settings.apiConfigs.find(c => c.isActive && c.apiKey)) ? '#ccc' : '#07c160',
                  color: '#fff'
                }}>
                {closeDialogLoading ? '更新中...' : '更新并关闭'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default App