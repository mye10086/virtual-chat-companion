import { DigitalPerson } from '../types'

function toLocalFileUrl(filePath: string): string {
  return `local-file:///${filePath.replace(/\\/g, '/')}`
}

interface SidebarProps {
  digitalPersons: DigitalPerson[]
  activePersonId: string | null
  onSelectPerson: (id: string) => void
  onDeletePerson: (id: string) => void
  currentPage: string
  onNavigate: (page: 'chat' | 'settings' | 'import') => void
}

export default function Sidebar({
  digitalPersons,
  activePersonId,
  onSelectPerson,
  onDeletePerson,
  currentPage,
  onNavigate
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <h1 className="app-title">虚拟伴聊</h1>
      </div>

      <div className="sidebar-nav">
        <button
          className={`nav-btn ${currentPage === 'chat' ? 'active' : ''}`}
          onClick={() => onNavigate('chat')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span>聊天</span>
        </button>
        <button
          className={`nav-btn ${currentPage === 'import' ? 'active' : ''}`}
          onClick={() => onNavigate('import')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          <span>导入</span>
        </button>
        <button
          className={`nav-btn ${currentPage === 'settings' ? 'active' : ''}`}
          onClick={() => onNavigate('settings')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span>设置</span>
        </button>
      </div>

      <div className="sidebar-divider" />

      <div className="persons-list">
        <h3 className="persons-title">数字人</h3>
        {digitalPersons.length === 0 ? (
          <div className="persons-empty">
            <p>暂无数字人</p>
            <p className="hint">请先导入聊天记录</p>
          </div>
        ) : (
          digitalPersons.map(person => (
            <div
              key={person.id}
              className={`person-item ${activePersonId === person.id ? 'active' : ''}`}
              onClick={() => {
                onSelectPerson(person.id)
                onNavigate('chat')
              }}
            >
              <div className="person-avatar">
                {person.avatarPath ? (
                  <img
                    src={toLocalFileUrl(person.avatarPath)}
                    alt=""
                    className="avatar-img"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none'
                    }}
                  />
                ) : (
                  person.name.charAt(0)
                )}
              </div>
              <div className="person-info">
                <span className="person-name">{person.name}</span>
                <span className="person-msg-count">{person.chatHistory.length} 条消息</span>
              </div>
              <button
                className="person-delete-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  if (confirm(`确定删除数字人"${person.name}"吗？`)) {
                    onDeletePerson(person.id)
                  }
                }}
                title="删除"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                </svg>
              </button>
            </div>
          ))
        )}
      </div>
    </aside>
  )
}