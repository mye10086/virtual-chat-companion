import path from 'path'
import fs from 'fs'

export function resolveUserDataPath({
  defaultPath,
  configuredPath = process.env.VIRTUAL_CHAT_DATA_DIR,
  legacyPath = 'G:/test2-data',
  pathExists = fs.existsSync
}) {
  if (configuredPath?.trim()) return path.resolve(configuredPath.trim())

  // 兼容已经使用旧固定目录的安装；新安装使用 Electron 的标准用户目录。
  if (pathExists(path.join(legacyPath, 'data', 'digital-persons.json'))) {
    return path.resolve(legacyPath)
  }
  return path.resolve(defaultPath)
}
