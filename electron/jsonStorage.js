import fs from 'fs'
import path from 'path'

function temporaryPath(filePath) {
  return `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
}

export function writeJsonAtomic(filePath, data) {
  if (typeof data !== 'string') throw new Error('JSON 数据必须是字符串')
  JSON.parse(data)

  const directory = path.dirname(filePath)
  fs.mkdirSync(directory, { recursive: true })
  const temporary = temporaryPath(filePath)
  const backup = `${filePath}.bak`
  let backupTemporary = null

  try {
    fs.writeFileSync(temporary, data, { encoding: 'utf-8', flag: 'wx' })
    if (fs.existsSync(filePath)) {
      backupTemporary = temporaryPath(backup)
      fs.copyFileSync(filePath, backupTemporary)
      fs.renameSync(backupTemporary, backup)
      backupTemporary = null
    }
    fs.renameSync(temporary, filePath)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    if (backupTemporary && fs.existsSync(backupTemporary)) fs.unlinkSync(backupTemporary)
  }
}

export function readJsonWithBackup(filePath) {
  const backup = `${filePath}.bak`
  let primaryError = null

  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, 'utf-8')
    try {
      JSON.parse(raw)
      return raw
    } catch (error) {
      primaryError = error
    }
  }

  if (fs.existsSync(backup)) {
    const raw = fs.readFileSync(backup, 'utf-8')
    JSON.parse(raw)
    return raw
  }

  if (primaryError) throw new Error('JSON 主文件损坏且没有可用备份', { cause: primaryError })
  return null
}
