import { describe, expect, it } from 'vitest'
import { partitionAnalysisKeys } from './ImportPage'

describe('import analysis provider routing', () => {
  it('routes image and emoji tasks to DeepSeek and only RAG to Aliyun', () => {
    expect(partitionAnalysisKeys(['facts', 'style', 'user', 'image', 'emoji', 'rag'])).toEqual({
      deepseek: ['facts', 'style', 'user', 'image', 'emoji'],
      aliyun: ['rag']
    })
  })
})
