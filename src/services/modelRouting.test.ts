import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AliyunConfig, ApiConfig, ChatMessage, ConversationMessage, DigitalPerson } from '../types'
import { AiService } from './ai'
import { callLlm, FactsService } from './facts'
import { DeepSeekService } from './deepseek'
import { AliyunService } from './aliyun'

const aliyunConfig: AliyunConfig = {
  apiKey: 'synthetic-aliyun-key',
  endpoint: 'https://dashscope.example.com/compatible-mode/v1',
  chatModel: 'qwen-plus-latest',
  embeddingModel: 'qwen3.7-text-embedding'
}

const deepSeekConfig: ApiConfig = {
  id: 'deepseek',
  name: 'DeepSeek',
  apiUrl: 'https://api.deepseek.com',
  apiKey: 'synthetic-deepseek-key',
  model: 'deepseek-flash',
  isActive: true
}

const person: DigitalPerson = {
  id: 'synthetic-person',
  name: '小林',
  chatHistory: [],
  styleDescription: '',
  createdAt: new Date(0).toISOString(),
  sourceFile: 'synthetic-test'
}

function completion(content: string) {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] })
  } as Response
}

function factCompletion(sourceMessageIds: string[]) {
  return completion(JSON.stringify({
    facts: [{
      subject: 'target', category: '爱好', entity: '露营', fact: '喜欢露营',
      context: '聊到周末活动', timeStart: '2026-01-01', timeEnd: null,
      tier: 'core', status: 'current', confidence: 'high', sourceMessageIds
    }]
  }))
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>, call = 0) {
  return JSON.parse(fetchMock.mock.calls[call][1].body)
}

