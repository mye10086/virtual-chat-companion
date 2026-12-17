const { app, BrowserWindow, ipcMain, dialog, protocol, net } = require('electron')
const path = require('path')
const fs = require('fs')

const CUSTOM_USER_DATA = 'G:/test2-data'

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath)
    } else {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

function migrateOldUserData() {
  const oldRoot = path.join(app.getPath('appData'), 'virtual-chat-companion')
  const newRoot = CUSTOM_USER_DATA
  const subdirs = ['data', 'avatars', 'emojis']
  const flagFile = path.join(newRoot, '.migrated')

  if (fs.existsSync(flagFile)) return
  if (!fs.existsSync(newRoot)) fs.mkdirSync(newRoot, { recursive: true })

  let migrated = false
  for (const sub of subdirs) {
    const oldPath = path.join(oldRoot, sub)
    const newPath = path.join(newRoot, sub)
    if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
      try {
        copyDirRecursive(oldPath, newPath)
        migrated = true
        console.log(`[migration] copied ${oldPath} -> ${newPath}`)
      } catch (err) {
        console.error(`[migration] failed copying ${oldPath}:`, err)
      }
    }
  }

  fs.writeFileSync(flagFile, new Date().toISOString(), 'utf-8')
  if (migrated) {
    console.log(`[migration] done. Old data still at ${oldRoot}, you may delete it manually.`)
  }
}

if (!fs.existsSync(CUSTOM_USER_DATA)) {
  fs.mkdirSync(CUSTOM_USER_DATA, { recursive: true })
}
migrateOldUserData()
app.setPath('userData', CUSTOM_USER_DATA)

let mainWindow = null
let forceQuit = false
const isDev = !app.isPackaged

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
      // 兜底：5 秒后如果渲染进程没响应，强制关闭
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          forceQuit = true
          mainWindow.close()
        }
      }, 5000)
    }
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(() => {
  protocol.handle('local-file', (request) => {
    const filePath = decodeURIComponent(request.url.replace('local-file:///', ''))
    return net.fetch('file:///' + filePath)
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

ipcMain.handle('select-wechat-data-dir', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: '选择微信数据目录'
  })
  if (!result.canceled && result.filePaths.length > 0) {
    const dirPath = result.filePaths[0]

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
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.writeFileSync(filePath, data, 'utf-8')
  return true
})

ipcMain.handle('read-json', (_, filePath) => {
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, 'utf-8')
  }
  return null
})

ipcMain.handle('read-file-as-base64', (_, filePath) => {
  if (!fs.existsSync(filePath)) return null
  const buffer = fs.readFileSync(filePath)
  return buffer.toString('base64')
})

ipcMain.handle('copy-file', (_, src, destDir, newName) => {
  const dest = path.join(destDir, newName)
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true })
  }
  fs.copyFileSync(src, dest)
  return dest
})

ipcMain.handle('delete-file', (_, filePath) => {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath)
    return true
  }
  return false
})

ipcMain.handle('list-files', (_, dirPath) => {
  if (!fs.existsSync(dirPath)) return []
  return fs.readdirSync(dirPath).filter(name => {
    const full = path.join(dirPath, name)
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
    return result.filePaths[0]
  }
  return null
})
