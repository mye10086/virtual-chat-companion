import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readJsonWithBackup, writeJsonAtomic } from './jsonStorage'

let testRoot: string
let filePath: string

beforeEach(() => {
  testRoot = fs.mkdtempSync(path.resolve('.tmp-json-storage-'))
  filePath = path.join(testRoot, 'data.json')
})

afterEach(() => {
  fs.rmSync(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
})

describe('atomic JSON storage', () => {
  it('replaces the main file and retains the previous version as backup', () => {
    writeJsonAtomic(filePath, JSON.stringify({ version: 1 }))
    writeJsonAtomic(filePath, JSON.stringify({ version: 2 }))

    expect(JSON.parse(fs.readFileSync(filePath, 'utf-8'))).toEqual({ version: 2 })
    expect(JSON.parse(fs.readFileSync(`${filePath}.bak`, 'utf-8'))).toEqual({ version: 1 })
    expect(fs.readdirSync(testRoot).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('reads the last valid backup when the primary file is damaged', () => {
    writeJsonAtomic(filePath, JSON.stringify({ version: 1 }))
    writeJsonAtomic(filePath, JSON.stringify({ version: 2 }))
    writeJsonAtomic(filePath, JSON.stringify({ version: 3 }))
    fs.writeFileSync(filePath, '{ damaged', 'utf-8')

    expect(JSON.parse(readJsonWithBackup(filePath)!)).toEqual({ version: 2 })
  })

  it('rejects invalid JSON without touching the existing file', () => {
    const original = JSON.stringify({ safe: true })
    writeJsonAtomic(filePath, original)

    expect(() => writeJsonAtomic(filePath, '{ invalid')).toThrow()
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
  })
})
