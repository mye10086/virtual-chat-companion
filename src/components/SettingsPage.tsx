import { useState } from 'react'
import { AppSettings, ApiConfig, AliyunConfig } from '../types'
import { getDefaultAliyunConfig } from '../services/aliyun'
import { DEFAULT_DEEPSEEK_MODEL } from '../services/deepseek'

function toLocalFileUrl(filePath: string): string {
  return `local-file:///${filePath.replace(/\\/g, '/')}`
}

interface SettingsPageProps {
  settings: AppSettings
  onSave: (settings: AppSettings) => void
}

export default function SettingsPage({ settings, onSave }: SettingsPageProps) {
  const [apiConfigs, setApiConfigs] = useState<ApiConfig[]>(settings.apiConfigs)
  const [saved, setSaved] = useState(false)
  const [userAvatarPath, setUserAvatarPath] = useState<string | undefined>(settings.userAvatarPath)
  const [showDsHelp, setShowDsHelp] = useState(false)
  const [showAliyunHelp, setShowAliyunHelp] = useState(false)
  const [aliyunConfig, setAliyunConfig] = useState<AliyunConfig>(settings.aliyunConfig || getDefaultAliyunConfig())
  const [chatProvider, setChatProvider] = useState<'aliyun' | 'deepseek'>(settings.chatProvider || 'aliyun')

  const handleAddConfig = () => {
    const newConfig: ApiConfig = {
      id: crypto.randomUUID(),
      name: '新接口',
      apiUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: DEFAULT_DEEPSEEK_MODEL,
      isActive: apiConfigs.length === 0
    }
    setApiConfigs([...apiConfigs, newConfig])
  }

  const handleRemoveConfig = (id: string) => {
    setApiConfigs(apiConfigs.filter(c => c.id !== id))
  }

  const handleUpdateConfig = (id: string, field: keyof ApiConfig, value: string | boolean) => {
    setApiConfigs(apiConfigs.map(c => {
      if (c.id !== id) return c
      return { ...c, [field]: value }
    }))
  }

  const handleSave = () => {
    onSave({ ...settings, apiConfigs, userAvatarPath, aliyunConfig, chatProvider })
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const handleSelectAvatar = async () => {
    const filePath = await window.electronAPI.selectImageFile()
    if (!filePath) return
    const appDataPath = await window.electronAPI.getAppDataPath()
    const avatarsDir = `${appDataPath}/avatars`
    const ext = filePath.split('.').pop() || 'png'
    const filename = `user-avatar-${Date.now()}.${ext}`
    const copied = await window.electronAPI.copyFile(filePath, avatarsDir, filename)
    if (copied) {
      setUserAvatarPath(copied)
    }
  }

  const activeConfig = apiConfigs.find(c => c.isActive)
  const activeConfigs = apiConfigs.filter(c => c.isActive && c.apiKey.trim())

  return (
    <div className="settings-page">
      <div className="page-header">
        <h2>设置</h2>
        <p>角色聊天可选 Qwen 或 DeepSeek；阿里云负责记忆检索，DeepSeek 负责档案分析和图片识别</p>
      </div>

      <div className="settings-content">
        <div className="api-config-card" style={{ borderColor: '#07c160', borderWidth: 2 }}>
          <div className="api-config-body">
            <div className="form-group">
              <label>角色聊天服务</label>
              <select
                value={chatProvider}
                onChange={e => setChatProvider(e.target.value as 'aliyun' | 'deepseek')}
                style={{ width: '100%', padding: '10px 12px', border: '1px solid #ddd', borderRadius: 6, background: '#fff' }}
              >
                <option value="aliyun">Qwen（使用下方阿里云模型设置）</option>
                <option value="deepseek">DeepSeek（deepseek-chat，初版聊天模型）</option>
              </select>
              <span className="form-hint">只切换实时聊天和主动聊天；记忆检索仍使用阿里云，档案分析和图片识别仍使用 DeepSeek。</span>
            </div>
          </div>
        </div>

        <div className="avatar-upload-card">
          <h3>我的头像</h3>
          <div className="avatar-upload-area" onClick={handleSelectAvatar}>
            <div className="avatar-upload-preview">
              {userAvatarPath ? (
                <img src={toLocalFileUrl(userAvatarPath)} alt="我的头像" />
              ) : (
                <span className="avatar-upload-placeholder">我</span>
              )}
            </div>
            <span className="avatar-upload-hint">点击更换头像</span>
          </div>
        </div>

        {apiConfigs.map(config => (
          <div key={config.id} className={`api-config-card ${config.isActive ? 'active' : ''}`}>
            <div className="api-config-header">
              <div className="api-config-title">
                <span className={`status-dot ${config.isActive ? 'active' : ''}`} />
                <h3>{config.name}</h3>
              </div>
              <div className="api-config-actions">
                <button
                  className="btn-sm"
                  onClick={() => setShowDsHelp(!showDsHelp)}
                  style={{ background: 'transparent', border: '1px solid #ddd', cursor: 'pointer', fontSize: 12 }}
                  title="如何获取 API Key"
                >
                  ?
                </button>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 12, color: '#666' }}>
                  <input
                    type="checkbox"
                    checked={config.isActive}
                    onChange={(e) => handleUpdateConfig(config.id, 'isActive', e.target.checked)}
                    style={{ width: 14, height: 14 }}
                  />
                  启用
                </label>
                <button
                  className="btn-sm btn-danger"
                  onClick={() => handleRemoveConfig(config.id)}
                >
                  删除
                </button>
              </div>
            </div>

            <div className="api-config-body">
              <div className="form-group">
                <label>接口名称</label>
                <input
                  type="text"
                  value={config.name}
                  onChange={(e) => handleUpdateConfig(config.id, 'name', e.target.value)}
                  placeholder="例如: DeepSeek"
                />
              </div>

              <div className="form-group">
                <label>API 地址</label>
                <input
                  type="text"
                  value={config.apiUrl}
                  onChange={(e) => handleUpdateConfig(config.id, 'apiUrl', e.target.value)}
                  placeholder="https://api.deepseek.com"
                />
                <span className="form-hint">
                  需兼容 OpenAI chat/completions 格式
                </span>
              </div>

              <div className="form-group">
                <label>API Key</label>
                <input
                  type="password"
                  value={config.apiKey}
                  onChange={(e) => handleUpdateConfig(config.id, 'apiKey', e.target.value)}
                  placeholder="sk-..."
                />
              </div>

              <div className="form-group">
                <label>模型名称</label>
                <input
                  type="text"
                  value={config.model}
                  onChange={(e) => handleUpdateConfig(config.id, 'model', e.target.value)}
                  placeholder={DEFAULT_DEEPSEEK_MODEL}
                />
              </div>
            </div>
          </div>
        ))}

        {showDsHelp && (
          <div style={{
            background: '#f0f7ff', border: '1px solid #91d5ff', borderRadius: 6, padding: 12, marginBottom: 12, fontSize: 13, lineHeight: 1.7
          }}>
            <p style={{ fontWeight: 600, marginTop: 0 }}>如何获取 DeepSeek API Key</p>
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              <li>打开 DeepSeek 开放平台：<a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener" style={{ color: '#1890ff' }}>platform.deepseek.com/api_keys</a></li>
              <li>注册/登录账号（用手机号就行）</li>
              <li>在 API Keys 页面点击「创建 API Key」，复制 sk- 开头的密钥</li>
              <li>回到这里粘贴到上面的 API Key 输入框</li>
              <li>默认模型为 deepseek-flash，具体额度与计费以官方页面为准</li>
            </ol>
          </div>
        )}

        <button className="btn-add-api" onClick={handleAddConfig}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          添加 DeepSeek 分析接口
        </button>

        <div className="api-config-card" style={{ borderColor: '#1890ff', borderWidth: 2 }}>
          <div className="api-config-header">
            <div className="api-config-title">
              <span className="status-dot" style={{ background: aliyunConfig.apiKey ? '#52c41a' : '#ccc' }} />
              <h3>阿里云百炼</h3>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                className="btn-sm"
                onClick={() => setShowAliyunHelp(!showAliyunHelp)}
                style={{ background: 'transparent', border: '1px solid #ddd', cursor: 'pointer', fontSize: 12 }}
                title="如何获取 API Key"
              >
                ?
              </button>
              <span style={{ fontSize: 12, color: '#999' }}>{chatProvider === 'aliyun' ? '用于角色聊天 + RAG 向量检索' : '用于 RAG 向量检索'}</span>
            </div>
          </div>
          <div className="api-config-body">
            <div className="form-group">
              <label>API Key</label>
              <input
                type="password"
                value={aliyunConfig.apiKey}
                onChange={(e) => setAliyunConfig({ ...aliyunConfig, apiKey: e.target.value })}
                placeholder="sk-..."
              />
            </div>
            <div className="form-group">
              <label>Endpoint</label>
              <input
                type="text"
                value={aliyunConfig.endpoint}
                onChange={(e) => setAliyunConfig({ ...aliyunConfig, endpoint: e.target.value })}
                placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
              />
              <span className="form-hint">百炼 OpenAI 兼容模式地址，一般不用改</span>
            </div>
            <div className="form-group">
              <label>角色聊天模型</label>
              <input
                type="text"
                value={aliyunConfig.chatModel || ''}
                onChange={(e) => setAliyunConfig({ ...aliyunConfig, chatModel: e.target.value })}
                placeholder="qwen-plus-latest"
              />
              <span className="form-hint">用于实时聊天和主动聊天，默认 qwen-plus-latest</span>
            </div>
            <div className="form-group">
              <label>Embedding 模型</label>
              <input
                type="text"
                value={aliyunConfig.embeddingModel}
                onChange={(e) => setAliyunConfig({ ...aliyunConfig, embeddingModel: e.target.value })}
                placeholder="qwen3.7-text-embedding"
              />
              <span className="form-hint">默认 1024 维；更换模型后需完整重建旧记忆索引</span>
            </div>
          </div>
        </div>

        {showAliyunHelp && (
          <div style={{
            background: '#f0f7ff', border: '1px solid #91d5ff', borderRadius: 6, padding: 12, marginBottom: 12, fontSize: 13, lineHeight: 1.7
          }}>
            <p style={{ fontWeight: 600, marginTop: 0 }}>如何获取阿里云百炼 API Key</p>
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              <li>打开阿里云百炼控制台：<a href="https://dashscope.console.aliyun.com/apiKey" target="_blank" rel="noopener" style={{ color: '#1890ff' }}>dashscope.console.aliyun.com/apiKey</a></li>
              <li>登录阿里云账号（没有的话先注册，需实名）</li>
              <li>在 API-KEY 管理页面创建新的 API Key</li>
              <li>回到这里粘贴到上面的阿里云 API Key 输入框</li>
              <li>角色聊天默认使用 qwen-plus-latest；图片识别已迁移到 DeepSeek</li>
            </ol>
          </div>
        )}

        <div className="settings-actions" style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setApiConfigs(apiConfigs.map(c => ({ ...c, isActive: true })))}
            style={{ padding: '10px 16px', border: '1px solid #1890ff', background: '#fff', color: '#1890ff', borderRadius: 6, cursor: 'pointer', fontSize: 14 }}>
            全部启用
          </button>
          <button className="btn-primary" onClick={handleSave}>
            {saved ? '已保存' : '保存设置'}
          </button>
        </div>

        {activeConfigs.length === 0 && (
          <div className="warning-banner">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <span>未启用任何 DeepSeek 接口，档案分析和图片识别将不可用{chatProvider === 'deepseek' ? '，角色聊天也不可用' : ''}</span>
          </div>
        )}
        {!aliyunConfig.apiKey.trim() && (
          <div className="warning-banner">
            <span>未填写阿里云 API Key，记忆检索将不可用{chatProvider === 'aliyun' ? '，实时聊天和主动聊天也不可用' : ''}</span>
          </div>
        )}
        {activeConfigs.length > 1 && (
          <div style={{ background: '#f0f7ff', border: '1px solid #91d5ff', borderRadius: 6, padding: 10, fontSize: 13, lineHeight: 1.6, marginTop: 12 }}>
            💡 已启用 {activeConfigs.length} 个接口，导入时「事实档案」「说话风格」「关于你」将使用不同 Key 并行分析，速度更快。
          </div>
        )}
      </div>
    </div>
  )
}
