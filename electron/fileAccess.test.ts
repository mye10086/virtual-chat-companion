import path from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { FileAccessGuard, isPathInside } from './fileAccess'

const appRoot = path.resolve('app-data')
let guard: FileAccessGuard

beforeEach(() => {
  guard = new FileAccessGuard(() => appRoot)
})

describe('FileAccessGuard', () => {
  it('allows JSON paths inside the app directory but rejects sibling and traversal paths', () => {
    const inside = path.join(appRoot, 'data', 'settings.json')
    expect(guard.assertAppPath(inside)).toBe(inside)
    expect(() => guard.assertAppPath(`${appRoot}-secret/settings.json`)).toThrow('拒绝访问')
    expect(() => guard.assertAppPath(path.join(appRoot, '..', 'outside.json'))).toThrow('拒绝访问')
  })

  it('recognizes path containment without relying on string prefixes', () => {
    expect(isPathInside(appRoot, path.join(appRoot, 'vectors', 'person.json'))).toBe(true)
    expect(isPathInside(appRoot, `${appRoot}-other/person.json`)).toBe(false)
    expect(isPathInside(appRoot, '')).toBe(false)
  })

  it('allows only the exact external media file granted by the main process', () => {
    const selected = path.resolve('exports', 'avatar.png')
    const neighbor = path.resolve('exports', 'private.png')

    expect(() => guard.assertMediaFile(selected)).toThrow('未授权')
    guard.allowMediaFile(selected)
    expect(guard.assertMediaFile(selected)).toBe(selected)
    expect(() => guard.assertMediaFile(neighbor)).toThrow('未授权')
  })

  it('allows media beneath an imported directory but not outside it', () => {
    const importRoot = path.resolve('selected-export')
    const image = path.join(importRoot, 'Images', 'one.jpg')
    guard.allowMediaRoot(importRoot)

    expect(guard.assertMediaFile(image)).toBe(image)
    expect(() => guard.assertMediaFile(path.resolve('other-export', 'two.jpg'))).toThrow('未授权')
  })

  it('rejects non-media extensions even in an allowed directory', () => {
    const importRoot = path.resolve('selected-export')
    guard.allowMediaRoot(importRoot)
    expect(() => guard.assertMediaFile(path.join(importRoot, 'credentials.txt'))).toThrow('未授权')
  })
})
