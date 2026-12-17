import { describe, expect, it } from 'vitest'
import { partitionAnalysisKeys } from './ImportPage'
import { distributeRoundRobin } from '../services/concurrent'

describe('import analysis provider routing', () => {
  it('routes image and emoji tasks to DeepSeek and only RAG to Aliyun', () => {
    expect(partitionAnalysisKeys(['facts', 'style', 'user', 'image', 'emoji', 'rag'])).toEqual({
      deepseek: ['facts', 'style', 'user', 'image', 'emoji'],
      aliyun: ['rag']
    })
  })

  it('puts all selected analyses into one queue when only one key is available', () => {
    expect(distributeRoundRobin(['facts', 'style', 'image'], 1)).toEqual([
      ['facts', 'style', 'image']
    ])
  })

  it('spreads tasks across available keys without rejecting excess tasks', () => {
    expect(distributeRoundRobin(['facts', 'style', 'user', 'image', 'emoji'], 3)).toEqual([
      ['facts', 'image'],
      ['style', 'emoji'],
      ['user']
    ])
    expect(distributeRoundRobin(['facts'], 0)).toEqual([])
  })
})
