import { describe, expect, it } from 'vitest'
import { summarizeImageCategories } from './imageCategories'

describe('image category summaries', () => {
  it('counts five cat pictures as five cats', () => {
    const result = summarizeImageCategories(Array.from({ length: 5 }, () => ({
      description: '一只橘猫趴在沙发上'
    })))

    expect(result).toEqual([{ category: '猫咪', count: 5 }])
  })

  it('recognizes common categories and sorts them by count', () => {
    const result = summarizeImageCategories([
      { description: '微信聊天界面截图，包含几条消息' },
      { description: '电脑屏幕上的应用页面截图' },
      { description: '健身房里摆着哑铃和杠铃' },
      { description: '一只金毛犬在草地上' },
      { description: '一桌火锅和饮料' }
    ])

    expect(result).toEqual([
      { category: '聊天/界面截图', count: 2 },
      { category: '其他宠物', count: 1 },
      { category: '健身运动', count: 1 },
      { category: '美食饮品', count: 1 }
    ])
  })

  it('counts every picture exactly once', () => {
    const descriptions = [
      { description: '游戏界面截图里有一只猫，旁边放着咖啡' },
      { description: '一个人在健身房自拍' },
      { description: '无法判断具体内容' }
    ]
    const result = summarizeImageCategories(descriptions)

    expect(result.reduce((sum, item) => sum + item.count, 0)).toBe(descriptions.length)
    expect(result).toContainEqual({ category: '猫咪', count: 1 })
    expect(result).toContainEqual({ category: '健身运动', count: 1 })
    expect(result).toContainEqual({ category: '其他', count: 1 })
  })

  it('omits empty categories and handles an empty cache', () => {
    expect(summarizeImageCategories([])).toEqual([])
    expect(summarizeImageCategories([{ description: '一张难以辨认的图片' }]))
      .toEqual([{ category: '其他', count: 1 }])
  })
})
