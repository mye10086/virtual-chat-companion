import { app, BrowserWindow, ipcMain, dialog, protocol, net } from 'electron'
import path from 'path'
import fs from 'fs'
import { spawn } from 'child_process'
import { pathToFileURL } from 'url'
import { parseWechatMsgJson, combineWechatMsgImports } from './wechatMsgImport'
import { resolveUserDataPath } from './dataDirectory'
import { FileAccessGuard } from './fileAccess'
import { readJsonWithBackup, writeJsonAtomic } from './jsonStorage'

const userDataPath = resolveUserDataPath({ defaultPath: app.getPath('userData') })
fs.mkdirSync(userDataPath, { recursive: true })
app.setPath('userData', userDataPath)

const fileAccess = new FileAccessGuard(() => app.getPath('userData'))
let mainWindow = null
let forceQuit = false
let activeWechatExport = null
const isDev = !app.isPackaged

function resolveWechatExporter() {
  const candidates = [
    process.env.WECHATMSG_EXPORTER_ROOT,
    app.isPackaged ? path.join(process.resourcesPath, 'wechatmsg-exporter') : null,
    path.resolve(process.cwd(), '../WeChatMsg-4x-GUI'),
    path.resolve(__dirname, '../../WeChatMsg-4x-GUI')
  ].filter(Boolean)

  for (const root of candidates) {
    const script = path.join(root, 'wx4_gui.py')
    const python = process.platform === 'win32'
      ? path.join(root, '.venv', 'Scripts', 'python.exe')
      : path.join(root, '.venv', 'bin', 'python')
    if (fs.existsSync(script) && fs.existsSync(python)) {
      return { root, script, python }
    }
  }

  throw new Error('未找到 WeChatMsg 导出器或其 Python 环境，请先完成导出器配置。')
}

function readExportManifest(taskDir) {
  const manifestPath = path.join(taskDir, 'vcc-result.json')
  if (!fs.existsSync(manifestPath)) return null
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
  } catch {
    return null
  }
}

function waitForExportManifest(taskDir, child) {
  return new Promise((resolve, reject) => {
    let exited = false
    let exitCode = null
    let settled = false

    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearInterval(timer)
      callback(value)
    }

    const check = () => {
      const manifest = readExportManifest(taskDir)
      if (manifest) {
        finish(resolve, manifest)
      } else if (exited) {
        finish(resolve, {
          status: exitCode === 0 ? 'cancelled' : 'error',
          error: exitCode === 0 ? null : `导出器异常退出（代码 ${exitCode}）`
        })
      }
    }

    const timer = setInterval(check, 400)
    child.once('error', error => finish(reject, error))
    child.once('exit', code => {
      exited = true
      exitCode = code
      setTimeout(check, 100)
    })
    check()
  })
}

