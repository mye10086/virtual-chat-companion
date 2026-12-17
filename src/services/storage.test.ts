import { describe, expect, it } from 'vitest'
import { getPersonArtifactPaths, waitForPendingWrites } from './storage'

describe('waitForPendingWrites', () => {
  it('does not finish until every queued write has completed', async () => {
    let finishWrite!: () => void
    const write = new Promise<void>(resolve => { finishWrite = resolve })
    let flushed = false
    const flushing = waitForPendingWrites([write]).then(() => { flushed = true })

    await Promise.resolve()
    expect(flushed).toBe(false)

    finishWrite()
    await flushing
    expect(flushed).toBe(true)
  })

  it('reports a failed write instead of allowing a silent close', async () => {
    const error = new Error('磁盘不可写')
    await expect(waitForPendingWrites([
      Promise.resolve(),
      Promise.reject(error)
    ])).rejects.toThrow('磁盘不可写')
  })
})

describe('getPersonArtifactPaths', () => {
  it('includes every per-person generated JSON store for deletion cleanup', () => {
    expect(getPersonArtifactPaths('/data-root', 'person-1')).toEqual([
      '/data-root/data/conversations/person-1.json',
      '/data-root/data/emojis-person-1.json',
      '/data-root/vectors/person-1.json',
      '/data-root/image-descriptions/person-1.json',
      '/data-root/emoji-descriptions/person-1.json',
      '/data-root/checkpoints/import-person-1.json'
    ])
  })
})