beforeEach(() => {
  vi.stubGlobal('window', {
    electronAPI: {
      getAppDataPath: async () => '/data',
      readJson: async () => null
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('model request routing', () => {
  it('uses the Aliyun key and qwen-plus-latest for realtime chat', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('收到|||马上来'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(person, [], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '收到', emoji: undefined, image: undefined }, { text: '马上来', emoji: undefined, image: undefined }]
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://dashscope.example.com/compatible-mode/v1/chat/completions')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer synthetic-aliyun-key')
    expect(requestBody(fetchMock).model).toBe('qwen-plus-latest')
  })

  it('uses deepseek-chat for realtime and proactive chat when DeepSeek is selected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('收到'))
    vi.stubGlobal('fetch', fetchMock)

    await AiService.chat(person, [], aliyunConfig, deepSeekConfig, 'deepseek')
    await AiService.proactiveChat(person, [], aliyunConfig, deepSeekConfig, 'deepseek')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (let call = 0; call < 2; call += 1) {
      expect(fetchMock.mock.calls[call][0]).toBe('https://api.deepseek.com/chat/completions')
      expect(fetchMock.mock.calls[call][1].headers.Authorization).toBe('Bearer synthetic-deepseek-key')
      expect(requestBody(fetchMock, call).model).toBe('deepseek-chat')
    }
  })

  it('keeps a user first-person fitness fact in the immediate conversation', async () => {
    const context: ConversationMessage[] = [
      { id: 'fact', role: 'user', content: '我健身三年了', timestamp: '2026-12-22T04:00:00.000Z' },
      { id: 'a1', role: 'assistant', content: '练什么，练车吗', timestamp: '2026-12-22T04:01:00.000Z' },
      { id: 'clarify', role: 'user', content: '健身', timestamp: '2026-12-22T04:02:00.000Z' },
      { id: 'a2', role: 'assistant', content: '哦哦健身啊', timestamp: '2026-12-22T04:03:00.000Z' },
      { id: 'question', role: 'user', content: '你记不记得我健身多久了', timestamp: '2026-12-22T04:04:00.000Z' }
    ]
    const fetchMock = vi.fn().mockResolvedValue(completion('你健身三年了'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(person, context, aliyunConfig)).resolves.toEqual({
      messages: [{ text: '你健身三年了', emoji: undefined, image: undefined }]
    })
    const body = requestBody(fetchMock)
    expect(body.messages[0].content).toContain('用户消息里的“我”指用户本人')
    expect(body.messages[0].content).toContain('应直接回答三年')
    expect(body.messages.slice(1).map((message: any) => message.content)).toEqual([
      '我健身三年了', '练什么，练车吗', '健身', '哦哦健身啊', '你记不记得我健身多久了'
    ])
  })

  it('combines the rolling summary, pending originals and recent messages', async () => {
    const rememberedPerson: DigitalPerson = {
      ...person,
      userName: '小周',
      sessionSummary: '用户小周明确说自己健身三年。',
      sessionSummaryThroughId: 'm5'
    }
    const context: ConversationMessage[] = Array.from({ length: 30 }, (_, index) => ({
      id: `m${index + 1}`,
      role: index === 29 ? 'user' : index % 2 === 0 ? 'user' : 'assistant',
      content: index === 29 ? '你记不记得我健身多久了' : `第 ${index + 1} 条消息`,
      timestamp: '2026-12-22T04:00:00.000Z'
    }))
    const fetchMock = vi.fn().mockResolvedValue(completion('你健身三年了'))
    vi.stubGlobal('fetch', fetchMock)

    await AiService.chat(rememberedPerson, context, aliyunConfig)
    const body = requestBody(fetchMock)
    expect(body.messages[0].content).toContain('用户小周明确说自己健身三年。')
    expect(body.messages[0].content).toContain('第 6 条消息')
    expect(body.messages[0].content).toContain('第 10 条消息')
    expect(body.messages[0].content).not.toContain('第 11 条消息')
    expect(body.messages).toHaveLength(21)
    expect(body.messages[1].content).toBe('第 11 条消息')
    expect(body.messages[20].content).toBe('你记不记得我健身多久了')
  })

  it('grounds historical schedules in the current date and their original timestamps', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 21, 14, 50))
    const datedPerson: DigitalPerson = {
      ...person,
      chatHistory: [{
        id: 'schedule', senderName: '小林', content: '我7月7号回去',
        timestamp: '2026-06-01T08:00:00.000Z', isImage: false, isEmoji: false
      }],
      factsProfile: '【事件时间线】\n- [2026-06-01] 曾说计划7月7日回去'
    }
    const fetchMock = vi.fn().mockResolvedValue(completion('之前那个日期已经过了，现在还没重新定'))
    vi.stubGlobal('fetch', fetchMock)

    await AiService.chat(datedPerson, [{
      id: 'question', role: 'user', content: '那你什么时候回来', timestamp: '2026-12-21T06:50:00.000Z'
    }], aliyunConfig)

    const prompt = requestBody(fetchMock).messages[0].content
    expect(prompt).toContain('2026年12月21日 星期一 14:50')
    expect(prompt).toContain('[2026-06-01] 小林: 我7月7号回去')
    expect(prompt).toContain('如果计划日期已经早于现在')
    expect(prompt).toContain('如果旧计划已过期且没有更新后的安排')
    expect(prompt).toContain('绝不能自行编造一个新日期')
    expect(prompt).toContain('必须结合记录日期和当前时间使用')
    expect(prompt).toContain('即使你在前几轮已经错误地重复过旧日期')
  })

  it('grounds same-day meal answers in the current afternoon time', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 21, 15, 16))
    const fetchMock = vi.fn().mockResolvedValue(completion('还没呢，晚上准备吃'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(person, [{
      id: 'meal-question', role: 'user', content: '冬至有没有吃饺子啊', timestamp: '2026-12-21T07:16:00.000Z'
    }], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '还没呢，晚上准备吃', emoji: undefined, image: undefined }]
    })

    const prompt = requestBody(fetchMock).messages[0].content
    expect(prompt).toContain('2026年12月21日 星期一 15:16')
    expect(prompt).toContain('午饭时段通常已过，晚饭还没到')
    expect(prompt).toContain('下午三点多被问“冬至有没有吃饺子”')
    expect(prompt).toContain('不要凭空回答“刚煮完一锅”')
    expect(prompt).toContain('更自然的是“还没呢，晚上准备吃”')
    expect(prompt).toContain('以最新对话为准')
  })

  it('repairs an expired schedule answer instead of repeating earlier mistakes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 21, 15, 18))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completion('7月7号啊，都说了好几遍了'))
      .mockResolvedValueOnce(completion('之前说的7月7号已经过了，新的时间还没定'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(person, [
      { id: 'old-answer', role: 'assistant', content: '不是说了嘛，7月7号', timestamp: '2026-12-21T07:17:00.000Z' },
      { id: 'question', role: 'user', content: '那你什么时候回来', timestamp: '2026-12-21T07:18:00.000Z' }
    ], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '之前说的7月7号已经过了，新的时间还没定', emoji: undefined, image: undefined }]
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const repairBody = requestBody(fetchMock, 1)
    expect(repairBody.messages[0].content).toContain('2026年12月21日')
    expect(repairBody.messages[0].content).toContain('不得编造新日期')
    expect(repairBody.messages[1].content).toContain('那你什么时候回来')
    expect(repairBody.messages[1].content).toContain('7月7号啊，都说了好几遍了')
  })

  it('does not rewrite a schedule answer that explicitly marks the date as past', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 21, 15, 18))
    const fetchMock = vi.fn().mockResolvedValue(completion('之前说的7月7号已经过了，新的时间还没定'))
    vi.stubGlobal('fetch', fetchMock)

    await AiService.chat(person, [{
      id: 'question', role: 'user', content: '那你什么时候回来', timestamp: '2026-12-21T07:18:00.000Z'
    }], aliyunConfig)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('uses compact biographies instead of duplicating detailed profiles', async () => {
    const bioPerson: DigitalPerson = {
      ...person,
      userName: '小周',
      factsProfile: '非常详细的人物事实清单和原始证据',
      userPersona: '非常详细的用户事实清单',
      personaBio: '小林性格随和，喜欢露营。',
      userBio: '小周喜欢徒步，是小林的朋友。',
      currentState: '两人目前保持联系。',
      bioStatus: 'ready'
    }
    const fetchMock = vi.fn().mockResolvedValue(completion('知道啦'))
    vi.stubGlobal('fetch', fetchMock)

    await AiService.chat(bioPerson, [], aliyunConfig)

    const prompt = requestBody(fetchMock).messages[0].content
    expect(prompt).toContain('小林性格随和，喜欢露营。')
    expect(prompt).toContain('小周喜欢徒步，是小林的朋友。')
    expect(prompt).toContain('两人目前保持联系。')
    expect(prompt).not.toContain('非常详细的人物事实清单和原始证据')
    expect(prompt).not.toContain('非常详细的用户事实清单')
  })

  it('falls back to updated detailed profiles while a biography is pending', async () => {
    const bioPerson: DigitalPerson = {
      ...person,
      factsProfile: '已经更新的详细事实',
      personaBio: '尚未同步的旧小传',
      bioStatus: 'pending'
    }
    const fetchMock = vi.fn().mockResolvedValue(completion('知道啦'))
    vi.stubGlobal('fetch', fetchMock)

    await AiService.chat(bioPerson, [], aliyunConfig)

    const prompt = requestBody(fetchMock).messages[0].content
    expect(prompt).toContain('已经更新的详细事实')
    expect(prompt).not.toContain('尚未同步的旧小传')
  })

  it('defaults ordinary replies to the real burst habit and removes uncharacteristic trailing periods', async () => {
    const styledPerson: DigitalPerson = {
      ...person,
      userName: '小周',
      chatHistory: [
        { id: '1', senderName: '小林', content: '哈哈', timestamp: '1970-01-01T00:00:00.000Z', isImage: false, isEmoji: false },
        { id: '2', senderName: '小林', content: '笑死', timestamp: '1970-01-01T00:00:10.000Z', isImage: false, isEmoji: false },
        { id: '3', senderName: '小周', content: '你们聊啥', timestamp: '1970-01-01T00:00:20.000Z', isImage: false, isEmoji: false },
        { id: '4', senderName: '小林', content: '我看看', timestamp: '1970-01-01T00:00:30.000Z', isImage: false, isEmoji: false }
      ],
      stylePersona: '【气泡习惯】有连发短句\n【标点习惯】句号很少'
    }
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const fetchMock = vi.fn().mockResolvedValue(completion('我看看。|||马上来。'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(styledPerson, [
      { id: 'previous-question-1', role: 'user', content: '在忙吗', timestamp: '2026-12-22T02:58:00.000Z' },
      { id: 'previous-answer-1', role: 'assistant', content: '没有', timestamp: '2026-12-22T02:58:10.000Z' },
      { id: 'previous-question-2', role: 'user', content: '在干嘛', timestamp: '2026-12-22T02:59:00.000Z' },
      { id: 'previous-answer-2', role: 'assistant', content: '刷手机', timestamp: '2026-12-22T02:59:10.000Z' },
      { id: 'question', role: 'user', content: '给我讲讲', timestamp: '2026-12-22T03:00:00.000Z' }
    ], aliyunConfig)).resolves.toEqual({
      messages: [
        { text: '我看看', emoji: undefined, image: undefined },
        { text: '马上来', emoji: undefined, image: undefined }
      ]
    })

    const prompt = requestBody(fetchMock).messages[0].content
    expect(prompt).toContain('连发时平均 2 个气泡')
    expect(prompt).toContain('本轮从真实历史气泡组中抽到 2 个')
    expect(prompt).toContain('因此输出 2 个短气泡')
    expect(prompt).toContain('用 1 个 ||| 连接')
    expect(prompt).toContain('即使答案像“冬至啊”一样短')
    expect(prompt).toContain('原始聊天很少使用句号')
    expect(prompt).toContain('严格遵循！这是最重要的指令')
    expect(prompt).toContain('多用，不是偶尔')
  })

  it('allows and preserves a four-bubble reply within the real burst range', async () => {
    const styledPerson: DigitalPerson = {
      ...person,
      userName: '小周',
      chatHistory: [
        { id: '1', senderName: '小林', content: '哈哈', timestamp: '1970-01-01T00:00:00.000Z', isImage: false, isEmoji: false },
        { id: '2', senderName: '小林', content: '笑死', timestamp: '1970-01-01T00:00:10.000Z', isImage: false, isEmoji: false },
        { id: '3', senderName: '小周', content: '然后呢', timestamp: '1970-01-01T00:00:20.000Z', isImage: false, isEmoji: false },
        { id: '4', senderName: '小林', content: '我看看', timestamp: '1970-01-01T00:00:30.000Z', isImage: false, isEmoji: false },
        { id: '5', senderName: '小林', content: '等等', timestamp: '1970-01-01T00:00:40.000Z', isImage: false, isEmoji: false },
        { id: '6', senderName: '小林', content: '马上来', timestamp: '1970-01-01T00:00:50.000Z', isImage: false, isEmoji: false },
        { id: '7', senderName: '小林', content: '别急', timestamp: '1970-01-01T00:01:00.000Z', isImage: false, isEmoji: false }
      ]
    }
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    const fetchMock = vi.fn().mockResolvedValue(completion('哈哈|||我看看|||马上来|||别急'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(styledPerson, [{
      id: 'question', role: 'user', content: '给我讲讲', timestamp: '2026-12-22T03:00:00.000Z'
    }], aliyunConfig)).resolves.toEqual({
      messages: [
        { text: '哈哈', emoji: undefined, image: undefined },
        { text: '我看看', emoji: undefined, image: undefined },
        { text: '马上来', emoji: undefined, image: undefined },
        { text: '别急', emoji: undefined, image: undefined }
      ]
    })

    const prompt = requestBody(fetchMock).messages[0].content
    expect(prompt).toContain('连发时平均 3 个气泡')
    expect(prompt).toContain('本轮从真实历史气泡组中抽到 4 个')
    expect(prompt).toContain('因此输出 4 个短气泡')
    expect(prompt).toContain('用 3 个 ||| 连接')
    expect(prompt).toContain('即使答案像“冬至啊”一样短')
  })

  it('repairs a keyword-only answer into the person\'s normal three-bubble style', async () => {
    const styledPerson: DigitalPerson = {
      ...person,
      userName: '小周',
      chatHistory: [
        { id: '1', senderName: '小林', content: '哈哈', timestamp: '1970-01-01T00:00:00.000Z', isImage: false, isEmoji: false },
        { id: '2', senderName: '小林', content: '我看看', timestamp: '1970-01-01T00:00:10.000Z', isImage: false, isEmoji: false },
        { id: '3', senderName: '小林', content: '马上来', timestamp: '1970-01-01T00:00:20.000Z', isImage: false, isEmoji: false },
        { id: '4', senderName: '小周', content: '好', timestamp: '1970-01-01T00:00:30.000Z', isImage: false, isEmoji: false }
      ]
    }
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completion('冬至啊'))
      .mockResolvedValueOnce(completion('冬至啊|||今天冬至呢|||你吃饺子没'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.chat(styledPerson, [{
      id: 'question', role: 'user', content: '知道今天什么日子吗', timestamp: '2026-12-22T03:00:00.000Z'
    }], aliyunConfig)).resolves.toEqual({
      messages: [
        { text: '冬至啊', emoji: undefined, image: undefined },
        { text: '今天冬至呢', emoji: undefined, image: undefined },
        { text: '你吃饺子没', emoji: undefined, image: undefined }
      ]
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const repairBody = requestBody(fetchMock, 1)
    expect(repairBody.messages[0].content).toContain('普通回复必须恰好 3 个气泡')
    expect(repairBody.messages[0].content).toContain('不得编造新的事实')
    expect(repairBody.messages[1].content).toContain('需要修正的草稿：冬至啊')
  })

  it('uses the same Aliyun role model for proactive chat', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('刚看到一家新店'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(AiService.proactiveChat(person, [], aliyunConfig)).resolves.toBe('刚看到一家新店')
    expect(requestBody(fetchMock).model).toBe('qwen-plus-latest')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer synthetic-aliyun-key')
  })

  it('disables thinking for fast facts extraction', async () => {
    const fetchMock = vi.fn().mockResolvedValue(factCompletion(['m1']))
    vi.stubGlobal('fetch', fetchMock)
    const history: ChatMessage[] = [{
      id: 'm1', senderName: '小林', content: '我上周末去露营了', timestamp: '2026-01-01T08:00:00.000Z', isImage: false, isEmoji: false
    }]

    await FactsService.extract('小林', history, deepSeekConfig, undefined, undefined, 'fast')
    const body = requestBody(fetchMock)
    expect(body.model).toBe('deepseek-flash')
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('disables thinking for deep batch extraction but keeps it for consolidation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(factCompletion(['m0']))
      .mockResolvedValueOnce(factCompletion(['m100']))
      .mockResolvedValueOnce(factCompletion(['m0', 'm100']))
    vi.stubGlobal('fetch', fetchMock)
    const history: ChatMessage[] = Array.from({ length: 101 }, (_, i) => ({
      id: `m${i}`, senderName: '小林', content: `我上周末去露营了 ${i}`, timestamp: '2026-01-01T08:00:00.000Z', isImage: false, isEmoji: false
    }))

    await FactsService.extract('小林', history, deepSeekConfig, undefined, undefined, 'deep')
    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const call of [0, 1]) {
      const body = requestBody(fetchMock, call)
      expect(body.thinking).toEqual({ type: 'disabled' })
      expect(body.reasoning_effort).toBeUndefined()
    }
    const consolidationBody = requestBody(fetchMock, 2)
    expect(consolidationBody.thinking).toEqual({ type: 'enabled' })
    expect(consolidationBody.reasoning_effort).toBe('high')
  })

  it('retries without thinking when a reasoning response has no final content', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: '', reasoning_content: '正在分析聊天记录' } }] })
      } as Response)
      .mockResolvedValueOnce(completion('[- 2026.01] 喜欢露营'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(callLlm(deepSeekConfig, '抽取事实', '聊天记录', undefined, 1500, 'enabled'))
      .resolves.toBe('[- 2026.01] 喜欢露营')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(requestBody(fetchMock, 0).thinking).toEqual({ type: 'enabled' })
    expect(requestBody(fetchMock, 1).thinking).toEqual({ type: 'disabled' })
    expect(requestBody(fetchMock, 1).reasoning_effort).toBeUndefined()
  })

  it('sends multimodal image input to DeepSeek with thinking disabled', async () => {
    const fetchMock = vi.fn().mockResolvedValue(completion('一只橘猫趴在窗边'))
    vi.stubGlobal('fetch', fetchMock)
    const imageDataUrl = 'data:image/png;base64,c3ludGhldGlj'

    await expect(DeepSeekService.describeImage({ ...deepSeekConfig, model: 'deepseek-v4-pro' }, imageDataUrl, '聊到了宠物'))
      .resolves.toBe('一只橘猫趴在窗边')
    const body = requestBody(fetchMock)
    expect(body.model).toBe('deepseek-flash')
    expect(body.max_tokens).toBe(400)
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.messages[0].content[0]).toEqual({ type: 'image_url', image_url: { url: imageDataUrl, detail: 'original' } })
    expect(body.messages[0].content[1].type).toBe('text')
    expect(body.messages[0].content[1].text).toContain('根据图片实际可见的内容')
    expect(body.messages[0].content[1].text).toContain('必须明确写“截图”')
    expect(body.messages[0].content[1].text).toContain('聊天上下文（仅辅助，不是图片内容）：“聊到了宠物”')
  })

  it('requests 1024-dimensional qwen3.7 embeddings from Aliyun', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ index: 0, embedding: [0.1, 0.2] }] })
    } as Response)
    vi.stubGlobal('fetch', fetchMock)

    await expect(AliyunService.embed(aliyunConfig, ['合成中文记忆'])).resolves.toEqual([[0.1, 0.2]])
    const body = requestBody(fetchMock)
    expect(body.model).toBe('qwen3.7-text-embedding')
    expect(body.dimensions).toBe(1024)
    expect(body.encoding_format).toBe('float')
    expect(body.text_type).toBeUndefined()
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer synthetic-aliyun-key')
  })

  it('does not send DeepSeek-only thinking fields to custom providers', async () => {
    const customConfig = { ...deepSeekConfig, apiUrl: 'https://llm.example.com/v1' }
    const fetchMock = vi.fn().mockResolvedValue(factCompletion(['m1']))
    vi.stubGlobal('fetch', fetchMock)
    const history: ChatMessage[] = [{
      id: 'm1', senderName: '小林', content: '我上周末去露营了', timestamp: '2026-01-01T08:00:00.000Z', isImage: false, isEmoji: false
    }]

    await FactsService.extract('小林', history, customConfig, undefined, undefined, 'deep')
    const body = requestBody(fetchMock)
    expect(body.thinking).toBeUndefined()
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('sends a real selected photo by catalog number', async () => {
    const imagePerson: DigitalPerson = {
      ...person,
      userName: '我',
      chatHistory: [{
        id: 'image-1', senderName: '小林', content: '[图片]', timestamp: '2026-01-01T08:00:00.000Z',
        isImage: true, imagePath: '/images/fitness.jpg', isEmoji: false, imageContext: '前文：最近健身成果'
      }]
    }
    vi.stubGlobal('window', {
      electronAPI: {
        getAppDataPath: async () => '/data',
        readJson: async () => JSON.stringify([{ imagePath: '/images/fitness.jpg', description: '健身房腹肌自拍' }])
      }
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion('给你看[IMAGE:#1]')))

    await expect(AiService.chat(imagePerson, [], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '给你看', emoji: undefined, image: '/images/fitness.jpg' }]
    })
  })

  it('never falls back to a random photo when the requested content is absent', async () => {
    const imagePerson: DigitalPerson = {
      ...person,
      chatHistory: [{
        id: 'image-1', senderName: '小林', content: '[图片]', timestamp: '2026-01-01T08:00:00.000Z',
        isImage: true, imagePath: '/images/fitness.jpg', isEmoji: false
      }]
    }
    vi.stubGlobal('window', {
      electronAPI: {
        getAppDataPath: async () => '/data',
        readJson: async () => JSON.stringify([{ imagePath: '/images/fitness.jpg', description: '健身房腹肌自拍' }])
      }
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion('没翻到[IMAGE:滑雪比赛]')))

    await expect(AiService.chat(imagePerson, [], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '没翻到', emoji: undefined, image: undefined }]
    })
  })

  it('ignores invalid photo numbers instead of inventing an image', async () => {
    const imagePerson: DigitalPerson = {
      ...person,
      chatHistory: [{
        id: 'image-1', senderName: '小林', content: '[图片]', timestamp: '2026-01-01T08:00:00.000Z',
        isImage: true, imagePath: '/images/fitness.jpg', isEmoji: false
      }]
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion('你看[IMAGE:#99]')))

    await expect(AiService.chat(imagePerson, [], aliyunConfig)).resolves.toEqual({
      messages: [{ text: '你看', emoji: undefined, image: undefined }]
    })
  })

  it('turns a bare image placeholder into another relevant photo for a follow-up', async () => {
    const imagePerson: DigitalPerson = {
      ...person,
      chatHistory: [1, 2].map(index => ({
        id: `cat-${index}`, senderName: '小林', content: '[图片]', timestamp: `2026-01-0${index}T08:00:00.000Z`,
        isImage: true, imagePath: `/images/cat-${index}.jpg`, isEmoji: false
      }))
    }
    vi.stubGlobal('window', {
      electronAPI: {
        getAppDataPath: async () => '/data',
        readJson: async () => JSON.stringify([1, 2].map(index => ({
          imagePath: `/images/cat-${index}.jpg`, description: '一只长毛猫站在木地板上'
        })))
      }
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion('[图片]')))
    const context: ConversationMessage[] = [
      { id: 'u1', role: 'user', content: '给我看看你的猫', timestamp: '2026-12-22T06:00:00.000Z' },
      { id: 'a1', role: 'assistant', content: '', timestamp: '2026-12-22T06:00:01.000Z', isImage: true, imagePath: '/images/cat-1.jpg' },
      { id: 'u2', role: 'user', content: '还有吗', timestamp: '2026-12-22T06:01:00.000Z' }
    ]

    await expect(AiService.chat(imagePerson, context, aliyunConfig)).resolves.toEqual({
      messages: [{ text: '', emoji: undefined, image: '/images/cat-2.jpg' }]
    })
  })

  it('selects a requested scenery photo when the model only answers with an ellipsis', async () => {
    const imagePerson: DigitalPerson = {
      ...person,
      chatHistory: [1, 2].map(index => ({
        id: `view-${index}`, senderName: '小林', content: '[图片]', timestamp: `2026-01-0${index}T08:00:00.000Z`,
        isImage: true, imagePath: `/images/view-${index}.jpg`, isEmoji: false
      }))
    }
    vi.stubGlobal('window', {
      electronAPI: {
        getAppDataPath: async () => '/data',
        readJson: async () => JSON.stringify([
          { imagePath: '/images/view-1.jpg', description: '城市上空的粉色晚霞' },
          { imagePath: '/images/view-2.jpg', description: '山间湖泊风景' }
        ])
      }
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion('...')))
    const context: ConversationMessage[] = [
      { id: 'u1', role: 'user', content: '看看你出去玩拍的照片', timestamp: '2026-12-22T06:00:00.000Z' }
    ]

    await expect(AiService.chat(imagePerson, context, aliyunConfig)).resolves.toEqual({
      messages: [{ text: '', emoji: undefined, image: '/images/view-2.jpg' }]
    })
    const followUp: ConversationMessage[] = [
      ...context,
      { id: 'a1', role: 'assistant', content: '', timestamp: '2026-12-22T06:00:01.000Z', isImage: true, imagePath: '/images/view-2.jpg' },
      { id: 'u2', role: 'user', content: '还有吗', timestamp: '2026-12-22T06:01:00.000Z' }
    ]
    await expect(AiService.chat(imagePerson, followUp, aliyunConfig)).resolves.toEqual({
      messages: [{ text: '', emoji: undefined, image: '/images/view-1.jpg' }]
    })
  })

  it('says there are no more matching photos instead of showing a placeholder', async () => {
    const imagePerson: DigitalPerson = {
      ...person,
      chatHistory: [{
        id: 'cat-1', senderName: '小林', content: '[图片]', timestamp: '2026-01-01T08:00:00.000Z',
        isImage: true, imagePath: '/images/cat-1.jpg', isEmoji: false
      }]
    }
    vi.stubGlobal('window', {
      electronAPI: {
        getAppDataPath: async () => '/data',
        readJson: async () => JSON.stringify([{ imagePath: '/images/cat-1.jpg', description: '一只长毛猫站在木地板上' }])
      }
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion('[图片]')))
    const context: ConversationMessage[] = [
      { id: 'u1', role: 'user', content: '给我看看你的猫', timestamp: '2026-12-22T06:00:00.000Z' },
      { id: 'a1', role: 'assistant', content: '', timestamp: '2026-12-22T06:00:01.000Z', isImage: true, imagePath: '/images/cat-1.jpg' },
      { id: 'u2', role: 'user', content: '还有吗', timestamp: '2026-12-22T06:01:00.000Z' }
    ]

    await expect(AiService.chat(imagePerson, context, aliyunConfig)).resolves.toEqual({
      messages: [{ text: '好像就这张了', emoji: undefined, image: undefined }]
    })
  })
})
