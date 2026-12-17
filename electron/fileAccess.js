import path from 'path'

const MEDIA_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.mp3', '.wav', '.m4a', '.aac', '.silk'])

function comparisonPath(filePath) {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathInside(root, target) {
  if (typeof root !== 'string' || typeof target !== 'string' || !root || !target) return false
  const relative = path.relative(path.resolve(root), path.resolve(target))
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

export class FileAccessGuard {
  constructor(getUserDataPath) {
    this.getUserDataPath = getUserDataPath
    this.mediaRoots = new Set()
    this.mediaFiles = new Set()
  }

  assertAppPath(filePath) {
    if (!isPathInside(this.getUserDataPath(), filePath)) {
      throw new Error('拒绝访问应用数据目录以外的路径')
    }
    return path.resolve(filePath)
  }

  allowMediaRoot(root) {
    if (typeof root === 'string' && root) this.mediaRoots.add(comparisonPath(root))
  }

  allowMediaFile(filePath) {
    if (typeof filePath === 'string' && filePath) this.mediaFiles.add(comparisonPath(filePath))
  }

  assertMediaFile(filePath) {
    const extension = typeof filePath === 'string' ? path.extname(filePath).toLowerCase() : ''
    const resolved = typeof filePath === 'string' && filePath ? path.resolve(filePath) : ''
    const allowed = resolved && MEDIA_EXTENSIONS.has(extension) && (
      isPathInside(this.getUserDataPath(), resolved) ||
      this.mediaFiles.has(comparisonPath(resolved)) ||
      [...this.mediaRoots].some(root => isPathInside(root, resolved))
    )
    if (!allowed) throw new Error('拒绝访问未授权的媒体文件')
    return resolved
  }
}