function registerPersistedMedia() {
  const readJson = (name, fallback) => {
    try {
      const filePath = path.join(app.getPath('userData'), 'data', name)
      const raw = readJsonWithBackup(filePath)
      return raw ? JSON.parse(raw) : fallback
    } catch {
      return fallback
    }
  }

  const persons = readJson('digital-persons.json', [])
  if (Array.isArray(persons)) {
    for (const person of persons) {
      fileAccess.allowMediaFile(person?.avatarPath)
      if (!Array.isArray(person?.chatHistory)) continue
      for (const message of person.chatHistory) {
        fileAccess.allowMediaFile(message?.imagePath)
        fileAccess.allowMediaFile(message?.emojiPath)
        fileAccess.allowMediaFile(message?.voicePath)
        fileAccess.allowMediaFile(message?.voiceOriginalPath)
      }
    }
  }
  const settings = readJson('settings.json', {})
  fileAccess.allowMediaFile(settings?.userAvatarPath)
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    },
    frame: true
  })

  mainWindow.on('close', (e) => {
    if (!forceQuit) {
      e.preventDefault()
      mainWindow.webContents.send('before-close')
    }
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(() => {
  registerPersistedMedia()
  protocol.handle('local-file', (request) => {
    try {
      const filePath = decodeURIComponent(request.url.replace('local-file:///', ''))
      const allowedPath = fileAccess.assertMediaFile(filePath)
      if (!fs.existsSync(allowedPath) || !fs.statSync(allowedPath).isFile()) {
        return new Response('Not found', { status: 404 })
      }
      return net.fetch(pathToFileURL(allowedPath).href)
    } catch {
      return new Response('Forbidden', { status: 403 })
    }
  })

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  if (activeWechatExport?.child && !activeWechatExport.child.killed) {
    activeWechatExport.child.kill()
  }
})

ipcMain.handle('confirm-close', () => {
  forceQuit = true
  if (mainWindow) mainWindow.close()
})

function buildImageIndex(baseDir) {
  const index = {}
  const imagesDir = path.join(baseDir, 'Images')
  if (!fs.existsSync(imagesDir)) return index

  function scan(dir, prefix) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        scan(fullPath, prefix)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'].includes(ext)) {
          const match = entry.name.match(/^(\d+)_/)
          if (match) {
            const msgIndex = parseInt(match[1], 10)
            index[msgIndex] = fullPath
          }
          const nameOnly = path.basename(entry.name, ext)
          if (!index['_all']) index['_all'] = []
          index['_all'].push(fullPath)
        }
      }
    }
  }

  scan(imagesDir, '')
  return index
}

function parseWeChatHtml(htmlContent, baseDir) {
  const messages = []
  const participants = new Set()
  const participantAvatars = {}

  const match = htmlContent.match(/window\.WEFLOW_DATA\s*=\s*(\[[\s\S]*?\]);/)
  if (!match) {
    return { messages, participants: [], participantAvatars: {} }
  }

  let rawData
  try {
    rawData = JSON.parse(match[1])
  } catch (e) {
    return { messages, participants: [], participantAvatars: {} }
  }

  const imageIndex = buildImageIndex(baseDir)

  for (const item of rawData) {
    let senderName = ''
    if (item.a) {
      const altMatch = item.a.match(/alt="([^"]*)"/)
      if (altMatch) senderName = altMatch[1]

      if (senderName && !participantAvatars[senderName]) {
        const srcMatch = item.a.match(/src="([^"]*)"/)
        if (srcMatch) {
          let avatarPath = path.resolve(baseDir, 'texts', srcMatch[1])
          if (fs.existsSync(avatarPath)) {
            participantAvatars[senderName] = avatarPath
          }
        }
      }
    }

    if (senderName) {
      participants.add(senderName)
    }

    const timestamp = item.t ? new Date(item.t * 1000).toISOString() : new Date().toISOString()

    let content = ''
    let isImage = false
    let imagePath = undefined
    let isEmoji = false
    let emojiPath = undefined

    if (item.b) {
      const textMatch = item.b.match(/<div class="message-text">([\s\S]*?)<\/div>/)
      if (textMatch) {
        content = textMatch[1].replace(/<[^>]+>/g, '').trim()
      }

      if (content === '[图片]') {
        isImage = true
        content = '[图片]'
        if (imageIndex[item.i]) {
          imagePath = imageIndex[item.i]
        }
      }

      if (content === '你撤回了一条消息') {
        continue
      }

      const emojiImgMatch = item.b.match(/<img[^>]*class="[^"]*emoji[^"]*"[^>]*src="([^"]*)"/)
      if (emojiImgMatch) {
        isEmoji = true
        let src = emojiImgMatch[1]
        if (src.startsWith('../emojis/')) {
          emojiPath = path.resolve(baseDir, src.replace('../', ''))
        } else if (src.startsWith('data:')) {
          emojiPath = undefined
        } else {
          emojiPath = path.resolve(baseDir, src)
        }
        if (!content || content === '[表情包]') {
          content = '[表情包]'
        }
      }

      if (!content) {
        const anyText = item.b.replace(/<[^>]+>/g, '').trim()
        if (anyText && anyText !== '[图片]') {
          content = anyText
        }
      }
    }

    if (!content && !isImage && !isEmoji) continue
    if (!senderName) continue

    let imageContext = ''
    if (isImage && messages.length > 0) {
      const prevMsg = messages[messages.length - 1]
      imageContext = prevMsg.content.length > 30 ? prevMsg.content.substring(0, 30) + '...' : prevMsg.content
    }

    messages.push({
      id: 'msg-' + item.i + '-' + item.t,
      senderName,
      content,
      timestamp,
      isImage,
      imagePath,
      isEmoji,
      emojiPath,
      imageContext
    })
  }

  return { messages, participants: Array.from(participants), participantAvatars }
}

