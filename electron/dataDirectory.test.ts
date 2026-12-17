import path from 'path'
import { describe, expect, it } from 'vitest'
import { resolveUserDataPath } from './dataDirectory'

describe('resolveUserDataPath', () => {
  const defaultPath = path.resolve('standard-data')
  const legacyPath = path.resolve('legacy-data')

  it('uses the standard per-user directory for a new installation', () => {
    expect(resolveUserDataPath({
      defaultPath,
      configuredPath: '',
      legacyPath,
      pathExists: () => false
    })).toBe(defaultPath)
  })

  it('keeps existing legacy data available without requiring that drive elsewhere', () => {
    expect(resolveUserDataPath({
      defaultPath,
      configuredPath: '',
      legacyPath,
      pathExists: candidate => candidate === path.join(legacyPath, 'data', 'digital-persons.json')
    })).toBe(legacyPath)
  })

  it('allows an explicit data directory to take precedence', () => {
    const configuredPath = path.resolve('chosen-data')
    expect(resolveUserDataPath({
      defaultPath,
      configuredPath,
      legacyPath,
      pathExists: () => true
    })).toBe(configuredPath)
  })
})
