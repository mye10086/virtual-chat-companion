import { useState, useEffect, useCallback, useRef } from 'react'
import { DigitalPerson, AppSettings, ConversationMessage, ApiConfig } from './types'
import Sidebar from './components/Sidebar'
import ChatWindow from './components/ChatWindow'
import SettingsPage from './components/SettingsPage'
import ImportPage from './components/ImportPage'
import { StorageService } from './services/storage'
import { UserPersonaService } from './services/userPersona'

type Page = 'chat' | 'settings' | 'import'

function App() {
  const [currentPage, setCurrentPage] = useState<Page>('chat')
  const [digitalPersons, setDigitalPersons] = useState<DigitalPerson[]>([])
  const [activePersonId, setActivePersonId] = useState<string | null>(null)
  const [conversations, setConversations] = useState<Record<string, ConversationMessage[]>>({})
  const [settings, setSettings] = useState<AppSettings>({ apiConfigs: [], activeDigitalPersonId: null })
  const [loading, setLoading] = useState(true)
  const [isAiTyping, setIsAiTyping] = useState(false)
  const [showCloseDialog, setShowCloseDialog] = useState(false)
  const [closeDialogLoading, setCloseDialogLoading] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  const sendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<ConversationMessage[]>([])
  const latestConvRef = useRef<Record<string, ConversationMessage[]>>({})
  const sendVersionRef = useRef(0)
  const proactiveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const addProactiveMessages = useCallback(async (personId: string, text: string) => {
    const parts = text.split('|||').flatMap((p: string) => p.split(/\n+/)).map((p: string) => p.trim()).filter((p: string) => p.length > 0)
    if (parts.length === 0) return
    const msgs: ConversationMessage[] = parts.map(part => ({
      id: crypto.randomUUID(), role: 'assistant' as const, content: part,
      timestamp: new Date().toISOString()
    }))
    setConversations(prev => {
      const conv = [...(prev[personId] || []), ...msgs]
      return { ...prev, [personId]: conv }
    })
    await StorageService.saveConversation(personId, [...(conversations[personId] || []), ...msgs])
  }, [conversations])

  const activePerson = digitalPersons.find(p => p.id === activePersonId) || null
  const activeConversation = activePersonId ? conversations[activePersonId] || [] : []

  useEffect(() => {
    loadData()
  }, [])

  useEffect(() => {
    window.electronAPI.onBeforeClose(() => setShowCloseDialog(true))
  }, [])

  // 主动聊天定时器
  useEffect(() => {
    if (proactiveTimerRef.current) { clearTimeout(proactiveTimerRef.current); proactiveTimerRef.current = null }
    if (isAiTyping || !activePersonId || !activePerson) return
    const mode = activePerson.activeMode
    if (!mode || mode === 'off') return

    const ranges = { active: [3, 5], normal: [5, 10], quiet: [10, 15] }
    const [min, max] = ranges[mode]
    const delay = (min + Math.random() * (max - min)) * 60000

    proactiveTimerRef.current = setTimeout(async () => {
      const apiConfig = settings.apiConfigs.find(c => c.isActive)
      if (!apiConfig?.apiKey) return
      try {
        const { AiService } = await import('./services/ai')
        const conv = conversations[activePersonId] || []
        const text = await AiService.proactiveChat(activePerson, conv, apiConfig)
        if (text) await addProactiveMessages(activePersonId, text)
      } catch (err) {
        console.error('proactive chat failed:', err)
      }
    }, delay)
    return () => { if (proactiveTimerRef.current) clearTimeout(proactiveTimerRef.current) }
  }, [isAiTyping, activePersonId, activePerson?.activeMode, addProactiveMessages])

  const handleCloseWithUpdate = async () => {
    setCloseDialogLoading(true)
    const apiConfig = settings.apiConfigs.find(c => c.isActive && c.apiKey)
    if (apiConfig?.apiKey) {
      const allConvs = { ...conversations }
      for (const person of digitalPersons) {
        if (!person.userName) continue
        const convs = allConvs[person.id] || []
        const userMsgs = convs.filter(m => m.role === 'user')
        if (userMsgs.length === 0) continue
        try {
          const result = await UserPersonaService.learnFromConversations(
            person.userName,
            person.name,
            person.userPersona || '',
            convs,
            apiConfig
          )
          if (result) {
            person.userPersona = result
            person.userPersonaUpdatedAt = new Date().toISOString()
            person.userPersonaStatus = 'ready'
          }
        } catch (err) {
          console.error(`更新 ${person.name} 的关于你档案失败:`, err)
        }
      }
      await StorageService.saveDigitalPersons(digitalPersons)
    }
    setCloseDialogLoading(false)
    await window.electronAPI.confirmClose()
  }

  const handleCloseWithoutUpdate = async () => {
    setShowCloseDialog(false)
    await window.electronAPI.confirmClose()
  }

  const handleCancelClose = () => {
    setShowCloseDialog(false)
  }

  const loadData = async () => {
    try {
      const persons = await StorageService.loadDigitalPersons()
      const savedSettings = await StorageService.loadSettings()
      const savedConversations = await StorageService.loadAllConversations()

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
    const exists = digitalPersons.some(p => p.id === person.id)
    const updated = exists
      ? digitalPersons.map(p => p.id === person.id ? person : p)
      : [...digitalPersons, person]
    setDigitalPersons(updated)
    setActivePersonId(person.id)

    const newSettings = { ...settings, activeDigitalPersonId: person.id }
    setSettings(newSettings)
    await StorageService.saveSettings(newSettings)
    await StorageService.saveDigitalPersons(updated)

    setCurrentPage('chat')
  }, [digitalPersons, settings])

  const handleSelectPerson = useCallback(async (personId: string) => {
    setActivePersonId(personId)
    const newSettings = { ...settings, activeDigitalPersonId: personId }
    setSettings(newSettings)
    await StorageService.saveSettings(newSettings)
  }, [settings])

  const handleDeletePerson = useCallback(async (personId: string) => {
    const updated = digitalPersons.filter(p => p.id !== personId)
    setDigitalPersons(updated)

    const newConversations = { ...conversations }
    delete newConversations[personId]
    setConversations(newConversations)

    let newActiveId = activePersonId
    if (activePersonId === personId) {
      newActiveId = updated.length > 0 ? updated[0].id : null
      setActivePersonId(newActiveId)
    }

    const newSettings = { ...settings, activeDigitalPersonId: newActiveId }
    setSettings(newSettings)

    await StorageService.saveDigitalPersons(updated)
    await StorageService.saveSettings(newSettings)
    await StorageService.deleteConversation(personId)
  }, [digitalPersons, conversations, activePersonId, settings])

  const handleSendMessage = useCallback(async (content: string, isEmoji: boolean, emojiPath?: string) => {
    if (!activePersonId || !activePerson) return

    const userMsg: ConversationMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      timestamp: new Date().toISOString(),
      isEmoji,
      emojiPath
    }

    const updatedConv = [...activeConversation, userMsg]
    const newConversations = { ...conversations, [activePersonId]: updatedConv }
    setConversations(newConversations)
    latestConvRef.current = newConversations
    await StorageService.saveConversation(activePersonId, updatedConv)

    // 加入缓冲区，2 秒内无新消息才发送
    pendingRef.current.push(userMsg)
    if (sendTimerRef.current) clearTimeout(sendTimerRef.current)
    const myVersion = ++sendVersionRef.current
    sendTimerRef.current = setTimeout(async () => {
      if (myVersion !== sendVersionRef.current) return // 有更新的定时器，跳过
      const pending = pendingRef.current
      pendingRef.current = []
      if (pending.length === 0) return

      const activeApiConfig = settings.apiConfigs.find(c => c.isActive)
      if (!activeApiConfig) return

      setIsAiTyping(true)

      const currentConv = latestConvRef.current[activePersonId] || activeConversation
      try {
        const { AiService } = await import('./services/ai')
        const reply = await AiService.chat(
          activePerson,
          currentConv,
          activeApiConfig,
          settings.aliyunConfig
        )

        const aiMsgs: ConversationMessage[] = reply.messages.map(bubble => ({
          id: crypto.randomUUID(),
          role: 'assistant' as const,
          content: bubble.text,
          timestamp: new Date().toISOString(),
          isEmoji: bubble.emoji ? true : false,
          emojiPath: bubble.emoji || undefined,
          isImage: bubble.image ? true : false,
          imagePath: bubble.image || undefined
        }))

        const finalConv = [...currentConv, ...aiMsgs]
        const finalConversations = { ...newConversations, [activePersonId]: finalConv }
        setConversations(finalConversations)
        await StorageService.saveConversation(activePersonId, finalConv)
      } catch (err) {
        const errorMsg: ConversationMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: `[错误] AI 回复失败: ${err instanceof Error ? err.message : '未知错误'}。请检查 API 配置或网络。`,
          timestamp: new Date().toISOString()
        }
        const finalConv = [...currentConv, errorMsg]
        const finalConversations = { ...newConversations, [activePersonId]: finalConv }
        setConversations(finalConversations)
        await StorageService.saveConversation(activePersonId, finalConv)
      } finally {
        setIsAiTyping(false)
      }
    }, 3000)
  }, [activePersonId, activePerson, conversations, settings.apiConfigs, settings.aliyunConfig])

  const handleSaveSettings = useCallback(async (newSettings: AppSettings) => {
    setSettings(newSettings)
    await StorageService.saveSettings(newSettings)
  }, [])

  const handleUpdatePerson = useCallback(async (updated: DigitalPerson) => {
    const newList = digitalPersons.map(p => p.id === updated.id ? updated : p)
    setDigitalPersons(newList)
    await StorageService.saveDigitalPersons(newList)
  }, [digitalPersons])

  const activeApiConfig = settings.apiConfigs.find(c => c.isActive)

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
            onProactiveChat={activePerson?.activeMode && activePerson.activeMode !== 'off' ? async () => {
              const apiConfig = settings.apiConfigs.find(c => c.isActive)
              if (!apiConfig?.apiKey || !activePersonId) return
              setIsAiTyping(true)
              try {
                const { AiService } = await import('./services/ai')
                const conv = conversations[activePersonId] || []
                const text = await AiService.proactiveChat(activePerson, conv, apiConfig)
                if (text) await addProactiveMessages(activePersonId, text)
              } catch (err) {
                console.error('proactive chat failed:', err)
              } finally {
                setIsAiTyping(false)
              }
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