function scanEmojis(baseDir) {
  const emojis = []
  const emojiDir = path.join(baseDir, 'Emojis')
  if (fs.existsSync(emojiDir)) {
    try {
      const files = fs.readdirSync(emojiDir)
      for (const file of files) {
        const ext = path.extname(file).toLowerCase()
        if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) {
          const fullPath = path.join(emojiDir, file)
          emojis.push({
            id: 'emoji-' + emojis.length + '-' + Date.now(),
            path: fullPath,
            filename: file
          })
        }
      }
    } catch (e) {}
  }
  return emojis
}

ipcMain.handle('start-wechat-export', async () => {
  if (activeWechatExport) {
    return { type: 'error', error: '已有一个微信导出任务正在进行，请先完成或关闭导出窗口。' }
  }

  let taskDir = null
  try {
    const exporter = resolveWechatExporter()
    const importRoot = path.join(app.getPath('userData'), 'imports')
    fs.mkdirSync(importRoot, { recursive: true })
    taskDir = fs.mkdtempSync(path.join(importRoot, 'wechat-'))
    fileAccess.allowMediaRoot(taskDir)

    const child = spawn(exporter.python, [exporter.script, '--vcc-task-dir', taskDir], {
      cwd: exporter.root,
      stdio: 'ignore',
      windowsHide: false
    })
    activeWechatExport = { child, taskDir }

    const manifest = await waitForExportManifest(taskDir, child)
    if (manifest.status === 'cancelled') return { type: 'cancelled' }
    if (manifest.status !== 'success') {
      return { type: 'error', error: manifest.error || '微信记录导出失败。' }
    }
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
      return { type: 'error', error: '导出器没有返回可导入的 JSON 文件。' }
    }

    const taskRoot = path.resolve(taskDir)
    const imports = manifest.files.map(relativePath => {
      if (typeof relativePath !== 'string') throw new Error('导出结果文件路径无效。')
      const filePath = path.resolve(taskRoot, relativePath)
      if (!filePath.startsWith(taskRoot + path.sep) || !fs.existsSync(filePath)) {
        throw new Error('导出结果包含无效或越界文件路径。')
      }
      return parseWechatMsgJson(fs.readFileSync(filePath, 'utf-8'), {
        baseDir: path.dirname(filePath),
        mediaRoot: taskRoot
      })
    })
    const combined = combineWechatMsgImports(imports)
    if (combined.messages.length === 0) {
      return { type: 'error', error: '导出文件中没有可导入的聊天记录。' }
    }

    return {
      type: 'success',
      ...combined,
      extractedEmojis: [],
      dirPath: taskDir,
      source: 'wechatmsg-4x'
    }
  } catch (err) {
    return { type: 'error', error: '自动导入失败: ' + (err instanceof Error ? err.message : '未知错误') }
  } finally {
    if (taskDir && activeWechatExport?.taskDir === taskDir) activeWechatExport = null
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.focus()
    }
  }
})

