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

describe('raw conversation style statistics', () => {
  it('does not merge separate turns or count media as text bubbles', () => {
    const stats = computeStyleStats(history, '小林', '小周')
    expect(stats.bursts.bubbleLengths).toEqual([2, 1, 2])
    expect(stats.bursts.burstRatio).toBe(0.67)
    expect(stats.bursts.avgBubblesPerBurst).toBe(2)
    expect(stats.bursts.maxBubbles).toBe(2)
    expect(stats.punctuation['句号']).toBe(0)
  })

  it('samples single and multi-bubble turns directly from real historical groups', () => {
    const two = createTurnStylePlan(variedHistory, '小林', '小周', '给我讲讲', () => 0)
    const four = createTurnStylePlan(variedHistory, '小林', '小周', '给我讲讲', () => 0.5)
    const single = createTurnStylePlan(variedHistory, '小林', '小周', '给我讲讲', () => 0.99)

    expect(two.targetBubbleCount).toBe(2)
    expect(four.targetBubbleCount).toBe(4)
    expect(single.targetBubbleCount).toBe(1)
    expect(four.hasStyleData).toBe(true)
    expect(four.forceSingleBubble).toBe(false)
    expect(four.avgLength).toBeGreaterThan(0)
    expect(four.periodPerThousand).toBe(0)
  })

  it('keeps simple greetings to one bubble regardless of the sampled group', () => {
    const plan = createTurnStylePlan(variedHistory, '小林', '小周', '在吗', () => 0.5)
    expect(plan.targetBubbleCount).toBe(1)
    expect(plan.forceSingleBubble).toBe(true)
  })

  it('keeps a rare real 19-bubble burst rare instead of deleting or normalizing it', () => {
    const longHistory = [
      ...Array.from({ length: 19 }, (_, index) => message(`long-${index}`, '小林', `第${index + 1}句`, index * 10)),
      message('separator', '小周', '好', 200),
      message('single', '小林', '来了', 210)
    ]

    expect(createTurnStylePlan(longHistory, '小林', '小周', '给我讲讲', () => 0).targetBubbleCount).toBe(19)
    expect(createTurnStylePlan(longHistory, '小林', '小周', '给我讲讲', () => 0.99).targetBubbleCount).toBe(1)
  })

  it('does not invent a strong burst habit without multi-bubble evidence', () => {
    const singleHistory = [message('1', '小林', '我看看', 0)]
    const plan = createTurnStylePlan(singleHistory, '小林', '小周', '给我讲讲')
    expect(plan.targetBubbleCount).toBe(1)
    expect(plan.burstRatio).toBe(0)
    expect(plan.forceSingleBubble).toBe(false)
  })
})
