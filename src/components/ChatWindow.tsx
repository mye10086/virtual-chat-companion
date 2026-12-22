import { useState, useRef, useEffect } from 'react'
import { DigitalPerson, ConversationMessage, ApiConfig, AliyunConfig } from '../types'
import { FactsService } from '../services/facts'
import { StyleService } from '../services/style'
import { RagService } from '../services/rag'
import { UserPersonaService } from '../services/userPersona'
import { ImageDescService, ImageDescription } from '../services/imageDesc'
import { summarizeImageCategories } from '../services/imageCategories'
import { MemoryChunk } from '../services/chunking'
import { renderMarkdown } from '../services/markdown'
import { getAliyunEmbeddingModel } from '../services/aliyun'
import { BiographyService, formatBiography, parseBiographyText } from '../services/biography'
import { isOfficialDeepSeekConfig } from '../services/deepseek'
import { WECHAT_EMOJIS } from '../services/wechatEmojis'
import WechatEmojiText from './WechatEmojiText'

function toLocalFileUrl(filePath: string): string {
  return `local-file:///${filePath.replace(/\\/g, '/')}`
}

function formatElapsedTime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`
}

interface ChatWindowProps {
  activePerson: DigitalPerson | null
  conversation: ConversationMessage[]
  onSendMessage: (content: string, isEmoji: boolean, emojiPath?: string) => void
  emojis: Array<{ id: string; path: string; filename: string }>
  isAiTyping: boolean
  userAvatarPath?: string
  activeApiConfig?: ApiConfig
  aliyunConfig?: AliyunConfig
  onUpdatePerson: (person: DigitalPerson) => void
  onNewTopic: () => void
  onProactiveChat?: () => void
}

type ProfileTab = 'overview' | 'bio' | 'facts' | 'style' | 'user' | 'rag' | 'image'

const REGENERATING_LABELS: Partial<Record<ProfileTab, string>> = {
  bio: '正在整理人物小传...',
  facts: '正在分析事实档案...',
  style: '正在分析说话风格...',
  user: '正在分析关于你...',
  rag: '正在构建记忆索引...',
  image: '正在识别图片...'
}

export default function ChatWindow({ activePerson, conversation, onSendMessage, emojis, isAiTyping, userAvatarPath, activeApiConfig, aliyunConfig, onUpdatePerson, onNewTopic, onProactiveChat }: ChatWindowProps) {
  const [input, setInput] = useState('')
  const [showEmojiPanel, setShowEmojiPanel] = useState(false)
  const [emojiPanelTab, setEmojiPanelTab] = useState<'wechat' | 'custom'>('wechat')
  const [qualityMode, setQualityMode] = useState<'fast' | 'deep' | 'extreme'>('deep')
  const [showProfilePanel, setShowProfilePanel] = useState(false)
  const [memoryChunks, setMemoryChunks] = useState<MemoryChunk[]>([])
  const [memoryQuery, setMemoryQuery] = useState('')
  const [memorySearching, setMemorySearching] = useState(false)
  const [memorySearchResults, setMemorySearchResults] = useState<Array<{ chunk: MemoryChunk; score: number }> | null>(null)
  const [memoryPage, setMemoryPage] = useState(0)
  const [imageDescriptions, setImageDescriptions] = useState<ImageDescription[]>([])
  const [activeTab, setActiveTab] = useState<ProfileTab>('overview')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [regenerating, setRegenerating] = useState(false)
  const [progressLabel, setProgressLabel] = useState('')
  const [stageElapsedSeconds, setStageElapsedSeconds] = useState(0)
  const [factsProgress, setFactsProgress] = useState<{ current: number; total: number } | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const currentEmbeddingModel = getAliyunEmbeddingModel(aliyunConfig)
  const imageCategoryCounts = summarizeImageCategories(imageDescriptions)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [conversation])

  useEffect(() => {
    if (!regenerating || !progressLabel) {
      setStageElapsedSeconds(0)
      return
    }
    const startedAt = Date.now()
    setStageElapsedSeconds(0)
    const timer = window.setInterval(() => {
      setStageElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [regenerating, progressLabel])

  useEffect(() => {
    if (showProfilePanel && activeTab === 'rag' && activePerson?.ragStatus === 'ready') {
      RagService.listChunks(activePerson.id).then(setMemoryChunks).catch(() => setMemoryChunks([]))
      setMemoryPage(0)
      setMemorySearchResults(null)
      setMemoryQuery('')
    }
  }, [showProfilePanel, activeTab, activePerson?.id, activePerson?.ragIndexedAt])

  useEffect(() => {
    if (!showProfilePanel || activeTab !== 'image' || !activePerson) {
      setImageDescriptions([])
      return
    }
    let cancelled = false
    ImageDescService.loadForPerson(activePerson.id)
      .then(descriptions => {
        if (!cancelled) setImageDescriptions(descriptions)
      })
      .catch(() => {
        if (!cancelled) setImageDescriptions([])
      })
    return () => { cancelled = true }
  }, [showProfilePanel, activeTab, activePerson?.id, activePerson?.imageDescUpdatedAt])

  const handleMemorySearch = async () => {
    if (!activePerson || !aliyunConfig?.apiKey || !memoryQuery.trim()) return
    if (activePerson.ragEmbeddingModel !== currentEmbeddingModel) {
      alert('向量模型已更换，请先完整重建记忆索引再搜索。')
      return
    }
    setMemorySearching(true)
    try {
      const results = await RagService.searchPreview(
        activePerson.id, memoryQuery, aliyunConfig, 10, activePerson.ragEmbeddingModel
      )
      setMemorySearchResults(results)
    } catch (err) {
      console.error('搜索失败:', err)
      alert('搜索失败：' + (err instanceof Error ? err.message : '未知错误'))
    } finally {
      setMemorySearching(false)
    }
  }

  const handleMemoryClearSearch = () => {
    setMemoryQuery('')
    setMemorySearchResults(null)
  }

  if (!activePerson) {
    return (
      <div className="chat-window empty">
        <div className="empty-state">
          <div className="empty-icon">
            <svg width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.3">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </div>
          <h2>欢迎使用虚拟伴聊</h2>
          <p>请先导入微信聊天记录来创建一个数字人</p>
          <p className="hint">或从左侧选择一个已有的数字人开始聊天</p>
        </div>
      </div>
    )
  }

  const handleSend = () => {
    const trimmed = input.trim()
    if (!trimmed) return
    onSendMessage(trimmed, false)
    setInput('')
    setShowEmojiPanel(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleEmojiClick = (emoji: { id: string; path: string; filename: string }) => {
    onSendMessage(`[表情包: ${emoji.filename}]`, true, emoji.path)
    setShowEmojiPanel(false)
  }

  const handleWechatEmojiClick = (name: string) => {
    setInput(previous => `${previous}[${name}]`)
  }

  const formatTime = (timestamp: string) => {
    const date = new Date(timestamp)
    const now = new Date()
    const isToday = date.toDateString() === now.toDateString()
    const hours = date.getHours().toString().padStart(2, '0')
    const minutes = date.getMinutes().toString().padStart(2, '0')
    if (isToday) return `${hours}:${minutes}`
    return `${date.getMonth() + 1}/${date.getDate()} ${hours}:${minutes}`
  }

  const renderAvatar = (path?: string, fallback?: string) => {
    if (path) {
      return (
        <img
          src={toLocalFileUrl(path)}
          alt=""
          className="avatar-img"
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = 'none'
          }}
        />
      )
    }
    return fallback || '?'
  }

  const currentProfileText = activeTab === 'bio'
    ? formatBiography(activePerson)
    : activeTab === 'facts'
    ? (activePerson.factsProfile || '')
    : activeTab === 'style'
    ? (activePerson.stylePersona || '')
    : activeTab === 'user'
    ? (activePerson.userPersona || '')
    : ''

  const currentStatus = activeTab === 'bio'
    ? activePerson.bioStatus
    : activeTab === 'facts'
    ? activePerson.factsProfileStatus
    : activeTab === 'style'
    ? activePerson.stylePersonaStatus
    : activeTab === 'user'
    ? activePerson.userPersonaStatus
    : activeTab === 'rag'
    ? activePerson.ragStatus
    : activeTab === 'image'
    ? activePerson.imageDescStatus
    : undefined

  const currentError = activeTab === 'bio'
    ? activePerson.bioError
    : activeTab === 'facts'
    ? activePerson.factsProfileError
    : activeTab === 'style'
    ? activePerson.stylePersonaError
    : activeTab === 'user'
    ? activePerson.userPersonaError
    : activeTab === 'rag'
    ? activePerson.ragError
    : activeTab === 'image'
    ? activePerson.imageDescError
    : undefined

  const currentUpdatedAt = activeTab === 'bio'
    ? activePerson.bioUpdatedAt
    : activeTab === 'facts'
    ? activePerson.factsProfileUpdatedAt
    : activeTab === 'style'
    ? activePerson.stylePersonaUpdatedAt
    : activeTab === 'user'
    ? activePerson.userPersonaUpdatedAt
    : activeTab === 'rag'
    ? activePerson.ragIndexedAt
    : activeTab === 'image'
    ? activePerson.imageDescUpdatedAt
    : undefined

  const openPanel = (tab: ProfileTab) => {
    setActiveTab(tab)
    const text = tab === 'bio' ? formatBiography(activePerson) : tab === 'facts' ? activePerson.factsProfile : tab === 'style' ? activePerson.stylePersona : tab === 'user' ? activePerson.userPersona : ''
    setDraft(text || '')
    setEditing(false)
    setShowProfilePanel(true)
  }

  const switchTab = (tab: ProfileTab) => {
    if (regenerating || editing) return
    setActiveTab(tab)
    const text = tab === 'bio' ? formatBiography(activePerson) : tab === 'facts' ? activePerson.factsProfile : tab === 'style' ? activePerson.stylePersona : tab === 'user' ? activePerson.userPersona : ''
    setDraft(text || '')
  }

  const handleSaveEdit = () => {
    if (activeTab === 'bio') {
      onUpdatePerson({
        ...activePerson,
        ...parseBiographyText(draft),
        bioUpdatedAt: new Date().toISOString(),
        bioStatus: 'ready',
        bioError: undefined
      })
    } else if (activeTab === 'facts') {
      onUpdatePerson({
        ...activePerson,
        factsProfile: draft,
        factsData: undefined,
        factsProfileUpdatedAt: new Date().toISOString(),
        factsProfileStatus: 'ready',
        bioStatus: 'pending'
      })
    } else if (activeTab === 'style') {
      onUpdatePerson({
        ...activePerson,
        stylePersona: draft,
        stylePersonaUpdatedAt: new Date().toISOString(),
        stylePersonaStatus: 'ready'
      })
    } else if (activeTab === 'user') {
      onUpdatePerson({
        ...activePerson,
        userPersona: draft,
        userPersonaUpdatedAt: new Date().toISOString(),
        userPersonaStatus: 'ready',
        bioStatus: 'pending'
      })
    }
    setEditing(false)
  }

  const handleRegenerate = async () => {
    const needAliyun = activeTab === 'rag'
    if (needAliyun) {
      if (!aliyunConfig?.apiKey) { alert('需要阿里云 API Key。请在设置页填写阿里云百炼的 Key。'); return }
    } else {
      if (!activeApiConfig?.apiKey) { alert('需要 DeepSeek API Key。请在设置页启用一个已填 Key 的分析接口。'); return }
    }
    setRegenerating(true)
    setProgressLabel('准备中...')
    setFactsProgress(null)
    const ac = new AbortController()
    abortControllerRef.current = ac
    try {
      if (activeTab === 'bio') {
        setProgressLabel('正在把详细档案整理成精简小传和当前状态...')
        const result = await BiographyService.generate(activePerson, activeApiConfig!, ac.signal)
        onUpdatePerson({
          ...activePerson,
          ...result,
          bioUpdatedAt: new Date().toISOString(),
          bioStatus: 'ready',
          bioError: undefined
        })
        setDraft(formatBiography(result))
      } else if (activeTab === 'facts') {
        const result = await FactsService.extract(
          activePerson.name,
          activePerson.chatHistory,
          activeApiConfig!,
          (p) => {
            if (p.stage === 'review') {
              setFactsProgress(null)
              setProgressLabel('批次已完成，正在对照原文审查并压缩核心档案（最后一步，可能较慢）')
            } else {
              setFactsProgress({ current: p.currentBatch, total: p.totalBatches })
              setProgressLabel(`已处理 ${p.currentBatch}/${p.totalBatches} 批`)
            }
          },
          ac.signal,
          qualityMode,
          activePerson.userName
        )
        if (!result.profile) { alert('没有提取到关于该角色的明确事实。请确认导入时选择的“对方”正确，或改用快速模式重试。'); return }
        onUpdatePerson({
          ...activePerson,
          factsProfile: result.profile,
          factsData: result.data,
          factsProfileUpdatedAt: new Date().toISOString(),
          factsProfileStatus: 'ready',
          factsProfileError: undefined,
          bioStatus: 'pending'
        })
        setDraft(result.profile)
      } else if (activeTab === 'style') {
        const style = await StyleService.extract(
          activePerson.name,
          activePerson.chatHistory,
          activeApiConfig!,
          (stage) => setProgressLabel(stage),
          ac.signal,
          activePerson.userName
        )
        if (!style) { alert('生成失败：未提取到风格特征，请重试。'); return }
        onUpdatePerson({
          ...activePerson,
          stylePersona: style,
          stylePersonaUpdatedAt: new Date().toISOString(),
          stylePersonaStatus: 'ready',
          stylePersonaError: undefined
        })
        setDraft(style)
      } else if (activeTab === 'user') {
        if (!activePerson.userName) {
          throw new Error('未指定用户名（你自己的名字），无法生成关于你的档案。请重新导入并选择"你"的名字。')
        }
        const userPersona = await UserPersonaService.extract(
          activePerson.userName,
          activePerson.name,
          activePerson.chatHistory,
          activeApiConfig!,
          (p) => {
            setFactsProgress({ current: p.currentBatch, total: p.totalBatches })
            setProgressLabel(`已处理 ${p.currentBatch}/${p.totalBatches} 批`)
          },
          ac.signal,
          qualityMode
        )
        if (!userPersona) { alert('生成失败：未提取到关于你的事实，请重试。'); return }
        onUpdatePerson({
          ...activePerson,
          userPersona,
          userPersonaUpdatedAt: new Date().toISOString(),
          userPersonaStatus: 'ready',
          userPersonaError: undefined,
          bioStatus: 'pending'
        })
        setDraft(userPersona)
      } else if (activeTab === 'rag') {
        const useIncremental = activePerson.ragStatus === 'ready' &&
          Boolean(activePerson.ragChunkCount && activePerson.ragChunkCount > 0) &&
          activePerson.ragEmbeddingModel === currentEmbeddingModel
        const result = useIncremental
          ? await RagService.buildIndexIncremental(
              activePerson,
              aliyunConfig!,
              (p) => {
                setFactsProgress(p.total > 0 ? { current: p.current, total: p.total } : null)
                setProgressLabel(p.stage)
              },
              ac.signal
            )
          : await RagService.buildIndex(
              activePerson,
              aliyunConfig!,
              (p) => {
                setFactsProgress(p.total > 0 ? { current: p.current, total: p.total } : null)
                setProgressLabel(p.stage)
              },
              ac.signal
            )
        onUpdatePerson({
          ...activePerson,
          ragChunkCount: result.chunkCount,
          ragIndexedAt: result.storedAt,
          ragEmbeddingModel: result.embeddingModel,
          ragStatus: 'ready',
          ragError: undefined
        })
      } else if (activeTab === 'image') {
        const descs = await ImageDescService.buildDescriptions(
          activePerson.id,
          activePerson.chatHistory,
          activeApiConfig!,
          (p) => {
            setFactsProgress({ current: p.current, total: p.total })
            setProgressLabel(p.stage)
          },
          ac.signal
        )
        onUpdatePerson({
          ...activePerson,
          imageDescCount: descs.length,
          imageDescUpdatedAt: new Date().toISOString(),
          imageDescStatus: 'ready',
          imageDescError: undefined
        })
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '未知错误'
      const wasAborted = errMsg.includes('已取消') || errMsg.includes('aborted') || ac.signal.aborted
      const update: Partial<DigitalPerson> = {}
      if (activeTab === 'bio') {
        update.bioStatus = wasAborted ? activePerson.bioStatus : 'failed'
        if (!wasAborted) update.bioError = errMsg
      } else if (activeTab === 'facts') {
        update.factsProfileStatus = wasAborted ? activePerson.factsProfileStatus : 'failed'
        if (!wasAborted) update.factsProfileError = errMsg
      } else if (activeTab === 'style') {
        update.stylePersonaStatus = wasAborted ? activePerson.stylePersonaStatus : 'failed'
        if (!wasAborted) update.stylePersonaError = errMsg
      } else if (activeTab === 'user') {
        update.userPersonaStatus = wasAborted ? activePerson.userPersonaStatus : 'failed'
        if (!wasAborted) update.userPersonaError = errMsg
      } else if (activeTab === 'rag') {
        update.ragStatus = wasAborted ? activePerson.ragStatus : 'failed'
        if (!wasAborted) update.ragError = errMsg
      } else if (activeTab === 'image') {
        update.imageDescStatus = wasAborted ? activePerson.imageDescStatus : 'failed'
        if (!wasAborted) update.imageDescError = errMsg
      }
      onUpdatePerson({ ...activePerson, ...update })
    } finally {
      setRegenerating(false)
      setFactsProgress(null)
      setProgressLabel('')
      abortControllerRef.current = null
    }
  }

  const handleCancelRegenerate = () => {
    abortControllerRef.current?.abort()
  }

  const handleLearnFromChat = async () => {
    if (!activePerson?.userName || !activeApiConfig?.apiKey) return
    setRegenerating(true)
    setProgressLabel('正在从对话中学习关于你的事实...')
    setFactsProgress(null)
    const ac = new AbortController()
    abortControllerRef.current = ac
    try {
      const { StorageService } = await import('../services/storage')
      const allConvs = await StorageService.loadAllConversations()
      const convs = allConvs[activePerson.id] || []
      if (convs.length === 0) {
        alert('还没有和这个数字人聊过天，没有对话可以学习。')
        return
      }
      const result = await UserPersonaService.learnFromConversations(
        activePerson.userName,
        activePerson.name,
        activePerson.userPersona || '',
        convs,
        activeApiConfig,
        ac.signal
      )
      if (!result) { alert('没有从对话中学到新事实。'); return }
      onUpdatePerson({
        ...activePerson,
        userPersona: result,
        userPersonaUpdatedAt: new Date().toISOString(),
        userPersonaStatus: 'ready',
        userPersonaError: undefined,
        bioStatus: 'pending'
      })
      setDraft(result)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '未知错误'
      if (!ac.signal.aborted) {
        onUpdatePerson({ ...activePerson, userPersonaStatus: 'failed', userPersonaError: errMsg })
      }
    } finally {
      setRegenerating(false)
      setFactsProgress(null)
      setProgressLabel('')
      abortControllerRef.current = null
    }
  }

  const handleIncrementalUpdate = async () => {
    if (!activeApiConfig?.apiKey || !activePerson.factsProfile || !activePerson.factsProfileUpdatedAt) return
    setRegenerating(true)
    setProgressLabel('增量更新中...')
    setFactsProgress(null)
    const ac = new AbortController()
    abortControllerRef.current = ac
    try {
      const result = await FactsService.extractIncremental(
        activePerson.name,
        activePerson.chatHistory,
        activePerson.factsProfileUpdatedAt,
        activePerson.factsProfile,
        activePerson.factsData,
        activeApiConfig,
        (p) => {
          if (p.stage === 'review') {
            setFactsProgress(null)
            setProgressLabel('新批次已完成，正在对照原文审查并压缩核心档案（最后一步，可能较慢）')
          } else if (p.totalBatches > 0) {
            setFactsProgress({ current: p.currentBatch, total: p.totalBatches })
            setProgressLabel(`增量更新 ${p.currentBatch}/${p.totalBatches} 批`)
          } else {
            setProgressLabel('没有新消息需要处理')
          }
        },
        ac.signal,
        activePerson.userName
      )
      onUpdatePerson({
        ...activePerson,
        factsProfile: result.profile,
        factsData: result.data,
        factsProfileUpdatedAt: new Date().toISOString(),
        factsProfileStatus: 'ready',
        factsProfileError: undefined,
        bioStatus: 'pending'
      })
      setDraft(result.profile)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '未知错误'
      if (!ac.signal.aborted) {
        onUpdatePerson({ ...activePerson, factsProfileStatus: 'failed', factsProfileError: errMsg })
      }
    } finally {
      setRegenerating(false)
      setFactsProgress(null)
      setProgressLabel('')
      abortControllerRef.current = null
    }
  }

  return (
    <div className="chat-window">
      <div className="chat-header">
        <div className="chat-header-avatar">
          {renderAvatar(activePerson.avatarPath, activePerson.name.charAt(0))}
        </div>
        <div className="chat-header-info">
          <h2>{activePerson.name}</h2>
          <span className={`chat-header-status ${isAiTyping ? 'typing' : ''}`}>
            {isAiTyping ? '对方正在输入中...' : activePerson.activeMode && activePerson.activeMode !== 'off' ? '可主动找你' : '在线'}
          </span>
        </div>
        <select
          value={activePerson.activeMode || 'off'}
          onChange={(e) => onUpdatePerson({ ...activePerson, activeMode: e.target.value as any })}
          style={{
            padding: '4px 8px', border: '1px solid #ddd', borderRadius: 4, fontSize: 12,
            background: '#fff', color: '#666', cursor: 'pointer', marginRight: 8
          }}
          title="数字人主动聊天频率"
        >
          <option value="off">主动聊天: 关</option>
          <option value="active">活跃 (3-5分)</option>
          <option value="normal">正常 (5-10分)</option>
          <option value="quiet">安静 (10-15分)</option>
        </select>
        <button
          onClick={onNewTopic}
          title="清空当前会话上下文，可选择先增量更新当前数字人"
          style={{
            padding: '5px 10px', border: '1px solid #ddd', borderRadius: 4,
            background: '#fff', color: '#666', cursor: 'pointer', fontSize: 12, marginRight: 8
          }}
        >＋ 新话题</button>
        {onProactiveChat && (
          <button
            onClick={onProactiveChat}
            title="让数字人主动说句话"
            style={{
              padding: '4px 10px', border: '1px solid #07c160', borderRadius: 4,
              background: '#fff', color: '#07c160', cursor: 'pointer', fontSize: 12, marginRight: 8
            }}
          >💬</button>
        )}
        <button
          onClick={() => openPanel('bio')}
          title="人物档案"
          style={{
            marginLeft: 'auto',
            padding: '6px 12px',
            background: 'transparent',
            border: '1px solid #ddd',
            borderRadius: 6,
            cursor: 'pointer',
            fontSize: 13,
            color: '#666',
            display: 'flex',
            alignItems: 'center',
            gap: 6
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="16" y1="13" x2="8" y2="13" />
            <line x1="16" y1="17" x2="8" y2="17" />
          </svg>
          人物档案
        </button>
      </div>

      <div className="chat-messages">
        {conversation.length === 0 ? (
          <div className="chat-start-hint">
            <p>开始和 {activePerson.name} 聊天吧！</p>
          </div>
        ) : (
          conversation.map(msg => (
            <div key={msg.id} className={`message-row ${msg.role === 'user' ? 'user' : 'assistant'}`}>
              <div className={`message-avatar ${msg.role === 'user' ? 'user-avatar' : ''}`}>
                {msg.role === 'user' ? (
                  renderAvatar(userAvatarPath, '我')
                ) : (
                  renderAvatar(activePerson.avatarPath, activePerson.name.charAt(0))
                )}
              </div>
              <div className="message-bubble-wrapper">
                {msg.content && !msg.isImage && !msg.isEmoji && (
                  <div className={`message-bubble ${msg.role}`}>
                    <p><WechatEmojiText text={msg.content} /></p>
                  </div>
                )}
                {msg.isEmoji && msg.emojiPath && (
                  <div className="message-emoji">
                    <img
                      src={toLocalFileUrl(msg.emojiPath)}
                      alt="表情包"
                      onError={(e) => {
                        const target = e.target as HTMLImageElement
                        target.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect fill="#f0f0f0" width="120" height="120" rx="8"/><text x="60" y="60" text-anchor="middle" fill="#999" font-size="13">表情包加载失败</text></svg>')
                      }}
                    />
                  </div>
                )}
                {msg.isImage && (
                  <div className="message-image">
                    {msg.imagePath ? (
                      <img
                        src={toLocalFileUrl(msg.imagePath)}
                        alt="图片"
                        onError={(e) => {
                          const target = e.target as HTMLImageElement
                          target.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect fill="#f0f0f0" width="240" height="180" rx="8"/><text x="120" y="85" text-anchor="middle" fill="#999" font-size="14">图片加载失败</text><text x="120" y="110" text-anchor="middle" fill="#bbb" font-size="11">文件不存在或无法访问</text></svg>')
                        }}
                      />
                    ) : (
                      <div style={{ width: 240, height: 180, background: '#f0f0f0', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#999', fontSize: 13 }}>
                        图片文件不存在
                      </div>
                    )}
                  </div>
                )}
                <span className="message-time">{formatTime(msg.timestamp)}</span>
              </div>
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      <div className="chat-input-area">
        {showEmojiPanel && (
          <div className="emoji-panel">
            <div className="emoji-panel-header">
              <div style={{ display: 'flex', gap: 12 }}>
                <button
                  onClick={() => setEmojiPanelTab('wechat')}
                  style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer', color: emojiPanelTab === 'wechat' ? '#07c160' : '#666', fontWeight: emojiPanelTab === 'wechat' ? 600 : 400 }}
                >微信表情</button>
                <button
                  onClick={() => setEmojiPanelTab('custom')}
                  style={{ padding: 0, border: 'none', background: 'none', cursor: 'pointer', color: emojiPanelTab === 'custom' ? '#07c160' : '#666', fontWeight: emojiPanelTab === 'custom' ? 600 : 400 }}
                >自定义表情包</button>
              </div>
              <button onClick={() => setShowEmojiPanel(false)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
            {emojiPanelTab === 'wechat' ? (
              <div className="emoji-grid wechat-emoji-grid">
                {WECHAT_EMOJIS.map(emoji => (
                  <div
                    key={emoji.name}
                    className="emoji-item"
                    title={emoji.name}
                    onClick={() => handleWechatEmojiClick(emoji.name)}
                  >
                    <img src={emoji.src} alt={`[${emoji.name}]`} />
                  </div>
                ))}
              </div>
            ) : emojis.length > 0 ? (
              <div className="emoji-grid">
                {emojis.map(emoji => (
                  <div
                    key={emoji.id}
                    className="emoji-item"
                    onClick={() => handleEmojiClick(emoji)}
                  >
                    <img
                      src={toLocalFileUrl(emoji.path)}
                      alt={emoji.filename}
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect fill="%23eee" width="60" height="60"/><text x="30" y="35" text-anchor="middle" fill="%23999" font-size="12">图片</text></svg>'
                      }}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p style={{ margin: 0, padding: 24, textAlign: 'center', color: '#999', fontSize: 12 }}>聊天记录里还没有导入自定义表情包</p>
            )}
          </div>
        )}

        <div className="chat-input-row">
          <button
            className={`emoji-toggle-btn ${showEmojiPanel ? 'active' : ''}`}
            onClick={() => setShowEmojiPanel(!showEmojiPanel)}
            title="表情包"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <path d="M8 14s1.5 2 4 2 4-2 4-2" />
              <line x1="9" y1="9" x2="9.01" y2="9" />
              <line x1="15" y1="9" x2="15.01" y2="9" />
            </svg>
          </button>
          <textarea
            className="chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`给 ${activePerson.name} 发消息...`}
            rows={1}
          />
          <button
            className="send-btn"
            onClick={handleSend}
            disabled={!input.trim()}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </div>
      </div>

      {showProfilePanel && (
        <div
          onClick={() => !regenerating && setShowProfilePanel(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.4)',
            zIndex: 100,
            display: 'flex',
            justifyContent: 'flex-end'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 520,
              maxWidth: '90vw',
              height: '100%',
              background: '#fff',
              padding: 24,
              overflowY: 'auto',
              boxShadow: '-4px 0 20px rgba(0,0,0,0.1)',
              display: 'flex',
              flexDirection: 'column'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>{activePerson.name} 的档案</h2>
              <button
                onClick={() => setShowProfilePanel(false)}
                disabled={regenerating}
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 22, color: '#999' }}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'flex', borderBottom: '1px solid #eee', marginBottom: 16, overflowX: 'auto', flexShrink: 0 }}>
              {(['bio', 'facts', 'style', 'user', 'rag', 'image'] as ProfileTab[]).map(tab => {
                const label = tab === 'bio' ? '人物小传' : tab === 'facts' ? '事实档案' : tab === 'style' ? '说话风格' : tab === 'user' ? '关于你' : tab === 'rag' ? '记忆库' : '图片识别'
                const isActive = activeTab === tab
                return (
                  <button
                    key={tab}
                    onClick={() => switchTab(tab)}
                    disabled={regenerating || editing}
                    style={{
                      padding: '10px',
                      background: 'transparent',
                      flex: '0 0 auto',
                      border: 'none',
                      borderBottom: isActive ? '2px solid #07c160' : '2px solid transparent',
                      color: isActive ? '#07c160' : '#666',
                      fontWeight: isActive ? 600 : 400,
                      cursor: (regenerating || editing) ? 'not-allowed' : 'pointer',
                      fontSize: 14
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>

            {currentUpdatedAt && (
              <p style={{ fontSize: 12, color: '#999', marginTop: 0, marginBottom: 12 }}>
                更新于 {new Date(currentUpdatedAt).toLocaleString()}
              </p>
            )}

            {activeTab === 'bio' && currentStatus === 'pending' && currentProfileText && (
              <div style={{ background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6, padding: 10, marginBottom: 12, fontSize: 13, color: '#d46b08' }}>
                详细档案已有更新，这份小传暂未用于聊天。请点击“重新生成小传”同步最新内容。
              </div>
            )}

            {currentStatus === 'failed' && currentError && (
              <div style={{ background: '#fef0f0', border: '1px solid #fbc4c4', borderRadius: 6, padding: 10, marginBottom: 12, fontSize: 13, color: '#c45656' }}>
                生成失败: {currentError}
              </div>
            )}

            {currentStatus === 'skipped' && (
              <div style={{ background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6, padding: 10, marginBottom: 12, fontSize: 13, color: '#d46b08' }}>
                上次分析未完成，或没有提取到可用内容。可以直接点击下方按钮重新生成；如果缺少 API 配置，请先完成配置。
              </div>
            )}

            {regenerating ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                <div className="loading-spinner" />
                <p>{REGENERATING_LABELS[activeTab] || '正在处理...'}</p>
                <p style={{ color: '#666', fontSize: 13, minHeight: 20 }}>{progressLabel}</p>
                {stageElapsedSeconds > 0 && (
                  <p style={{ color: '#999', fontSize: 12, margin: 0 }}>
                    本阶段已等待 {formatElapsedTime(stageElapsedSeconds)}
                  </p>
                )}
                {factsProgress && factsProgress.total > 0 && (
                  <div style={{ width: '80%', height: 6, background: '#eee', borderRadius: 3, overflow: 'hidden' }}>
                    <div style={{
                      width: `${Math.round((factsProgress.current / factsProgress.total) * 100)}%`,
                      height: '100%',
                      background: '#07c160',
                      transition: 'width 0.3s'
                    }} />
                  </div>
                )}
                <button
                  onClick={handleCancelRegenerate}
                  style={{
                    marginTop: 8,
                    padding: '6px 18px',
                    border: '1px solid #ff4d4f',
                    background: '#fff',
                    color: '#ff4d4f',
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontSize: 13
                  }}
                >
                  取消
                </button>
              </div>
            ) : editing ? (
              <>
                {activeTab === 'bio' && (
                  <p style={{ margin: '0 0 8px', fontSize: 12, color: '#888', lineHeight: 1.6 }}>
                    可直接修改三个部分；请保留【人物小传】【用户小传】【当前状态】标题。保存后立即用于聊天，重新生成会覆盖手动修改。
                  </p>
                )}
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  style={{
                    flex: 1,
                    minHeight: 300,
                    border: '1px solid #ddd',
                    borderRadius: 6,
                    padding: 12,
                    fontSize: 13,
                    fontFamily: 'inherit',
                    lineHeight: 1.6,
                    resize: 'vertical'
                  }}
                />
                <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
                  <button
                    onClick={() => {
                      setDraft(currentProfileText)
                      setEditing(false)
                    }}
                    style={{ padding: '8px 16px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer' }}
                  >
                    取消
                  </button>
                  <button
                    onClick={handleSaveEdit}
                    style={{ padding: '8px 16px', border: 'none', background: '#07c160', color: '#fff', borderRadius: 6, cursor: 'pointer' }}
                  >
                    保存
                  </button>
                </div>
              </>
            ) : activeTab === 'rag' ? (
              <>
                {activePerson.ragStatus !== 'ready' ? (
                  <>
                    <div style={{ flex: 1, background: '#f7f7f7', borderRadius: 6, padding: 20, fontSize: 13, lineHeight: 1.8, color: '#999' }}>
                      （暂无记忆索引，点击下方"生成"按钮开始构建）<br /><br />
                      记忆索引会把聊天记录切成片段并向量化，聊天时按语义匹配检索最相关的内容塞给 AI，解决"问具体事件 AI 瞎编"的问题。
                    </div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
                      <button
                        onClick={handleRegenerate}
                        disabled={!aliyunConfig?.apiKey}
                        style={{
                          padding: '8px 16px',
                          border: 'none',
                          background: aliyunConfig?.apiKey ? '#07c160' : '#ccc',
                          color: '#fff',
                          borderRadius: 6,
                          cursor: aliyunConfig?.apiKey ? 'pointer' : 'not-allowed'
                        }}
                        title={aliyunConfig?.apiKey ? '' : '请先在设置中配置阿里云 API Key'}
                      >
                        生成索引
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    {activePerson.ragEmbeddingModel !== currentEmbeddingModel && (
                      <div style={{ background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6, padding: 10, marginBottom: 10, fontSize: 12, color: '#d46b08' }}>
                        向量模型已切换为 {currentEmbeddingModel}。旧索引不能与新模型混用，请点击“完整重建”后再搜索。
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center', fontSize: 12, color: '#666' }}>
                      <span>共 {memoryChunks.length} 条片段</span>
                      <span style={{ color: '#ddd' }}>|</span>
                      <span>引擎 {currentEmbeddingModel}</span>
                      <button
                        onClick={handleRegenerate}
                        disabled={!aliyunConfig?.apiKey}
                        style={{ marginLeft: 'auto', padding: '4px 10px', border: '1px solid #07c160', background: '#fff', color: '#07c160', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}
                      >
                        {activePerson.ragEmbeddingModel !== currentEmbeddingModel
                          ? '完整重建'
                          : activePerson.ragStatus === 'ready' && activePerson.ragChunkCount ? '增量更新' : '生成索引'}
                      </button>
                    </div>

                    <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                      <input
                        type="text"
                        value={memoryQuery}
                        onChange={(e) => setMemoryQuery(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleMemorySearch() }}
                        placeholder="试试搜：养猫、上次去三亚..."
                        style={{ flex: 1, padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}
                      />
                      <button
                        onClick={handleMemorySearch}
                        disabled={!aliyunConfig?.apiKey || !memoryQuery.trim() || memorySearching || activePerson.ragEmbeddingModel !== currentEmbeddingModel}
                        style={{ padding: '6px 14px', border: 'none', background: '#07c160', color: '#fff', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}
                      >
                        {memorySearching ? '...' : '搜索'}
                      </button>
                      {memorySearchResults && (
                        <button
                          onClick={handleMemoryClearSearch}
                          style={{ padding: '6px 10px', border: '1px solid #ddd', background: '#fff', color: '#666', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}
                        >
                          清除
                        </button>
                      )}
                    </div>

                    <div style={{ flex: 1, overflowY: 'auto', border: '1px solid #eee', borderRadius: 6 }}>
                      {memorySearchResults ? (
                        memorySearchResults.length === 0 ? (
                          <p style={{ padding: 20, color: '#999', textAlign: 'center', fontSize: 13 }}>没有找到相关片段</p>
                        ) : (
                          memorySearchResults.map(({ chunk, score }, idx) => (
                            <div key={chunk.id} style={{ padding: 12, borderBottom: idx < memorySearchResults.length - 1 ? '1px solid #f0f0f0' : 'none' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 11, color: '#999' }}>
                                <span style={{
                                  padding: '2px 8px',
                                  background: score >= 0.6 ? '#e6f7e6' : score >= 0.4 ? '#fff7e6' : '#fef0f0',
                                  color: score >= 0.6 ? '#07c160' : score >= 0.4 ? '#d46b08' : '#c45656',
                                  borderRadius: 10,
                                  fontWeight: 600
                                }}>
                                  ⭐ {score.toFixed(2)}
                                </span>
                                <span>{chunk.startTimestamp.slice(0, 10)}</span>
                                <span>{chunk.senderNames.join(' · ')}</span>
                              </div>
                              <pre style={{ margin: 0, fontSize: 12, fontFamily: 'inherit', whiteSpace: 'pre-wrap', color: '#333', lineHeight: 1.6 }}>
                                {chunk.text}
                              </pre>
                            </div>
                          ))
                        )
                      ) : (
                        <>
                          {memoryChunks.slice(memoryPage * 50, (memoryPage + 1) * 50).map((chunk, idx, arr) => (
                            <div key={chunk.id} style={{ padding: 12, borderBottom: idx < arr.length - 1 ? '1px solid #f0f0f0' : 'none' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 11, color: '#999' }}>
                                <span>{chunk.startTimestamp.slice(0, 10)}</span>
                                <span>{chunk.senderNames.join(' · ')}</span>
                              </div>
                              <pre style={{ margin: 0, fontSize: 12, fontFamily: 'inherit', whiteSpace: 'pre-wrap', color: '#333', lineHeight: 1.6 }}>
                                {chunk.text.length > 200 ? chunk.text.slice(0, 200) + '...' : chunk.text}
                              </pre>
                            </div>
                          ))}
                          {memoryChunks.length > 50 && (
                            <div style={{ display: 'flex', justifyContent: 'center', gap: 8, padding: 10, borderTop: '1px solid #f0f0f0' }}>
                              <button
                                onClick={() => setMemoryPage(p => Math.max(0, p - 1))}
                                disabled={memoryPage === 0}
                                style={{ padding: '4px 12px', border: '1px solid #ddd', background: '#fff', borderRadius: 4, cursor: memoryPage === 0 ? 'not-allowed' : 'pointer', fontSize: 12, color: memoryPage === 0 ? '#ccc' : '#666' }}
                              >
                                上一页
                              </button>
                              <span style={{ fontSize: 12, color: '#999', alignSelf: 'center' }}>
                                {memoryPage + 1} / {Math.ceil(memoryChunks.length / 50)}
                              </span>
                              <button
                                onClick={() => setMemoryPage(p => Math.min(Math.ceil(memoryChunks.length / 50) - 1, p + 1))}
                                disabled={(memoryPage + 1) * 50 >= memoryChunks.length}
                                style={{ padding: '4px 12px', border: '1px solid #ddd', background: '#fff', borderRadius: 4, cursor: (memoryPage + 1) * 50 >= memoryChunks.length ? 'not-allowed' : 'pointer', fontSize: 12, color: (memoryPage + 1) * 50 >= memoryChunks.length ? '#ccc' : '#666' }}
                              >
                                下一页
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </>
                )}
              </>
            ) : activeTab === 'image' ? (
              <>
                <div style={{ flex: 1, background: '#f7f7f7', borderRadius: 6, padding: 20, fontSize: 13, lineHeight: 1.8, color: '#333' }}>
                  {activePerson.imageDescStatus === 'ready' && activePerson.imageDescCount !== undefined ? (
                    <>
                      <div style={{ fontSize: 24, color: '#07c160', fontWeight: 600 }}>
                        {activePerson.imageDescCount} 张图片已识别
                      </div>
                      {imageCategoryCounts.length > 0 && (
                        <div style={{ marginTop: 16 }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {imageCategoryCounts.map(({ category, count }) => (
                              <span key={category} style={{ padding: '4px 10px', background: '#fff', border: '1px solid #e5e5e5', borderRadius: 12, fontSize: 12 }}>
                                {category} {count} 张
                              </span>
                            ))}
                          </div>
                          <p style={{ color: '#999', fontSize: 11, marginTop: 8, marginBottom: 0 }}>
                            按识别描述自动归类，每张图片计入一个主要类别
                          </p>
                        </div>
                      )}
                      <p style={{ marginTop: 12, color: '#666' }}>
                        AI 知道每张图的内容（一只橘猫、一份外卖等），聊天时根据话题选合适的图发送。
                      </p>
                      <p style={{ color: '#999', fontSize: 12, marginTop: 8 }}>
                        识别引擎：{activeApiConfig && isOfficialDeepSeekConfig(activeApiConfig)
                          ? 'DeepSeek deepseek-flash（图片专用）'
                          : `DeepSeek ${activeApiConfig?.model || 'deepseek-flash'}`}
                      </p>
                    </>
                  ) : (
                    <p style={{ color: '#999' }}>
                      （暂无图片识别结果，点击下方"生成"按钮开始）<br /><br />
                      会调用 DeepSeek 图片识别给{activePerson.name}发过的每张图打描述，缓存起来。聊天时 AI 能按内容选图，比如对方问"你家猫长啥样"，AI 就发出对应那张图。
                    </p>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
                  <button
                    onClick={handleRegenerate}
                    disabled={!activeApiConfig?.apiKey}
                    style={{
                      padding: '8px 16px',
                      border: 'none',
                      background: activeApiConfig?.apiKey ? '#07c160' : '#ccc',
                      color: '#fff',
                      borderRadius: 6,
                      cursor: activeApiConfig?.apiKey ? 'pointer' : 'not-allowed'
                    }}
                    title={activeApiConfig?.apiKey ? '' : '请先在设置中启用 DeepSeek 分析接口'}
                  >
                    {activePerson.imageDescStatus === 'ready' ? '重新识别' : '生成识别'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{
                  flex: 1,
                  background: '#f7f7f7',
                  borderRadius: 6,
                  padding: 16,
                  fontSize: 13,
                  lineHeight: 1.7,
                  overflowY: 'auto',
                  color: currentProfileText ? '#333' : '#999'
                }}>
                  {currentProfileText ? (
                    <div dangerouslySetInnerHTML={{ __html: renderMarkdown(currentProfileText) }} />
                  ) : (
                    activeTab === 'bio' ? '（暂无人物小传。请先生成事实档案或“关于你”档案，再点击下方“生成”；详细事实会继续保留，具体旧事仍由记忆检索提供。）'
                    : activeTab === 'facts' ? '（暂无事实档案，点击下方"生成"按钮开始分析）'
                    : activeTab === 'style' ? '（暂无风格档案，点击下方"生成"按钮开始分析）'
                    : activeTab === 'user' ? (activePerson.userName
                        ? `（暂无关于"${activePerson.userName}"的档案，点击下方"生成"按钮开始分析）`
                        : null)
                    : ''
                  )}
                  {activeTab === 'user' && !activePerson.userName && !currentProfileText && (
                    <div>
                      <p style={{ marginBottom: 8 }}>请选择"你"在聊天记录里的名字：</p>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <select
                          id="set-username-select"
                          defaultValue=""
                          style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}
                        >
                          <option value="" disabled>选择...</option>
                          {[...new Set(activePerson.chatHistory.map(m => m.senderName))]
                            .filter(n => n !== activePerson.name)
                            .map(n => <option key={n} value={n}>{n}</option>)}
                        </select>
                        <button
                          onClick={() => {
                            const sel = (document.getElementById('set-username-select') as HTMLSelectElement)?.value
                            if (sel) onUpdatePerson({ ...activePerson, userName: sel })
                          }}
                          style={{ padding: '6px 14px', border: 'none', background: '#07c160', color: '#fff', borderRadius: 4, cursor: 'pointer', fontSize: 13 }}
                        >
                          确认
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
                  <button
                    onClick={() => {
                      setDraft(currentProfileText)
                      setEditing(true)
                    }}
                    style={{ padding: '8px 16px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer' }}
                  >
                    手动编辑
                  </button>
                  {(activeTab === 'facts' || activeTab === 'user') && (
                    <>
                      <span style={{ fontSize: 11, color: '#bbb' }}>精度</span>
                      <button onClick={() => setQualityMode('fast')} style={{
                        padding: '4px 8px', border: qualityMode === 'fast' ? '2px solid #07c160' : '1px solid #ddd',
                        borderRadius: 4, cursor: 'pointer', fontSize: 11, background: '#fff',
                        fontWeight: qualityMode === 'fast' ? 600 : 400, color: qualityMode === 'fast' ? '#07c160' : '#999'
                      }}>⚡</button>
                      <button onClick={() => setQualityMode('deep')} style={{
                        padding: '4px 8px', border: qualityMode === 'deep' ? '2px solid #1890ff' : '1px solid #ddd',
                        borderRadius: 4, cursor: 'pointer', fontSize: 11, background: '#fff',
                        fontWeight: qualityMode === 'deep' ? 600 : 400, color: qualityMode === 'deep' ? '#1890ff' : '#999'
                      }}>🔍</button>
                      <button onClick={() => setQualityMode('extreme')} style={{
                        padding: '4px 8px', border: qualityMode === 'extreme' ? '2px solid #722ed1' : '1px solid #ddd',
                        borderRadius: 4, cursor: 'pointer', fontSize: 11, background: '#fff',
                        fontWeight: qualityMode === 'extreme' ? 600 : 400, color: qualityMode === 'extreme' ? '#722ed1' : '#999'
                      }}>🔬</button>
                    </>
                  )}
                  {activeTab === 'user' && activePerson.userName && activePerson.userPersona && (
                    <button
                      onClick={handleLearnFromChat}
                      disabled={!activeApiConfig?.apiKey}
                      style={{
                        padding: '8px 16px',
                        border: '1px solid #1890ff',
                        background: '#fff',
                        color: '#1890ff',
                        borderRadius: 6,
                        cursor: activeApiConfig?.apiKey ? 'pointer' : 'not-allowed'
                      }}
                      title="从最近的聊天对话中学习关于你的新事实"
                    >
                      从对话学习
                    </button>
                  )}
                  {activeTab === 'facts' && activePerson.factsProfile && activePerson.factsProfileUpdatedAt && (
                    <button
                      onClick={handleIncrementalUpdate}
                      disabled={!activeApiConfig?.apiKey}
                      style={{
                        padding: '8px 16px',
                        border: '1px solid #07c160',
                        background: '#fff',
                        color: '#07c160',
                        borderRadius: 6,
                        cursor: activeApiConfig?.apiKey ? 'pointer' : 'not-allowed'
                      }}
                      title="只分析上次更新后的新消息"
                    >
                      增量更新
                    </button>
                  )}
                  <button
                    onClick={handleRegenerate}
                    disabled={!activeApiConfig?.apiKey || (activeTab === 'user' && !activePerson.userName)}
                    style={{
                      padding: '8px 16px',
                      border: 'none',
                      background: (activeApiConfig?.apiKey && !(activeTab === 'user' && !activePerson.userName)) ? '#07c160' : '#ccc',
                      color: '#fff',
                      borderRadius: 6,
                      cursor: activeApiConfig?.apiKey ? 'pointer' : 'not-allowed'
                    }}
                    title={activeApiConfig?.apiKey ? '' : '请先在设置中配置 API Key'}
                  >
                    {activeTab === 'bio' ? (currentProfileText ? '重新生成小传' : '生成小传') : currentProfileText ? '重新生成' : '生成'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