ipcMain.handle('select-wechat-data-dir', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: '选择微信数据目录'
  })
  if (!result.canceled && result.filePaths.length > 0) {
    const dirPath = result.filePaths[0]
    fileAccess.allowMediaRoot(dirPath)

    try {
      const textsDir = path.join(dirPath, 'texts')
      if (!fs.existsSync(textsDir)) {
        return { type: 'error', error: '未找到 texts/ 目录，请确认选择的目录正确。' }
      }

      const htmlFiles = fs.readdirSync(textsDir).filter(f => f.endsWith('.html') || f.endsWith('.htm'))

      if (htmlFiles.length === 0) {
        return { type: 'error', error: 'texts/ 目录中没有 HTML 文件。' }
      }

      const allMessages = []
      const allParticipants = new Set()
      const allAvatars = {}

      for (const htmlFile of htmlFiles) {
        const filePath = path.join(textsDir, htmlFile)
        const htmlContent = fs.readFileSync(filePath, 'utf-8')
        const parsed = parseWeChatHtml(htmlContent, dirPath)
        allMessages.push(...parsed.messages)
        for (const p of parsed.participants) {
          allParticipants.add(p)
        }
        Object.assign(allAvatars, parsed.participantAvatars)
      }

      if (allMessages.length === 0) {
        return { type: 'error', error: '未能解析出聊天记录，请确认目录格式正确。' }
      }

      const extractedEmojis = scanEmojis(dirPath)

      return {
        messages: allMessages,
        participants: Array.from(allParticipants),
        participantAvatars: allAvatars,
        extractedEmojis,
        dirPath
      }
    } catch (err) {
      return { type: 'error', error: '解析失败: ' + (err instanceof Error ? err.message : '未知错误') }
    }
  }
  return null
})

ipcMain.handle('get-app-data-path', () => {
  return app.getPath('userData')
})

ipcMain.handle('save-json', (_, filePath, data) => {
  const allowedPath = fileAccess.assertAppPath(filePath)
  if (typeof data !== 'string') throw new Error('JSON 数据必须是字符串')
  const dir = path.dirname(allowedPath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  writeJsonAtomic(allowedPath, data)
  if (path.basename(allowedPath) === 'digital-persons.json' || path.basename(allowedPath) === 'settings.json') {
    registerPersistedMedia()
  }
  return true
})

ipcMain.handle('read-json', (_, filePath) => {
  const allowedPath = fileAccess.assertAppPath(filePath)
  return readJsonWithBackup(allowedPath)
})

ipcMain.handle('read-file-as-base64', (_, filePath) => {
  const allowedPath = fileAccess.assertMediaFile(filePath)
  if (!fs.existsSync(allowedPath) || !fs.statSync(allowedPath).isFile()) return null
  const buffer = fs.readFileSync(allowedPath)
  return buffer.toString('base64')
})

ipcMain.handle('copy-file', (_, src, destDir, newName) => {
  const sourcePath = fileAccess.assertMediaFile(src)
  const destinationDir = fileAccess.assertAppPath(destDir)
  if (typeof newName !== 'string' || !newName || path.basename(newName) !== newName) {
    throw new Error('目标文件名无效')
  }
  const dest = fileAccess.assertAppPath(path.join(destinationDir, newName))
  if (!fs.existsSync(destinationDir)) {
    fs.mkdirSync(destinationDir, { recursive: true })
  }
  fs.copyFileSync(sourcePath, dest)
  fileAccess.allowMediaFile(dest)
  return dest
})

ipcMain.handle('delete-file', (_, filePath) => {
  const allowedPath = fileAccess.assertAppPath(filePath)
  let deleted = false
  for (const candidate of [allowedPath, `${allowedPath}.bak`]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      fs.unlinkSync(candidate)
      deleted = true
    }
  }
  return deleted
})

ipcMain.handle('list-files', (_, dirPath) => {
  const allowedPath = fileAccess.assertAppPath(dirPath)
  if (!fs.existsSync(allowedPath)) return []
  return fs.readdirSync(allowedPath).filter(name => {
    const full = path.join(allowedPath, name)
    return fs.statSync(full).isFile()
  })
})

ipcMain.handle('select-image-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }
    ]
  })
  if (!result.canceled && result.filePaths.length > 0) {
    const filePath = result.filePaths[0]
    fileAccess.allowMediaFile(filePath)
    return filePath
  }
  return null
})
