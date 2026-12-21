import { useState, useRef } from 'react'
import { ChatMessage, DigitalPerson } from '../types'
import { StorageService } from '../services/storage'
import { FactsService } from '../services/facts'
import { StyleService } from '../services/style'
import { RagService } from '../services/rag'
import { UserPersonaService } from '../services/userPersona'
import { ImageDescService } from '../services/imageDesc'
import { saveCheckpoint, loadCheckpoint, deleteCheckpoint, runDynamicTaskPool } from '../services/concurrent'
import { getAliyunEmbeddingModel } from '../services/aliyun'
import { mergeChatHistory } from '../services/chatHistory'

interface ImportPageProps {
  onImportComplete: (person: DigitalPerson) => void
  existingPersons: DigitalPerson[]
  onExtractingChange?: (extracting: boolean) => void
}

type ImportStep = 'select' | 'exporting' | 'parsing' | 'select-person' | 'extracting' | 'done'
type ImportMode = 'create' | 'update'

export interface AnalysisOption {
  key: string
  label: string
  icon: string
  desc: string
  estimate: string
  provider: 'deepseek' | 'aliyun'
  needsUserName: boolean
  defaultOn: boolean
}

export const ANALYSIS_OPTIONS: AnalysisOption[] = [
  { key: 'facts', label: '事实档案', icon: '📋', desc: 'AI 知道这个人的具体事实（养猫、做产品经理等）', estimate: '4-7 分钟，按量计费', provider: 'deepseek', needsUserName: false, defaultOn: false },
  { key: 'style', label: '说话风格', icon: '🎭', desc: 'AI 模仿这个人的语气、口头禅、连发习惯', estimate: '5-10 秒，按量计费', provider: 'deepseek', needsUserName: false, defaultOn: false },
  { key: 'user', label: '关于你', icon: '👤', desc: 'AI 知道对面那个"你"是谁（你的工作、爱好等）', estimate: '3-5 分钟，按量计费', provider: 'deepseek', needsUserName: true, defaultOn: false },
  { key: 'rag', label: '记忆索引', icon: '🧠', desc: 'AI 能查到"以前说过的具体事"，不再瞎编', estimate: '1-3 分钟，按量计费', provider: 'aliyun', needsUserName: false, defaultOn: false },
  { key: 'image', label: '图片识别', icon: '🖼️', desc: 'AI 知道每张照片图的内容，能按话题选图发', estimate: '每张 2-4 秒，按量计费', provider: 'deepseek', needsUserName: false, defaultOn: false },
  { key: 'emoji', label: '表情包识别', icon: '😀', desc: 'AI 知道每个表情包的内容，按语境精准发送', estimate: '每张 2-4 秒，按量计费', provider: 'deepseek', needsUserName: false, defaultOn: false },
]

export function partitionAnalysisKeys(keys: Iterable<string>) {
  const selected = Array.from(keys)
  return {
    deepseek: selected.filter(key => ANALYSIS_OPTIONS.find(option => option.key === key)?.provider === 'deepseek'),
    aliyun: selected.filter(key => ANALYSIS_OPTIONS.find(option => option.key === key)?.provider === 'aliyun')
  }
}

