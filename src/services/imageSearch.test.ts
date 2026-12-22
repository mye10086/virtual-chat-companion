import { describe, expect, it } from 'vitest'
import { findImageByDescription } from './imageSearch'

const catalog = [
  {
    index: 1,
    path: '/images/old-gym.jpg',
    visualDesc: '健身房对镜自拍，能看到腹肌',
    context: '前文：最近练得不错',
    timestamp: '2025-01-01T00:00:00.000Z'
  },
  {
    index: 2,
    path: '/images/beach.jpg',
    visualDesc: '海边日落风景',
    context: '前文：去三亚旅游',
    timestamp: '2025-02-01T00:00:00.000Z'
  },
  {
    index: 3,
    path: '/images/new-gym.jpg',
    visualDesc: '最新健身训练成果照片',
    context: '后文：最近增肌很明显',
    timestamp: '2026-01-01T00:00:00.000Z'
  }
]

describe('findImageByDescription', () => {
  it('finds a relevant real image and prefers the newest equally relevant one', () => {
    expect(findImageByDescription(catalog, '健身')?.path).toBe('/images/new-gym.jpg')
    expect(findImageByDescription(catalog, '海边')?.path).toBe('/images/beach.jpg')
  })

  it('returns no image instead of choosing randomly when nothing matches', () => {
    expect(findImageByDescription(catalog, '滑雪比赛领奖')).toBeUndefined()
    expect(findImageByDescription(catalog, '照片')).toBeUndefined()
    expect(findImageByDescription([], '健身')).toBeUndefined()
  })

  it('extracts the actual subject from a natural photo request', () => {
    const cats = [
      { index: 1, path: '/images/screenshot.jpg', visualDesc: '手机聊天界面截图' },
      { index: 2, path: '/images/cat.jpg', visualDesc: '一只长毛猫站在木地板上' }
    ]
    expect(findImageByDescription(cats, '给我看看你的猫')?.path).toBe('/images/cat.jpg')
    expect(findImageByDescription(cats, '猫')?.path).toBe('/images/cat.jpg')
  })
})
