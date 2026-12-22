import { describe, expect, it } from 'vitest'
import { ChatMessage } from '../types'
import { computeStyleStats, createTurnStylePlan } from './styleStats'

function message(
  id: string,
  senderName: string,
  content: string,
  seconds: number,
  options: Partial<Pick<ChatMessage, 'isImage' | 'isEmoji'>> = {}
): ChatMessage {
  return {
    id, senderName, content,
    timestamp: new Date(seconds * 1000).toISOString(),
    isImage: options.isImage || false,
    isEmoji: options.isEmoji || false
  }
}

const history = [
  message('1', '小林', '哈哈', 0),
  message('2', '小林', '笑死', 10),
  message('3', '小周', '你们聊啥', 20),
  message('4', '小林', '我看看', 30),
  message('5', '小周', '图片呢', 40),
  message('6', '小林', '[图片]', 50, { isImage: true }),
  message('7', '小林', '等等', 60),
  message('8', '小林', '来了', 70)
]

describe('raw conversation style statistics', () => {
  it('does not merge separate turns or count media as text bubbles', () => {
    const stats = computeStyleStats(history, '小林', '小周')
    expect(stats.bursts.bubbleLengths).toEqual([2, 1, 2])
    expect(stats.bursts.burstRatio).toBe(0.67)
    expect(stats.bursts.avgBubblesPerBurst).toBe(2)
    expect(stats.bursts.maxBubbles).toBe(2)
    expect(stats.punctuation['句号']).toBe(0)
  })

  it('selects a real multi-bubble pattern for an ordinary reply', () => {
    const values = [0, 0.99]
    const plan = createTurnStylePlan(history, '小林', '小周', '给我讲讲', () => values.shift() ?? 0)
    expect(plan.hasStyleData).toBe(true)
    expect(plan.bubbleCount).toBe(2)
    expect(plan.avgLength).toBeGreaterThan(0)
    expect(plan.periodPerThousand).toBe(0)
  })

  it('keeps simple greetings to one bubble', () => {
    const plan = createTurnStylePlan(history, '小林', '小周', '在吗', () => 0)
    expect(plan.bubbleCount).toBe(1)
  })

  it('avoids a third consecutive single-bubble reply in ordinary conversation', () => {
    const plan = createTurnStylePlan(history, '小林', '小周', '后来呢', () => 0.99, 2)
    expect(plan.bubbleCount).toBe(2)

    const stillRandom = createTurnStylePlan(history, '小林', '小周', '后来呢', () => 0.99, 1)
    expect(stillRandom.bubbleCount).toBe(1)
  })

  it('gives real three-plus bubble bursts a chance alongside two-bubble replies', () => {
    const variedHistory = [
      message('1', '小林', '哈哈', 0),
      message('2', '小林', '笑死', 10),
      message('3', '小周', '然后呢', 20),
      message('4', '小林', '我看看', 30),
      message('5', '小林', '等等', 40),
      message('6', '小林', '马上来', 50),
      message('7', '小林', '别急', 60),
      message('8', '小周', '好', 70),
      message('9', '小林', '来了', 80)
    ]

    const extendedValues = [0, 0, 0.99]
    const extended = createTurnStylePlan(variedHistory, '小林', '小周', '给我讲讲', () => extendedValues.shift() ?? 0)
    expect(extended.bubbleCount).toBe(4)

    const shortValues = [0, 0.99, 0]
    const short = createTurnStylePlan(variedHistory, '小林', '小周', '给我讲讲', () => shortValues.shift() ?? 0)
    expect(short.bubbleCount).toBe(2)
  })
})