export default function ImportPage({ onImportComplete, existingPersons, onExtractingChange }: ImportPageProps) {
  const [importMode, setImportMode] = useState<ImportMode>('create')
  const [step, setStep] = useState<ImportStep>('select')
  const [updateTargetId, setUpdateTargetId] = useState<string>('')
  const [parsedData, setParsedData] = useState<{
    messages: ChatMessage[]
    participants: string[]; participantAvatars: Record<string, string>
    extractedEmojis: Array<{ id: string; path: string; filename: string }>; dirPath: string
    selfNames: string[]
  } | null>(null)
  const [selectedPerson, setSelectedPerson] = useState<string>('')
  const [userName, setUserName] = useState<string>('')
  const [personName, setPersonName] = useState('')
  const [error, setError] = useState('')
  const [includeBothSides, setIncludeBothSides] = useState(true)
  const [selectedAnalysis, setSelectedAnalysis] = useState<Set<string>>(
    new Set(ANALYSIS_OPTIONS.filter(o => o.defaultOn).map(o => o.key))
  )
  const [extractProgress, setExtractProgress] = useState<{ current: number; total: number; stage: string } | null>(null)
  const [mergeStats, setMergeStats] = useState<{ newCount: number; existingCount: number; updatedCount: number } | null>(null)
  const [qualityMode, setQualityMode] = useState<'fast' | 'deep' | 'extreme'>('fast')
  const [dsKeyCount, setDsKeyCount] = useState(0)
  const abortControllerRef = useRef<AbortController | null>(null)
  const [phaseProgress, setPhaseProgress] = useState<Record<string, { current: number; total: number; status: string }>>({})
  const [taskWorkers, setTaskWorkers] = useState<Record<string, number>>({})

  const applyImportResult = async (result: any) => {
    if (!result.messages || !result.participants || result.participants.length === 0) {
      setError('未能解析出聊天记录，请确认导出格式正确。')
      setStep('select')
      return
    }
    const selfNames = Array.isArray(result.selfNames) ? result.selfNames : []
    setParsedData({
      messages: result.messages, participants: result.participants,
      participantAvatars: result.participantAvatars || {},
      extractedEmojis: result.extractedEmojis || [], dirPath: result.dirPath,
      selfNames
    })
    setSelectedPerson('')
    setPersonName('')
    setUserName(selfNames[0] || '')
    const st = await StorageService.loadSettings()
    setDsKeyCount(st.apiConfigs.filter(c => c.isActive && c.apiKey.trim()).length)
    setStep('select-person')
  }

  const handleSelectDir = async () => {
    try {
      setError('')
      setStep('parsing')
      const result = await window.electronAPI.selectWeChatDataDir()
      if (!result) { setStep('select'); return }
      if (result.type === 'error') { setError(result.error || '解析失败'); setStep('select'); return }
      await applyImportResult(result)
    } catch (err) {
      setError('解析失败: ' + (err instanceof Error ? err.message : '未知错误'))
      setStep('select')
    }
  }

  const handleStartExport = async () => {
    try {
      setError('')
      setStep('exporting')
      const result = await window.electronAPI.startWechatExport()
      if (!result || result.type === 'cancelled') { setStep('select'); return }
      if (result.type === 'error') { setError(result.error || '自动导入失败'); setStep('select'); return }
      await applyImportResult(result)
    } catch (err) {
      setError('自动导入失败: ' + (err instanceof Error ? err.message : '未知错误'))
      setStep('select')
    }
  }

  const handlePersonChange = (val: string) => {
    setSelectedPerson(val)
    if (parsedData) {
      const knownSelf = parsedData.selfNames.find(name => name !== val)
      if (knownSelf) {
        setUserName(knownSelf)
        return
      }
      const others = parsedData.participants.filter(p => p !== val)
      if (others.length > 0) {
        const counts = others.map(p => ({ name: p, count: parsedData.messages.filter(m => m.senderName === p).length }))
        counts.sort((a, b) => b.count - a.count)
        setUserName(counts[0].name)
      } else { setUserName('') }
    }
  }

  const toggleAnalysis = (key: string) => {
    setSelectedAnalysis(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next })
  }

  const buildPerson = async (): Promise<DigitalPerson | null> => {
    if (!parsedData) return null
    const targetName = personName || selectedPerson
    if (!targetName) { setError('请选择或输入数字人名称'); return null }

    if (importMode === 'create') {
      if (existingPersons.some(p => p.name === targetName)) {
        setError(`数字人"${targetName}"已存在，请使用其他名称或切换到"更新已有数字人"模式`); return null
      }
    }

    const personMessages = includeBothSides
      ? parsedData.messages.filter(m => m.senderName === selectedPerson || m.senderName === userName)
      : parsedData.messages.filter(m => m.senderName === selectedPerson)

    if (personMessages.length === 0) { setError('未找到聊天记录'); return null }

    if (importMode === 'create') {
      const appDataPath = await window.electronAPI.getAppDataPath()
      let avatarPath: string | undefined
      const originalAvatarPath = parsedData.participantAvatars[selectedPerson]
      if (originalAvatarPath) {
        try {
          const filename = originalAvatarPath.split(/[/\\]/).pop() || `avatar-${Date.now()}.jpg`
          const copied = await window.electronAPI.copyFile(originalAvatarPath, `${appDataPath}/avatars`, filename)
          avatarPath = copied !== null ? copied : originalAvatarPath
        } catch { avatarPath = originalAvatarPath }
      }
      for (const emoji of parsedData.extractedEmojis) {
        try { await window.electronAPI.copyFile(emoji.path, `${appDataPath}/emojis`, emoji.filename) } catch {}
      }
      return {
        id: crypto.randomUUID(), name: targetName, avatarPath, chatHistory: personMessages,
        styleDescription: '', createdAt: new Date().toISOString(), sourceFile: parsedData.dirPath,
        userName: userName || undefined,
        factsProfileStatus: 'pending', stylePersonaStatus: 'pending', ragStatus: 'pending',
        userPersonaStatus: 'pending', imageDescStatus: 'pending'
      }
    } else {
      const existing = existingPersons.find(p => p.id === updateTargetId)
      if (!existing) { setError('未找到要更新的数字人'); return null }

      const mergeResult = mergeChatHistory(existing.chatHistory, personMessages)
      setMergeStats({
        newCount: mergeResult.newCount,
        existingCount: mergeResult.existingCount,
        updatedCount: mergeResult.updatedCount
      })

      if (mergeResult.newCount === 0 && mergeResult.updatedCount === 0) {
        setError('没有新的聊天记录或媒体附件需要合并（所有消息都已存在）')
        return null
      }

      const appDataPath = await window.electronAPI.getAppDataPath()
      for (const emoji of parsedData.extractedEmojis) {
        try { await window.electronAPI.copyFile(emoji.path, `${appDataPath}/emojis`, emoji.filename) } catch {}
      }

      return {
        ...existing,
        name: targetName,
        chatHistory: mergeResult.messages,
        sourceFile: parsedData.dirPath,
        imageDescStatus: mergeResult.imageChangedCount > 0 ? 'pending' : existing.imageDescStatus,
        createdAt: new Date().toISOString()
      }
    }
  }

  const handleCreateOnly = async () => {
    const person = await buildPerson()
    if (!person) return
    onImportComplete(person)
    setStep('done')
  }

  const handleCreateAndAnalyze = async () => {
    const person = await buildPerson()
    if (!person) return

    if (selectedAnalysis.size === 0) { onImportComplete(person); setStep('done'); return }

    const settings = await StorageService.loadSettings()
    const aliyunConfig = settings.aliyunConfig

    const { deepseek: needsDeepSeek, aliyun: needsAliyun } = partitionAnalysisKeys(selectedAnalysis)

    const dsKeys = settings.apiConfigs.filter(c => c.isActive && c.apiKey.trim())
    if (needsDeepSeek.length > 0 && dsKeys.length === 0) {
      const labels = needsDeepSeek.map(k => ANALYSIS_OPTIONS.find(o => o.key === k)?.label).join('、')
      setError(`要生成「${labels}」需要 DeepSeek API Key。请在设置页启用一个已填 Key 的分析接口，或取消勾选这些项。`)
      setStep('select-person'); return
    }
    if (needsAliyun.length > 0 && !aliyunConfig?.apiKey) {
      const labels = needsAliyun.map(k => ANALYSIS_OPTIONS.find(o => o.key === k)?.label).join('、')
      setError(`要生成「${labels}」需要阿里云 API Key。请在设置页填写阿里云百炼的 Key，或取消勾选这些项。`)
      setStep('select-person'); return
    }

    // Checkpoint: resume from saved state
    const ckKey = `import-${person.id}`
    const saved = await loadCheckpoint<DigitalPerson>(ckKey)
    const completedKeys = new Set<string>()
    if (saved) {
      if (saved.factsProfileStatus === 'ready' && saved.factsProfile) { person.factsProfile = saved.factsProfile; person.factsData = saved.factsData; person.factsProfileUpdatedAt = saved.factsProfileUpdatedAt; person.factsProfileStatus = 'ready'; completedKeys.add('facts') }
      if (saved.stylePersonaStatus === 'ready' && saved.stylePersona) { person.stylePersona = saved.stylePersona; person.stylePersonaUpdatedAt = saved.stylePersonaUpdatedAt; person.stylePersonaStatus = 'ready'; completedKeys.add('style') }
      if (saved.userPersonaStatus === 'ready' && saved.userPersona) { person.userPersona = saved.userPersona; person.userPersonaUpdatedAt = saved.userPersonaUpdatedAt; person.userPersonaStatus = 'ready'; completedKeys.add('user') }
      if (saved.ragStatus === 'ready' && saved.ragEmbeddingModel === getAliyunEmbeddingModel(aliyunConfig)) {
        person.ragChunkCount = saved.ragChunkCount
        person.ragIndexedAt = saved.ragIndexedAt
        person.ragEmbeddingModel = saved.ragEmbeddingModel
        person.ragStatus = 'ready'
        completedKeys.add('rag')
      }
      if (saved.imageDescStatus === 'ready') { person.imageDescCount = saved.imageDescCount; person.imageDescUpdatedAt = saved.imageDescUpdatedAt; person.imageDescStatus = 'ready'; completedKeys.add('image') }
      if (saved.emojiDescStatus === 'ready') { person.emojiDescCount = saved.emojiDescCount; person.emojiDescUpdatedAt = saved.emojiDescUpdatedAt; person.emojiDescStatus = 'ready'; completedKeys.add('emoji') }
    }

    setStep('extracting')
    setTaskWorkers({})
    onExtractingChange?.(true)
    const ac = new AbortController()
    abortControllerRef.current = ac

    const steps = Array.from(selectedAnalysis)
    const { deepseek: dsGroup, aliyun: aliyunGroup } = partitionAnalysisKeys(
      steps.filter(key => !completedKeys.has(key))
    )

    const markFailed = (key: string, msg: string) => {
      if (key === 'facts') { person.factsProfileStatus = 'failed'; person.factsProfileError = msg }
      else if (key === 'style') { person.stylePersonaStatus = 'failed'; person.stylePersonaError = msg }
      else if (key === 'user') { person.userPersonaStatus = 'failed'; person.userPersonaError = msg }
      else if (key === 'rag') { person.ragStatus = 'failed'; person.ragError = msg }
      else if (key === 'image') { person.imageDescStatus = 'failed'; person.imageDescError = msg }
      else if (key === 'emoji') { person.emojiDescStatus = 'failed'; person.emojiDescError = msg }
    }

    const stepIndex = (key: string) => steps.indexOf(key) + 1

    // Group A: 每个 Key 一条队列；同 Key 串行，不同 Key 并行。
    const runDsGroup = async () => {
      const runTask = async (key: string, myConfig: typeof dsKeys[number] | undefined) => {
        if (!myConfig?.apiKey || ac.signal.aborted) return
        setPhaseProgress(p => ({ ...p, [key]: { current: 0, total: 0, status: 'running' } }))
        try {
            if (key === 'facts') {
              person.factsProfileStatus = 'extracting'
              const result = await FactsService.extract(
                person.name, person.chatHistory, myConfig,
                (p) => setPhaseProgress(prev => ({
                  ...prev,
                  facts: {
                    current: p.currentBatch,
                    total: p.totalBatches,
                    status: p.stage === 'review' ? 'review' : 'running'
                  }
                })),
                ac.signal, qualityMode, person.userName
              )
              if (result.profile) {
                person.factsProfile = result.profile; person.factsData = result.data; person.factsProfileUpdatedAt = new Date().toISOString(); person.factsProfileStatus = 'ready'
              } else {
                person.factsProfileStatus = 'skipped'
              }
            } else if (key === 'style') {
              person.stylePersonaStatus = 'extracting'
              const style = await StyleService.extract(
                person.name, person.chatHistory, myConfig,
                (stage) => setPhaseProgress(prev => ({ ...prev, style: { current: 0, total: 1, status: 'running' } })),
                ac.signal, person.userName
              )
              if (style) {
                person.stylePersona = style; person.stylePersonaUpdatedAt = new Date().toISOString(); person.stylePersonaStatus = 'ready'
              } else {
                person.stylePersonaStatus = 'skipped'
              }
            } else if (key === 'user' && person.userName) {
              person.userPersonaStatus = 'extracting'
              const userPersona = await UserPersonaService.extract(
                person.userName, person.name, person.chatHistory, myConfig,
                (p) => setPhaseProgress(prev => ({ ...prev, user: { current: p.currentBatch, total: p.totalBatches, status: 'running' } })),
                ac.signal, qualityMode
              )
              if (userPersona) {
                person.userPersona = userPersona; person.userPersonaUpdatedAt = new Date().toISOString(); person.userPersonaStatus = 'ready'
              } else {
                person.userPersonaStatus = 'skipped'
              }
            } else if (key === 'image') {
              const hasImages = person.chatHistory.some(m => m.isImage && m.imagePath)
              if (hasImages) {
                person.imageDescStatus = 'extracting'
                const descs = await ImageDescService.buildDescriptions(
                  person.id, person.chatHistory, myConfig,
                  (p) => setPhaseProgress(prev => ({ ...prev, image: { current: p.current, total: p.total, status: 'running' } })),
                  ac.signal
                )
                person.imageDescCount = descs.length
                person.imageDescUpdatedAt = new Date().toISOString()
                person.imageDescStatus = 'ready'
              } else {
                person.imageDescCount = 0
                person.imageDescStatus = 'skipped'
                person.imageDescError = undefined
              }
            } else if (key === 'emoji') {
              const emojiPaths = [...new Set(person.chatHistory.filter(m => m.isEmoji && m.emojiPath).map(m => m.emojiPath!))]
              if (emojiPaths.length > 0) {
                person.emojiDescStatus = 'extracting'
                const { EmojiDescService } = await import('../services/emojiDesc')
                const emojiDescs = await EmojiDescService.buildDescriptions(
                  person.id, emojiPaths, myConfig,
                  (p) => setPhaseProgress(prev => ({ ...prev, emoji: { current: p.current, total: p.total, status: 'running' } })),
                  ac.signal
                )
                person.emojiDescCount = emojiDescs.length
                person.emojiDescUpdatedAt = new Date().toISOString()
                person.emojiDescStatus = 'ready'
              } else {
                person.emojiDescCount = 0
                person.emojiDescStatus = 'skipped'
                person.emojiDescError = undefined
              }
            }
            setPhaseProgress(p => ({ ...p, [key]: { current: 1, total: 1, status: 'done' } }))
          } catch (err) {
            const msg = err instanceof Error ? err.message : '未知错误'
            if (!(msg.includes('已取消') || ac.signal.aborted)) {
              markFailed(key, msg)
              setPhaseProgress(p => ({ ...p, [key]: { current: 0, total: 0, status: 'failed' } }))
            }
          }
      }
      await runDynamicTaskPool(dsGroup, dsKeys, async (key, myConfig) => {
        const workerIndex = dsKeys.indexOf(myConfig) + 1
        setTaskWorkers(prev => ({ ...prev, [key]: workerIndex }))
        await runTask(key, myConfig)
      }, ac.signal)
      if (!ac.signal.aborted) {
        await saveCheckpoint(ckKey, { ...person }).catch(e => console.error('[checkpoint] save failed:', e))
      }
    }

    // Group B: Aliyun (run sequentially within group)
    const runAliyunGroup = async () => {
      for (const key of aliyunGroup) {
        if (ac.signal.aborted) return
        setPhaseProgress(p => ({ ...p, [key]: { current: 0, total: 0, status: 'running' } }))
        try {
          if (key === 'rag' && aliyunConfig?.apiKey) {
            const useIncremental = importMode === 'update' &&
              person.ragStatus === 'ready' &&
              person.ragEmbeddingModel === getAliyunEmbeddingModel(aliyunConfig)
            person.ragStatus = 'extracting'
            const result = useIncremental
              ? await RagService.buildIndexIncremental(
                  person, aliyunConfig,
                  (p) => setPhaseProgress(prev => ({ ...prev, rag: { current: p.current, total: p.total, status: 'running' } })),
                  ac.signal
                )
              : await RagService.buildIndex(
                  person, aliyunConfig,
                  (p) => setPhaseProgress(prev => ({ ...prev, rag: { current: p.current, total: p.total, status: 'running' } })),
                  ac.signal
                )
            person.ragChunkCount = result.chunkCount
            person.ragIndexedAt = result.storedAt
            person.ragEmbeddingModel = result.embeddingModel
            person.ragStatus = 'ready'
          }
          setPhaseProgress(p => ({ ...p, [key]: { current: 1, total: 1, status: 'done' } }))
        } catch (err) {
          const msg = err instanceof Error ? err.message : '未知错误'
          if (!(msg.includes('已取消') || ac.signal.aborted)) {
            markFailed(key, msg)
            setPhaseProgress(p => ({ ...p, [key]: { current: 0, total: 0, status: 'failed' } }))
          }
        }
        if (!ac.signal.aborted) {
          await saveCheckpoint(ckKey, { ...person }).catch(e => console.error('[checkpoint] save failed:', e))
        }
      }
    }

    await Promise.all([runDsGroup(), runAliyunGroup()])
    abortControllerRef.current = null
    onExtractingChange?.(false)
    await deleteCheckpoint(ckKey)
    onImportComplete(person)
    setStep('done')
  }

  const handleCancelExtract = () => { abortControllerRef.current?.abort() }

  const handleReset = () => {
    setStep('select'); setParsedData(null); setSelectedPerson(''); setUserName('')
    setPersonName(''); setError(''); setExtractProgress(null); setMergeStats(null)
    setTaskWorkers({})
    setSelectedAnalysis(new Set(ANALYSIS_OPTIONS.filter(o => o.defaultOn).map(o => o.key)))
  }

  const targetPerson = importMode === 'update' ? existingPersons.find(p => p.id === updateTargetId) : null
  const imageCount = parsedData ? parsedData.messages.filter(m => m.isImage && m.imagePath).length : 0
  const emojiCount = parsedData ? parsedData.messages.filter(m => m.isEmoji && m.emojiPath).length : 0
  const voiceCount = parsedData ? parsedData.messages.filter(m => m.isVoice).length : 0
  const playableVoiceCount = parsedData ? parsedData.messages.filter(m => m.isVoice && m.voicePath).length : 0

  return (
    <div className="import-page">
      <div className="page-header">
        <h2>导入聊天记录</h2>
        <p>从微信自动导入，或选择旧版 WeFlow 数据目录{importMode === 'update' ? '来更新已有数字人' : '来创建数字人'}</p>
      </div>

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button onClick={() => setError('')}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {step === 'select' && (
        <div className="import-card" style={{ maxWidth: 480, textAlign: 'left' }}>
          {/* Mode toggle */}
          <div style={{ display: 'flex', gap: 0, marginBottom: 20, background: '#f5f5f5', borderRadius: 8, padding: 3 }}>
            <button
              onClick={() => { setImportMode('create'); setUpdateTargetId(''); setError('') }}
              style={{
                flex: 1, padding: '10px', border: 'none', borderRadius: 6,
                background: importMode === 'create' ? '#fff' : 'transparent',
                color: importMode === 'create' ? '#333' : '#999',
                fontWeight: importMode === 'create' ? 600 : 400,
                cursor: 'pointer', fontSize: 14,
                boxShadow: importMode === 'create' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
              }}
            >
              创建新数字人
            </button>
            <button
              onClick={() => { setImportMode('update'); setError('') }}
              style={{
                flex: 1, padding: '10px', border: 'none', borderRadius: 6,
                background: importMode === 'update' ? '#fff' : 'transparent',
                color: importMode === 'update' ? '#333' : '#999',
                fontWeight: importMode === 'update' ? 600 : 400,
                cursor: 'pointer', fontSize: 14,
                boxShadow: importMode === 'update' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
              }}
            >
              更新已有数字人
            </button>
          </div>

          {importMode === 'update' && (
            <div className="form-group" style={{ marginBottom: 16 }}>
              <label>要更新哪个数字人</label>
              <select value={updateTargetId} onChange={(e) => setUpdateTargetId(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}>
                <option value="">选择...</option>
                {existingPersons.map(p => <option key={p.id} value={p.id}>{p.name}（{p.chatHistory.length} 条消息）</option>)}
              </select>
            </div>
          )}

          <div style={{ textAlign: 'center', paddingTop: 8 }}>
            <div className="import-icon">
              <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
                <path d="M8 9h8M8 13h5" />
              </svg>
            </div>
            <h3>从微信自动导入</h3>
            <p className="hint">打开导出器，选择会话和日期；完成后聊天记录会自动回到这里</p>
            <button className="btn-primary" onClick={handleStartExport}
              disabled={importMode === 'update' && !updateTargetId}>
              打开微信导出器
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '20px 0 14px', color: '#aaa', fontSize: 12 }}>
              <span style={{ flex: 1, height: 1, background: '#eee' }} />旧版 WeFlow 数据<span style={{ flex: 1, height: 1, background: '#eee' }} />
            </div>
            <button className="btn-secondary" onClick={handleSelectDir}
              disabled={importMode === 'update' && !updateTargetId}>
              选择数据目录
            </button>
            <p className="hint" style={{ marginTop: 8 }}>适用于包含 texts/、Emojis/、Images/ 的旧导出目录</p>
          </div>
        </div>
      )}

      {step === 'exporting' && (
        <div className="import-card" style={{ maxWidth: 520 }}>
          <div className="loading-spinner" />
          <h3>等待微信导出</h3>
          <p className="hint">请在导出窗口中选择账号、会话和日期，然后点击“开始导出”</p>
          <p className="hint">成功后此页面会自动继续；直接关闭导出窗口则取消</p>
        </div>
      )}

      {step === 'parsing' && (
        <div className="import-card"><div className="loading-spinner" /><p>正在解析聊天记录...</p></div>
      )}

      {step === 'select-person' && parsedData && (
        <div className="import-card" style={{ maxWidth: 560, textAlign: 'left' }}>
          <h3 style={{ marginBottom: 4 }}>
            {importMode === 'update' ? `更新「${targetPerson?.name}」` : '创建数字人'}
          </h3>
          <p style={{ color: '#666', fontSize: 13, marginBottom: 16 }}>
            解析到 {parsedData.messages.length} 条消息，{parsedData.participants.length} 个参与者
            {imageCount > 0 && `，${imageCount} 张图片`}
            {emojiCount > 0 && `，${emojiCount} 个表情包`}
            {voiceCount > 0 && `，${voiceCount} 条语音（${playableVoiceCount} 条含 MP3）`}
          </p>

          {mergeStats && (mergeStats.newCount > 0 || mergeStats.updatedCount > 0) && (
            <div style={{
              background: '#e6f7e6', border: '1px solid #b7eb8f', borderRadius: 6,
              padding: 10, marginBottom: 14, fontSize: 13, color: '#333'
            }}>
              🆕 发现 {mergeStats.newCount} 条新消息，{mergeStats.existingCount} 条已存在（已去重）
              {mergeStats.updatedCount > 0 && `，其中 ${mergeStats.updatedCount} 条已补充图片或语音附件`}
            </div>
          )}

          {/* Basic info */}
          {importMode === 'create' && (
            <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr', gap: '10px 12px', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ fontSize: 13, color: '#666' }}>对方：</span>
              <select value={selectedPerson} onChange={(e) => handlePersonChange(e.target.value)}
                style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}>
                <option value="">选择数字人...</option>
                {parsedData.participants.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <span style={{ fontSize: 13, color: '#666' }}>你：</span>
              <select value={userName} onChange={(e) => setUserName(e.target.value)}
                style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}>
                <option value="">不指定</option>
                {parsedData.participants.filter(p => p !== selectedPerson).map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <span style={{ fontSize: 13, color: '#666' }}>名称：</span>
              <input type="text" value={personName} onChange={(e) => setPersonName(e.target.value)}
                placeholder={selectedPerson || '数字人名称'}
                style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }} />
            </div>
          )}

          {importMode === 'update' && (
            <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr', gap: '10px 12px', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ fontSize: 13, color: '#666' }}>对方：</span>
              <select value={selectedPerson} onChange={(e) => handlePersonChange(e.target.value)}
                style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}>
                <option value="">选择要保留的聊天对象...</option>
                {parsedData.participants.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <span style={{ fontSize: 13, color: '#666' }}>你：</span>
              <select value={userName} onChange={(e) => setUserName(e.target.value)}
                style={{ padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4, fontSize: 13 }}>
                <option value="">不指定</option>
                {parsedData.participants.filter(p => p !== selectedPerson).map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              {targetPerson && (
                <>
                  <span style={{ fontSize: 13, color: '#666' }}>名称：</span>
                  <span style={{ fontSize: 13 }}>{targetPerson.name}</span>
                </>
              )}
            </div>
          )}

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#666', marginBottom: 20, cursor: 'pointer' }}>
            <input type="checkbox" checked={includeBothSides} onChange={(e) => setIncludeBothSides(e.target.checked)} />
            同时导入双方对话（推荐，让 AI 理解上下文）
          </label>

          {/* Analysis options */}
          <div style={{ borderTop: '1px solid #eee', paddingTop: 16, marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <p style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>
                {importMode === 'update' ? '合并后立即跑哪些分析？' : '创建后立即跑哪些分析？'}
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: '#999' }}>抽取精度：</span>
                <button onClick={() => setQualityMode('fast')} style={{
                  padding: '3px 10px', border: qualityMode === 'fast' ? '2px solid #07c160' : '1px solid #ddd',
                  background: qualityMode === 'fast' ? '#e6f7e6' : '#fff', borderRadius: '12px 0 0 12px',
                  cursor: 'pointer', fontSize: 12, fontWeight: qualityMode === 'fast' ? 600 : 400,
                  color: qualityMode === 'fast' ? '#07c160' : '#666'
                }}>⚡ 快速</button>
                <button onClick={() => setQualityMode('deep')} style={{
                  padding: '3px 10px', border: qualityMode === 'deep' ? '2px solid #1890ff' : '1px solid #ddd',
                  background: qualityMode === 'deep' ? '#e6f7ff' : '#fff', borderRadius: 0,
                  cursor: 'pointer', fontSize: 12, fontWeight: qualityMode === 'deep' ? 600 : 400,
                  color: qualityMode === 'deep' ? '#1890ff' : '#666'
                }}>🔍 深度</button>
                <button onClick={() => setQualityMode('extreme')} style={{
                  padding: '3px 10px', border: qualityMode === 'extreme' ? '2px solid #722ed1' : '1px solid #ddd',
                  background: qualityMode === 'extreme' ? '#f9f0ff' : '#fff', borderRadius: '0 12px 12px 0',
                  cursor: 'pointer', fontSize: 12, fontWeight: qualityMode === 'extreme' ? 600 : 400,
                  color: qualityMode === 'extreme' ? '#722ed1' : '#666'
                }}>🔬 极致</button>
              </div>
            </div>
            <p style={{ fontSize: 11, color: '#999', marginTop: 0, marginBottom: 8 }}>
              {qualityMode === 'fast'
                ? '⚡ 快速：每批 100 条，速度快但可能漏细节。适合快速体验。（1-3 min）'
                : qualityMode === 'deep'
                ? '🔍 深度：每批 75 条，信息较完整。推荐日常使用。（3-6 min）'
                : '🔬 极致：每批 50 条，最细致。3 个 Key 并行下约 5-10 min。'}
            </p>
            {dsKeyCount > 0 && (() => {
              const dsChecked = ANALYSIS_OPTIONS.filter(o => o.provider === 'deepseek' && selectedAnalysis.has(o.key)).length
              const remaining = dsKeyCount - dsChecked
              return (
                <div style={{
                  background: remaining <= 1 ? '#fff7e6' : '#f0f7ff',
                  border: `1px solid ${remaining <= 1 ? '#ffd591' : '#91d5ff'}`,
                  borderRadius: 6, padding: '6px 12px', marginBottom: 10, fontSize: 12,
                  display: 'flex', alignItems: 'center', gap: 8
                }}>
                  <span>🔑 可用 DeepSeek API：<b>{dsKeyCount}</b> 个</span>
                  <span style={{ color: '#ddd' }}>|</span>
                  <span>已选择：{dsChecked} 项{remaining < 0 ? <span style={{color:'#d46b08'}}>（复用现有 Key 排队执行，耗时会更长）</span> : remaining === 0 ? <span style={{color:'#07c160'}}>（可全部并行）</span> : <span>（剩余 {remaining} 个空闲）</span>}</span>
                </div>
              )
            })()}
            {dsKeyCount === 0 && (
              <div style={{ background: '#fef0f0', border: '1px solid #fbc4c4', borderRadius: 6, padding: '6px 12px', marginBottom: 10, fontSize: 12, color: '#c45656' }}>
                ⚠ 未配置 DeepSeek API Key。请先到设置页启用至少 1 个分析接口并填写 Key。
              </div>
            )}
            {ANALYSIS_OPTIONS.map(opt => {
              const disabled = (opt.needsUserName && !userName)
              const checked = selectedAnalysis.has(opt.key) && !disabled
              return (
                <label key={opt.key} style={{
                  display: 'flex', gap: 10, padding: '8px 0', cursor: disabled ? 'not-allowed' : 'pointer',
                  opacity: disabled ? 0.5 : 1, alignItems: 'flex-start'
                }}>
                  <input type="checkbox" checked={checked} disabled={disabled}
                    onChange={() => toggleAnalysis(opt.key)} style={{ marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13 }}>
                      {opt.icon} {opt.label}
                      {opt.provider === 'aliyun' && <span style={{ fontSize: 11, color: '#d46b08', marginLeft: 6 }}>需阿里云</span>}
                      {opt.provider === 'deepseek' && <span style={{ fontSize: 11, color: '#1890ff', marginLeft: 6 }}>DeepSeek</span>}
                      {opt.needsUserName && !userName && <span style={{ fontSize: 11, color: '#999', marginLeft: 6 }}>需指定"你"</span>}
                    </div>
                    <div style={{ fontSize: 12, color: '#999', marginTop: 2 }}>{opt.desc}</div>
                    <div style={{ fontSize: 11, color: '#bbb', marginTop: 1 }}>
                      预估：{opt.key === 'image' && imageCount > 0 ? `${imageCount} 张 × 2-4 秒` : opt.key === 'emoji' && emojiCount > 0 ? `${emojiCount} 个 × 2-4 秒` : opt.estimate}
                    </div>
                  </div>
                </label>
              )
            })}
          </div>

          <p style={{ fontSize: 12, color: '#999', marginBottom: 16 }}>
            💡 没勾的项目以后随时能在聊天页面右上角"人物档案"里单独跑
          </p>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn-secondary" onClick={handleReset}>重新选择</button>
            <button onClick={handleCreateOnly} disabled={!selectedPerson && !personName}
              style={{ padding: '8px 16px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
              {importMode === 'update' ? '仅合并' : '仅创建'}
            </button>
            <button className="btn-primary" onClick={handleCreateAndAnalyze} disabled={!selectedPerson && !personName}>
              {importMode === 'update' ? '合并并分析' : '创建并分析'}
              {selectedAnalysis.size > 0 ? ` (${selectedAnalysis.size}项)` : ''}
            </button>
          </div>
        </div>
      )}

      {step === 'extracting' && (
        <div className="import-card" style={{ maxWidth: 520 }}>
          <h3 style={{ marginBottom: 16 }}>正在分析数字人</h3>
          {(['facts', 'style', 'user', 'rag', 'image', 'emoji'] as const).filter(k => selectedAnalysis.has(k)).map(key => {
            const info = ANALYSIS_OPTIONS.find(o => o.key === key)!
            const p = phaseProgress[key] || { current: 0, total: 0, status: 'pending' }
            const pct = p.total > 0 ? Math.round((p.current / p.total) * 100) : 0
            const isActive = p.status === 'running' || p.status === 'review'
            const statusColor = p.status === 'done' ? '#07c160' : isActive ? '#1890ff' : p.status === 'failed' ? '#ff4d4f' : '#ddd'
            return (
              <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
                <span style={{ width: 24, fontSize: 14 }}>{info.icon}</span>
                <span style={{ width: 100, fontSize: 13, color: isActive ? '#333' : '#999', fontWeight: isActive ? 600 : 400 }}>
                  {info.label}
                  {info.provider === 'deepseek' && dsKeyCount > 0 && (
                    <span style={{ fontSize: 10, color: '#999', marginLeft: 4 }}>
                      {taskWorkers[key] ? `🔑${taskWorkers[key]}` : '等待空闲 Key'}
                    </span>
                  )}
                </span>
                <div style={{ flex: 1, height: 6, background: '#f0f0f0', borderRadius: 3, overflow: 'hidden' }}>
                  {isActive ? (
                    <div style={{ width: `${Math.max(pct, 5)}%`, height: '100%', background: '#1890ff', borderRadius: 3, transition: 'width 0.3s' }} />
                  ) : p.status === 'done' ? (
                    <div style={{ width: '100%', height: '100%', background: '#07c160', borderRadius: 3 }} />
                  ) : p.status === 'failed' ? (
                    <div style={{ width: '100%', height: '100%', background: '#ff4d4f', borderRadius: 3 }} />
                  ) : null}
                </div>
                <span style={{ width: 56, fontSize: 11, color: statusColor, textAlign: 'right' }}>
                  {p.status === 'pending' ? '等待中' : p.status === 'running' ? `${p.current}/${p.total}` : p.status === 'review' ? '审查中' : p.status === 'done' ? '完成' : '失败'}
                </span>
              </div>
            )
          })}
          <button onClick={handleCancelExtract}
            style={{ marginTop: 16, padding: '6px 18px', border: '1px solid #ff4d4f', background: '#fff', color: '#ff4d4f', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}>
            取消（先进入聊天）
          </button>
        </div>
      )}

      {step === 'done' && (
        <div className="import-card">
          <div className="success-icon">
            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#07c160" strokeWidth="2">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
          <h3>{importMode === 'update' ? '更新成功！' : '导入成功！'}</h3>
          <p>{importMode === 'update'
            ? `已合并 ${mergeStats?.newCount || 0} 条新消息、补充 ${mergeStats?.updatedCount || 0} 条媒体附件到「${targetPerson?.name}」`
            : '数字人已创建，现在可以去聊天了'}</p>
          <p className="hint" style={{ marginTop: 8, fontSize: 12 }}>
            还没跑的分析项可以在聊天页面 → 右上角"人物档案"里随时补
          </p>
          <button className="btn-primary" onClick={handleReset} style={{ marginTop: 16 }}>继续</button>
        </div>
      )}
    </div>
  )
}
