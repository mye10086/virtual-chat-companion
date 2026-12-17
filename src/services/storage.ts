import { DigitalPerson, AppSettings, ConversationMessage, EmojiItem } from '../types'

const DIGITAL_PERSONS_KEY = 'virtual_chat_digital_persons'
const SETTINGS_KEY = 'virtual_chat_settings'
const CONVERSATIONS_KEY = 'virtual_chat_conversations'
const EMOJIS_KEY = 'virtual_chat_emojis'
const MIGRATION_FLAG = 'virtual_chat_migrated_to_files'

export async function waitForPendingWrites(pending: Iterable<Promise<unknown>>): Promise<void> {
  const results = await Promise.allSettled(pending)
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failed) throw failed.reason
}

let cachedDataDir: string | null = null

async function getDataDir(): Promise<string> {
  if (cachedDataDir) return cachedDataDir
  const base = await window.electronAPI.getAppDataPath()
  cachedDataDir = `${base}/data`
  return cachedDataDir
}

async function getPersonsFile() {
  return `${await getDataDir()}/digital-persons.json`
}

async function getSettingsFile() {
  return `${await getDataDir()}/settings.json`
}

async function getConversationsDir() {
  return `${await getDataDir()}/conversations`
}

async function getConversationFile(personId: string) {
  return `${await getConversationsDir()}/${personId}.json`
}

async function getEmojisFile(personId: string) {
  return `${await getDataDir()}/emojis-${personId}.json`
}

export function getPersonArtifactPaths(base: string, personId: string): string[] {
  return [
    `${base}/data/conversations/${personId}.json`,
    `${base}/data/emojis-${personId}.json`,
    `${base}/vectors/${personId}.json`,
    `${base}/image-descriptions/${personId}.json`,
    `${base}/emoji-descriptions/${personId}.json`,
    `${base}/checkpoints/import-${personId}.json`
  ]
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  const raw = await window.electronAPI.readJson(filePath)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await window.electronAPI.saveJson(filePath, JSON.stringify(data))
}

async function migrateFromLocalStorage(): Promise<void> {
  if (localStorage.getItem(MIGRATION_FLAG)) return

  const personsRaw = localStorage.getItem(DIGITAL_PERSONS_KEY)
  if (personsRaw) {
    await writeJson(await getPersonsFile(), JSON.parse(personsRaw))
  }

  const settingsRaw = localStorage.getItem(SETTINGS_KEY)
  if (settingsRaw) {
    await writeJson(await getSettingsFile(), JSON.parse(settingsRaw))
  }

  const conversationsRaw = localStorage.getItem(CONVERSATIONS_KEY)
  if (conversationsRaw) {
    const all = JSON.parse(conversationsRaw) as Record<string, ConversationMessage[]>
    for (const [personId, messages] of Object.entries(all)) {
      await writeJson(await getConversationFile(personId), messages)
    }
  }

  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i)
    if (!key) continue
    if (key.startsWith(EMOJIS_KEY + '_')) {
      const personId = key.substring(EMOJIS_KEY.length + 1)
      const emojisRaw = localStorage.getItem(key)
      if (emojisRaw) {
        await writeJson(await getEmojisFile(personId), JSON.parse(emojisRaw))
      }
    }
  }

  localStorage.setItem(MIGRATION_FLAG, '1')
  localStorage.removeItem(DIGITAL_PERSONS_KEY)
  localStorage.removeItem(SETTINGS_KEY)
  localStorage.removeItem(CONVERSATIONS_KEY)
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i)
    if (key && key.startsWith(EMOJIS_KEY + '_')) {
      localStorage.removeItem(key)
    }
  }
}

let migrationPromise: Promise<void> | null = null
function ensureMigrated(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = migrateFromLocalStorage().catch(err => {
      console.error('迁移 localStorage 失败:', err)
    })
  }
  return migrationPromise
}

const DEFAULT_SETTINGS: AppSettings = {
  apiConfigs: [
    {
      id: 'default-deepseek-1',
      name: 'DeepSeek (Key 1)',
      apiUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
      isActive: false
    },
    {
      id: 'default-deepseek-2',
      name: 'DeepSeek (Key 2)',
      apiUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
      isActive: false
    },
    {
      id: 'default-deepseek-3',
      name: 'DeepSeek (Key 3)',
      apiUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-chat',
      isActive: false
    }
  ],
  activeDigitalPersonId: null
}

export class StorageService {
  static async loadDigitalPersons(): Promise<DigitalPerson[]> {
    await ensureMigrated()
    return readJson<DigitalPerson[]>(await getPersonsFile(), [])
  }

  static async saveDigitalPersons(persons: DigitalPerson[]): Promise<void> {
    await ensureMigrated()
    await writeJson(await getPersonsFile(), persons)
  }

  static async loadSettings(): Promise<AppSettings> {
    await ensureMigrated()
    const settings = await readJson<AppSettings>(await getSettingsFile(), DEFAULT_SETTINGS)
    // 确保至少有 3 个 DeepSeek 配置项，老用户自动补齐
    let changed = false
    while (settings.apiConfigs.filter(c => c.apiUrl.includes('deepseek.com')).length < 3) {
      settings.apiConfigs.push({
        id: `auto-ds-${Date.now()}-${settings.apiConfigs.length}`,
        name: `DeepSeek (Key ${settings.apiConfigs.length + 1})`,
        apiUrl: 'https://api.deepseek.com',
        apiKey: '',
        model: 'deepseek-chat',
        isActive: false
      })
      changed = true
    }
    if (changed) {
      await writeJson(await getSettingsFile(), settings)
    }
    return settings
  }

  static async saveSettings(settings: AppSettings): Promise<void> {
    await ensureMigrated()
    await writeJson(await getSettingsFile(), settings)
  }

  static async loadAllConversations(): Promise<Record<string, ConversationMessage[]>> {
    await ensureMigrated()
    const dir = await getConversationsDir()
    const files = await window.electronAPI.listFiles(dir)
    const out: Record<string, ConversationMessage[]> = {}
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      const personId = file.slice(0, -5)
      out[personId] = await readJson<ConversationMessage[]>(`${dir}/${file}`, [])
    }
    return out
  }

  static async loadConversation(personId: string): Promise<ConversationMessage[]> {
    await ensureMigrated()
    return readJson<ConversationMessage[]>(await getConversationFile(personId), [])
  }

  static async saveConversation(personId: string, messages: ConversationMessage[]): Promise<void> {
    await ensureMigrated()
    await writeJson(await getConversationFile(personId), messages)
  }

  static async deleteConversation(personId: string): Promise<void> {
    await ensureMigrated()
    await window.electronAPI.deleteFile(await getConversationFile(personId))
  }

  static async deletePersonArtifacts(personId: string): Promise<void> {
    await ensureMigrated()
    const base = await window.electronAPI.getAppDataPath()
    const results = await Promise.allSettled(
      getPersonArtifactPaths(base, personId).map(filePath => window.electronAPI.deleteFile(filePath))
    )
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed) throw failed.reason
  }

  static async loadEmojis(personId: string): Promise<EmojiItem[]> {
    await ensureMigrated()
    return readJson<EmojiItem[]>(await getEmojisFile(personId), [])
  }

  static async saveEmojis(personId: string, emojis: EmojiItem[]): Promise<void> {
    await ensureMigrated()
    await writeJson(await getEmojisFile(personId), emojis)
  }
}
