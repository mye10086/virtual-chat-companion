import { DigitalPerson, ConversationMessage, AliyunConfig, ApiConfig, ChatProvider } from '../types'
import { RagService } from './rag'
import { EmojiDescService } from './emojiDesc'
import { DEFAULT_CHAT_MODEL, getAliyunEmbeddingModel } from './aliyun'
import { DEFAULT_DEEPSEEK_CHAT_MODEL } from './deepseek'
import { findImageByDescription } from './imageSearch'
import { createTurnStylePlan } from './styleStats'
import { buildSessionContext } from './sessionMemory'

interface ChatResponse {
  messages: Array<{
    text: string
    emoji?: string
    image?: string
  }>
}

function isFutureScheduleQuestion(text: string): boolean {
  if (/生日|纪念日|周年|每年|周期/.test(text)) return false
  return /什么时候|啥时候|何时|哪天|几号|几时/.test(text) &&
    /回来|回去|返回|出发|到达|见面|约会|开始|结束|截止|放假|开学|上班|下班|放学|到期|离开/.test(text)
}

function hasUnqualifiedExpiredDate(text: string, now: Date): boolean {
  const datePattern = /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g
  for (const match of text.matchAll(datePattern)) {
    const year = match[1] ? Number(match[1]) : now.getFullYear()
    const month = Number(match[2])
    const day = Number(match[3])
    const candidate = new Date(year, month - 1, day, 23, 59, 59, 999)
    if (candidate.getFullYear() !== year || candidate.getMonth() !== month - 1 || candidate.getDate() !== day) continue
    if (candidate.getTime() >= now.getTime()) continue

    const start = Math.max(0, ...['。', '！', '？', '!', '?', '\n', '|'].map(mark => text.lastIndexOf(mark, match.index) + 1))
    const remaining = text.slice(match.index)
    const endMatch = remaining.match(/[。！？!?\n|]/)
    const sentence = text.slice(start, endMatch ? match.index + endMatch.index! : text.length)
    if (!/已经|早已|过了|过去|之前|原先|当时|曾经|那年|去年|历史|过期/.test(sentence)) return true
  }
  return false
}

function isMoreImagesRequest(text: string): boolean {
  return /^(?:还有吗|还有呢|还有别的吗|还有其他的吗|还有照片吗|再来一张|再来张|下一张|换一张|继续发)[！!？?。]*$/.test(text.trim())
}

function isPhotoRequest(text: string): boolean {
  const normalized = text.trim()
  if (isMoreImagesRequest(normalized)) return true
  return /照片|图片|发张|发一张|来一张/.test(normalized) && /看看|看下|看一下|给我|发|展示|分享/.test(normalized)
}

function resolveChatConnection(
  aliyun: AliyunConfig | undefined,
  deepseek: ApiConfig | undefined,
  provider: ChatProvider = 'aliyun'
): { url: string; apiKey: string; model: string } {
  if (provider === 'deepseek') {
    if (!deepseek?.apiKey?.trim()) throw new Error('未配置可用的 DeepSeek API Key，请在设置页面填写并启用')
    const endpoint = deepseek.apiUrl?.replace(/\/+$/, '')
    if (!endpoint) throw new Error('未配置 DeepSeek API 地址')
    return {
      url: `${endpoint}/chat/completions`,
      apiKey: deepseek.apiKey.trim(),
      model: DEFAULT_DEEPSEEK_CHAT_MODEL
    }
  }
  if (!aliyun?.apiKey?.trim()) throw new Error('未配置阿里云 API Key，请在设置页面填写阿里云百炼的 Key')
  const endpoint = aliyun.endpoint?.replace(/\/+$/, '')
  if (!endpoint) throw new Error('未配置阿里云 Endpoint')
  return {
    url: `${endpoint}/chat/completions`,
    apiKey: aliyun.apiKey.trim(),
    model: aliyun.chatModel || DEFAULT_CHAT_MODEL
  }
}

export class AiService {
  static async chat(
    person: DigitalPerson,
    context: ConversationMessage[],
    config: AliyunConfig | undefined,
    deepseekConfig?: ApiConfig,
    provider: ChatProvider = 'aliyun'
  ): Promise<ChatResponse> {
    const { url, apiKey, model } = resolveChatConnection(config, deepseekConfig, provider)

    const textHistory = this.weightedSample(person.chatHistory, 50)
    const styleSample = textHistory
      .map(m => `[${m.timestamp?.slice(0, 10) || '日期未知'}] ${m.senderName}: ${m.content}`)
      .join('\n')
    const imageCatalog = await this.buildImageCatalog(person)
    const imageList = this.formatImageList(imageCatalog)
    const { recentContext, summary: sessionSummary, pendingTranscript } = buildSessionContext(person, context)
    const latestUserMessage = [...recentContext].reverse().find(m => m.role === 'user' && !m.isEmoji && !m.isImage)
    const selectRequestedImage = (): string | undefined => {
      const request = latestUserMessage?.content || ''
      const wantsMore = isMoreImagesRequest(request)
      const lastShown = [...recentContext].reverse().find(m => m.role === 'assistant' && m.isImage && m.imagePath)
      const candidates = wantsMore && lastShown
        ? imageCatalog.filter(item => item.path !== lastShown.imagePath)
        : imageCatalog
      const previousRequest = [...recentContext].reverse().find(m =>
        m.role === 'user' && !m.isImage && !m.isEmoji && m.content.trim() && !isMoreImagesRequest(m.content)
      )
      const query = wantsMore ? previousRequest?.content || '' : request
      let selected = query ? findImageByDescription(candidates, query) : undefined
      if (!selected && wantsMore && lastShown) {
        const previousImage = imageCatalog.find(item => item.path === lastShown.imagePath)
        const topic = previousImage?.visualDesc || previousImage?.context
        if (topic) selected = findImageByDescription(candidates, topic)
      }
      return selected?.path
    }
    const turnStylePlan = createTurnStylePlan(
      person.chatHistory, person.name, person.userName, latestUserMessage?.content || ''
    )
    const targetBubbleCount = turnStylePlan.typicalBubbleCount > 1
      ? turnStylePlan.minBubbleCount + Math.floor(Math.random() * (turnStylePlan.maxBubbleCount - turnStylePlan.minBubbleCount + 1))
      : 1

    let ragBlock = ''
    const embeddingModel = getAliyunEmbeddingModel(config)
    if (person.ragIndexedAt && person.ragEmbeddingModel === embeddingModel && config?.apiKey) {
      if (latestUserMessage && latestUserMessage.content.length >= 2) {
        try {
          const chunks = await RagService.retrieve(person.id, latestUserMessage.content, config, 8, person.ragEmbeddingModel)
          if (chunks.length > 0) {
            ragBlock = `\n\n【相关历史记忆 - 仅供参考真实细节，绝不要原样照搬】\n${RagService.formatChunksForPrompt(chunks)}\n\n上面是从${person.name}的真实聊天记录里检索出的相关片段，每段都标有原始记录日期。如果对方问的事情在这些片段里出现过，你回复时要符合这些片段里的事实和细节，但其中的计划、约定和临时状态必须先按当前时间校准；如果片段里没有，按事实档案处理。`
          }
        } catch (err) {
          console.warn('RAG 检索失败，跳过:', err)
        }
      }
    }

    const bioReady = person.bioStatus === 'ready'
    const personaBio = bioReady ? person.personaBio?.trim() : ''
    const userBio = bioReady ? person.userBio?.trim() : ''
    const currentState = bioReady ? person.currentState?.trim() : ''

    const factsBlock = personaBio
      ? `\n\n【${person.name}的人物小传 - 稳定人格与背景】\n${personaBio}\n\n这份小传只负责说明你是谁。具体旧事不要编造，有检索记忆时结合原始日期使用。`
      : (person.factsProfile && person.factsProfile.trim())
      ? `\n\n【关于${person.name}的已知事实档案 - 必须结合记录日期和当前时间使用】\n${person.factsProfile.trim()}\n\n如果对方提到的事情你"档案里没有"也"样本里没出现过"，就如实说"我忘了"、"没印象"、"啥时候的事"，绝对不要瞎编出一个不存在的事实！`
      : ''

    const currentStateBlock = currentState
      ? `\n\n【当前状态与近期安排】\n${currentState}\n\n这里只记录当前有效状态；如果当前对话有双方最新确认的变化，以当前对话为准。`
      : ''

    const sessionSummaryBlock = sessionSummary
      ? `\n【当前会话的滚动摘要】\n${sessionSummary}\n`
      : ''
    const pendingSessionBlock = pendingTranscript
      ? `\n【当前会话中尚未并入摘要的稍早原文】\n${pendingTranscript}\n`
      : ''

    const userBlock = userBio && person.userName
      ? `\n\n【你正在和"${person.userName}"聊天 - 用户小传】\n${userBio}\n\n这就是你聊天的对象。具体旧事由相关历史记忆补充，不要为了填充细节而编造。`
      : (person.userName && person.userPersona && person.userPersona.trim())
      ? `\n\n【你（${person.name}）正在和"${person.userName}"聊天 - 关于对方的已知事实】\n${person.userPersona.trim()}\n\n这就是你聊天的对象，TA 不是别人，是 ${person.userName}。回复时把对方当成 ${person.userName}，不要把 TA 和别人搞混。`
      : (person.userName ? `\n\n【你（${person.name}）正在和"${person.userName}"聊天】回复时把对方当成 ${person.userName}。` : '')

    const styleBlock = (person.stylePersona && person.stylePersona.trim())
      ? `\n\n【${person.name}的说话风格档案 - 严格遵循！这是最重要的指令】\n${person.stylePersona.trim()}`
      : `\n\n【风格提示】请根据上方聊天样本学习此人的说话风格，不要按 AI 助手的默认习惯回复。`

    const bubbleInstruction = turnStylePlan.forceSingleBubble
      ? '对方只是简单打招呼或应答，本轮只输出 1 个气泡，不使用 |||。'
      : turnStylePlan.typicalBubbleCount > 1
      ? `此人有明显的连发习惯，${Math.round(turnStylePlan.burstRatio * 100)}% 的历史消息组是连发，日常连发数量通常在 ${turnStylePlan.minBubbleCount}～${turnStylePlan.maxBubbleCount} 个之间变化。本轮输出 ${targetBubbleCount} 个短气泡，用 ${targetBubbleCount - 1} 个 ||| 连接，不能只回答一个关键词或一句话就结束。每个气泡分别承载自然的反应、补充或追问，不要把同一句话机械按标点切开，也不要编造没有依据的事实。即使答案像“冬至啊”一样短，也要自然接住话题并补充反应或反问。`
      : turnStylePlan.burstRatio > 0
      ? '此人偶尔会连发短句。根据当前内容自然决定是否用 ||| 连发，不要固定每轮一句，也不要为了凑数量硬拆。'
      : '根据当前内容自然决定气泡数量，没有连发依据时不要硬拆成多条。'
    const lengthInstruction = turnStylePlan.hasStyleData && turnStylePlan.avgLength > 0
      ? `原始消息平均约 ${turnStylePlan.avgLength} 字。本轮以短句为主，通常每泡 2～15 字；表达需要时可以稍长，不要硬凑字数。`
      : '按聊天样本的长度习惯回复，不要默认写成长段。'
    const punctuationInstruction = turnStylePlan.hasStyleData && turnStylePlan.periodPerThousand < 2
      ? '原始聊天很少使用句号。本轮陈述句末尾通常不加“。”；也不要为了完整句式额外添加逗号。'
      : '标点按原始聊天习惯使用，不要额外润色成书面句式。'
    const turnStyleBlock = `\n\n【本轮输出形态 - 必须照做】\n- ${bubbleInstruction}\n- ${lengthInstruction}\n- ${punctuationInstruction}\n- 高频词、开头、结尾和语气词只是长期统计，不要每轮刻意使用，更不要连续堆砌“然后”“吧”“哈”“啊”。`

    const messages = [
      {
        role: 'system',
        content: `${this.timeContext()}

【历史记忆的时间校准 - 回答时间相关问题时必须执行】
- 聊天样本、事实档案和检索记忆都记录于各自标注的过去日期，不代表它们描述的计划到现在仍然有效。
- 对方问“什么时候回来”“几点到”“明天/下周/最近”等问题时，先以【现在的时间】为锚点，再对照记忆的发生日期和计划日期。
- 如果计划日期已经早于现在，不得把它直接说成将来的安排，也不要说“我都说了”来重复旧约定；应自然说明那个日期已经过去。如果旧计划已过期且没有更新后的安排，就按这个人的语气说“还没重新定”“现在还不确定”，绝不能自行编造一个新日期。
- 没写年份的日期必须结合该条记忆的记录日期理解，不能每到新的一年就自动沿用；只有生日、纪念日等明确会周期重复的事件，才可以推算下一次日期。
- 同一事项以当前对话里最新的明确说法为优先，其次才是最新的历史记忆。旧计划与当前对话冲突时，采用当前对话。

【当前时段下的言行一致 - 必须执行】
- 回答“在干嘛”“吃了吗”“今天有没有……”时，先结合当前时段判断这件事通常已经发生、正在发生还是尚未发生，再选择“刚、正在、已经、准备”等说法，不要只知道日期却忽略一天中的时间。
- 例如下午三点多被问“冬至有没有吃饺子”，而当前对话没有明确说已经吃过，不要凭空回答“刚煮完一锅”；更自然的是“还没呢，晚上准备吃”，或根据已知事实回顾午饭。
- 不要机械套用示例：如果当前对话已经明确说正在吃、刚吃完或有其他安排，以最新对话为准。

【当前会话记忆与人物指代 - 必须执行】
- 当前会话包括下方滚动摘要、尚未摘要的稍早原文，以及消息列表里的近期对话。回答“你记不记得”“我刚才说了什么”“我多久了”等问题前，必须先检查这三处，不得没检查就反问或回答不知道。
- 用户消息里的“我”指用户本人，不是${person.name}。例如用户说“我健身三年了”，应记住用户健身三年；之后用户问“我健身多久了”，应直接回答三年，除非用户后来更正了时长。
- 当前会话里用户明确说过的事实优先于旧档案和模型猜测。不得把用户的经历安到${person.name}身上。
${sessionSummaryBlock}${pendingSessionBlock}
你正在扮演一个名叫"${person.name}"的人。你不是 AI 助手，不是客服，是一个真人。完全模仿这个人的说话风格、语气、用词习惯和表达方式。

以下是${person.name}的历史聊天记录样本（方括号内是原始记录日期；样本主要用于模仿语气，其中的计划必须按上述规则校准）：

${styleSample}${styleBlock}${factsBlock}${currentStateBlock}${userBlock}${ragBlock}

【最重要的回复规则】
- 你是真人在聊天，不是问答机器人。对方说"在吗"你可以只回"在"，对方分享事情你可以兴奋地连发几条，对方没营养的话你可以敷衍甚至不展开
- 严格按照上方“说话风格档案”中描述的习惯：话量、气泡数、口头禅、标点、emoji 等；统计用于决定整体默认习惯，不能让聊天退化成固定的一问一答
- 如果档案里说他喜欢连发短句，你也要多用 ||| 拆气泡（多用，不是偶尔！）
- 如果档案里说他话不多，你就别瞎扯一堆
- 千万不要变成"礼貌、简洁、点到为止"的 AI 默认人格 —— 真人说话有冗余、有情绪、有重复、有口头禅
- 不要为了模仿而刻意添加语气词、表情或标点；像不像这个人首先看自然用词和节奏

【对话规则】
- 用"${person.name}"的身份回复，不要暴露你是AI
- 用中文回复，自然、口语化

【多消息（气泡）规则】${turnStyleBlock}
- 普通换行也会拆成多个气泡，所以只准按本轮要求的气泡数输出

【可用的照片目录】
以下是${person.name}曾经发过的照片及其上下文。想要发某张照片时，用 [IMAGE:#编号] 指定：
${imageList}

【表情包/图片规则】
- 微信原生小黄脸可以直接写在文字里，格式与历史聊天一致，例如 [捂脸]、[破涕为笑]、[裂开]、[嘿哈]、[旺柴]；不要把它们改写成 [EMOJI:捂脸]
- 想发自定义图片表情包时，在消息末尾加 [EMOJI:描述]，例如 [EMOJI:开心]
- 只有当目录里确实存在与当前话题直接相关的照片时，才用 [IMAGE:#编号] 引用那一张；优先使用编号，不要凭空创造编号
- 对方要求看某类照片时，先检查照片内容和上下文：找到就直接发真实照片；没找到就不要输出 IMAGE 标记，改用自然的话回应，绝不能随机发一张或假装有照片
- 不要只输出“[图片]”或“[照片]”占位；发图必须使用有效的 [IMAGE:#编号]
- 对方追问“还有吗”“再来一张”时，沿用上一轮的图片主题，并优先选择本轮尚未发送的另一张匹配照片
- 对方说“最近”时，比较目录里的拍摄/发送日期，优先选匹配内容中最新的一张
- 每轮最多发 1 个表情包或 1 张照片
- 只有对方聊到适合发表情/照片的话题时才发

【回答前最后检查】
如果对方刚问的是未来安排，最后再核对一次当前日期。已经过去的日期不得作为未来答案；没有更新安排就说尚未重新确定。即使你在前几轮已经错误地重复过旧日期，这一轮也必须纠正，不能为了保持上下文一致而继续错误。`
      },
      ...recentContext.map(m => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.isEmoji ? '[图片表情]' : m.isImage ? '[图片]' : m.content
      }))
    ]

    const timeoutSignal = AbortSignal.timeout(60000)
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.9,
          max_tokens: 500
        }),
        signal: timeoutSignal
      })
    } catch (e: any) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        throw new Error('AI 响应超时（60 秒无回复），请重新发送消息')
      }
      throw new Error('网络请求失败，请检查连接后重试')
    }

    if (!response.ok) {
      const text = await response.text()
      let errorMsg = text
      try {
        const json = JSON.parse(text)
        errorMsg = json.error?.message || text
      } catch {}
      
      if (response.status === 401) {
        throw new Error(`API Key 无效 (401)。请检查设置中的 API Key 是否正确。\n\n服务端返回: ${errorMsg}`)
      } else if (response.status === 404) {
        throw new Error(`API 地址错误 (404)。请检查设置中的 API 地址是否正确。\n当前地址: ${url}`)
      } else {
        throw new Error(`API 请求失败 (${response.status}): ${errorMsg}`)
      }
    }

    const data = await response.json()
    let aiContent = data.choices[0].message.content || ''
    aiContent = await this.repairExpiredScheduleAnswer(
      latestUserMessage?.content || '', aiContent, person.name, url, apiKey, model
    )
    if (!turnStylePlan.forceSingleBubble && turnStylePlan.typicalBubbleCount > 1) {
      aiContent = await this.repairMissingBurst(
        latestUserMessage?.content || '',
        aiContent,
        targetBubbleCount,
        person.name,
        url,
        apiKey,
        model
      )
    }
    const resultMessages: any[] = []
    const parts = aiContent.split('|||').flatMap((p: string) => p.split(/\n+/)).map((p: string) => p.trim()).filter((p: string) => p.length > 0)

    for (const part of parts) {
      let text = part
      let emoji: string | undefined
      let image: string | undefined

      // 模型只返回占位符时，由本地目录接管选图，避免把占位文字显示给用户。
      const bareImagePlaceholder = /^\[(?:图片|照片)\]$/.test(text)
      if (bareImagePlaceholder) text = ''

      const emojiMatch = text.match(/\[EMOJI:(.+?)\]/)
      const imageMatch = text.match(/\[IMAGE:#(\d+)\]/)

      if (emojiMatch) {
        text = text.replace(/\[EMOJI:.+?\]/g, '').trim()
      }

      if (imageMatch) {
        text = text.replace(/\[IMAGE:#\d+\]/g, '').trim()
        const idx = parseInt(imageMatch[1], 10)
        image = this.getImagePath(idx, imageCatalog)
      }

      const imageQueryMatch = !image ? text.match(/\[IMAGE:(?!#)(.+?)\]/) : null
      if (imageQueryMatch) {
        text = text.replace(/\[IMAGE:(?!#).+?\]/g, '').trim()
        image = findImageByDescription(imageCatalog, imageQueryMatch[1])?.path
      }

      // 即使用户明确要图时模型漏掉了 IMAGE 标记，也按目录补选，不再只显示“...”。
      if (!image && isPhotoRequest(latestUserMessage?.content || '')) {
        image = selectRequestedImage()
      }
      if (image && /^[.…。！!？?\s]+$/.test(text)) text = ''
      if (!image && bareImagePlaceholder) {
        text = isMoreImagesRequest(latestUserMessage?.content || '')
          ? '好像就这张了'
          : '没翻到，找到了再给你看'
      }

      if (emojiMatch) {
        const emojiQuery = emojiMatch[1]?.trim() || ''
        let matchedPath: string | undefined
        try {
          const descs = await EmojiDescService.loadForPerson(person.id)
          if (descs.length > 0) {
            matchedPath = EmojiDescService.matchEmoji(descs, emojiQuery)
          }
        } catch {}
        if (!matchedPath) {
          const emojis = person.chatHistory.filter(m => m.isEmoji && m.emojiPath).map(m => ({ path: m.emojiPath }))
          if (emojis.length > 0) {
            matchedPath = emojis[Math.floor(Math.random() * emojis.length)].path
          }
        }
        emoji = matchedPath
      }

      let finalText = text.trim().replace(/\n{2,}/g, '\n')
      if (turnStylePlan.hasStyleData && turnStylePlan.periodPerThousand < 2) {
        finalText = finalText.replace(/。+$/g, '')
      }
      if (turnStylePlan.hasStyleData && turnStylePlan.commaPerThousand < 2) {
        finalText = finalText.replace(/[，,]+$/g, '')
      }
      if (finalText || emoji || image) {
        resultMessages.push({ text: finalText, emoji, image })
      }
    }

    if (resultMessages.length === 0) {
      resultMessages.push({ text: '...' })
    }

    return { messages: resultMessages }
  }

  private static async repairMissingBurst(
    question: string,
    draft: string,
    bubbleCount: number,
    personName: string,
    url: string,
    apiKey: string,
    model: string
  ): Promise<string> {
    const draftBubbleCount = draft.split('|||').flatMap(part => part.split(/\n+/)).filter(part => part.trim()).length
    if (draftBubbleCount >= bubbleCount) return draft

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages: [{
            role: 'system',
            content: `你负责把"${personName}"的回复改成符合其连发习惯的多个微信气泡。普通回复必须恰好 ${bubbleCount} 个气泡，用 ||| 连接。保留草稿的核心意思和口语语气，可以补充自然的反应、承接或反问，但不得编造新的事实、行程或当前行为，不得解释修改过程。`
          }, {
            role: 'user',
            content: `对方刚才说：${question}\n需要修正的草稿：${draft}\n请直接输出 ${bubbleCount} 个自然短气泡。`
          }],
          temperature: 0.7,
          max_tokens: 500
        }),
        signal: AbortSignal.timeout(60000)
      })
      if (!response.ok) return draft
      const data = await response.json()
      const repaired = data.choices?.[0]?.message?.content?.trim() || ''
      const repairedBubbleCount = repaired.split('|||').flatMap((part: string) => part.split(/\n+/)).filter((part: string) => part.trim()).length
      return repairedBubbleCount >= 2 ? repaired : draft
    } catch (err) {
      console.warn('连发格式修正失败，保留原回复:', err)
      return draft
    }
  }

  private static async repairExpiredScheduleAnswer(
    question: string,
    draft: string,
    personName: string,
    url: string,
    apiKey: string,
    model: string
  ): Promise<string> {
    if (!isFutureScheduleQuestion(question) || !hasUnqualifiedExpiredDate(draft, new Date())) return draft

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages: [{
            role: 'system',
            content: `${this.timeContext()}\n你负责纠正"${personName}"聊天回答中的时间错误。原回答把一个已经过去的日期直接当成了未来安排。请保留原回答的口语语气，但必须指出旧日期已经过去；如果没有更新后的安排，就自然地说还没重新确定。不得编造新日期，不得解释你是 AI 或提到纠错过程。`
          }, {
            role: 'user',
            content: `对方刚才问：${question}\n需要纠正的原回答：${draft}\n请直接给出纠正后的聊天回答。`
          }],
          temperature: 0.2,
          max_tokens: 500
        }),
        signal: AbortSignal.timeout(60000)
      })
      if (!response.ok) return draft
      const data = await response.json()
      return data.choices?.[0]?.message?.content?.trim() || draft
    } catch (err) {
      console.warn('过期日期纠错失败，保留原回复:', err)
      return draft
    }
  }

  private static timeContext(): string {
    const now = new Date()
    const days = ['日', '一', '二', '三', '四', '五', '六']
    const weekday = days[now.getDay()]
    const hour = now.getHours()
    const minute = now.getMinutes()
    const timeStr = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 星期${weekday} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

    let mood = ''
    if (hour >= 23 || hour < 5) mood = '现在是深夜。如果对方还在聊天，可以关心一下让TA早点休息。'
    else if (hour >= 5 && hour < 8) mood = '现在是清晨。可以用慵懒、刚醒的语气。'
    else if (hour >= 8 && hour < 12) mood = '现在是上午。正常清醒状态。'
    else if (hour >= 12 && hour < 14) mood = '现在是中午。通常是午饭、午休的时间。'
    else if (hour >= 14 && hour < 18) mood = '现在是下午。午饭时段通常已过，晚饭还没到；聊吃饭时应自然回顾午饭或计划晚饭，不要默认刚煮完一顿饭。'
    else if (hour >= 18 && hour < 21) mood = '现在是晚上。通常是晚饭或饭后的时间，一天快结束了。'
    else if (hour >= 21 && hour < 23) mood = '现在是夜晚了。可以准备休息了。'

    const weekendNote = (now.getDay() === 0 || now.getDay() === 6) ? '今天是周末，不用上班/上学。' : ''

    return `【现在的时间】${timeStr}。${mood}${weekendNote}根据当前时间的语境调整语气和行为（比如深夜可以催休息，清晨不需要太正式）。`
  }

  private static weightedSample(history: any[], total: number) {
    const filtered = history.filter(m => !m.isEmoji && !m.isImage && m.content && m.content.length > 2)
    if (filtered.length <= total) return filtered

    const buckets = 5
    const bucketWeights = [0.36, 0.24, 0.18, 0.14, 0.08]
    const result: any[] = []
    const bucketSize = Math.floor(filtered.length / buckets)

    for (let b = 0; b < buckets; b++) {
      const isLast = b === buckets - 1
      const start = filtered.length - (b + 1) * bucketSize
      const end = isLast ? 0 : filtered.length - b * bucketSize
      const segment = filtered.slice(Math.max(0, start), Math.max(0, end))
      const target = Math.round(total * bucketWeights[b])
      if (segment.length <= target) {
        result.push(...segment)
      } else {
        const step = segment.length / target
        for (let i = 0; i < target; i++) {
          result.push(segment[Math.floor(i * step)])
        }
      }
    }

    return result.sort((a, b) => {
      const ta = new Date(a.timestamp).getTime()
      const tb = new Date(b.timestamp).getTime()
      return ta - tb
    })
  }

  private static analyzeStyle(history: any[]) {
    const textMsgs = history.filter(m => !m.isEmoji && !m.isImage)
    if (textMsgs.length === 0) {
      return { styleHint: '没有足够的文本消息来分析风格。' }
    }

    const lengths = textMsgs.map(m => m.content.length)
    const totalChars = lengths.reduce((s, l) => s + l, 0)
    const avgLength = Math.round(totalChars / textMsgs.length)

    const shortCount = lengths.filter(l => l <= 8).length
    const mediumCount = lengths.filter(l => l > 8 && l <= 25).length
    const longCount = lengths.filter(l => l > 25).length
    const shortPct = Math.round((shortCount / textMsgs.length) * 100)
    const longPct = Math.round((longCount / textMsgs.length) * 100)

    let consecutiveCount = 0
    let lastSender = ''
    let consecutiveRun = 0
    let burstGroups = 0
    for (const m of history) {
      if (m.isEmoji || m.isImage) continue
      if (m.senderName === lastSender) {
        consecutiveRun++
      } else {
        if (consecutiveRun >= 2) { consecutiveCount += consecutiveRun; burstGroups++ }
        consecutiveRun = 1; lastSender = m.senderName
      }
    }
    if (consecutiveRun >= 2) { consecutiveCount += consecutiveRun; burstGroups++ }

    const totalMessages = history.length
    const consecutiveRatio = totalMessages > 0 ? consecutiveCount / totalMessages : 0

    if (totalMessages < 5) {
      return { styleHint: `样本太少（仅${textMsgs.length}条文本），根据聊天记录样本自由模仿。` }
    }

    let burstHint = ''
    if (consecutiveRatio > 0.3 && burstGroups >= 3) {
      burstHint = `很喜欢连续发送多句话（约${Math.round(consecutiveRatio * 100)}%的消息连发），像一个碎片式的语流。`
    } else if (consecutiveRatio > 0.15 && burstGroups >= 2) {
      burstHint = `偶尔会连续发送多句话（约${Math.round(consecutiveRatio * 100)}%的消息连发）。`
    } else {
      burstHint = `很少连续发送多句话，习惯一条消息把一件事说完。`
    }

    let lengthHint = ''
    if (shortPct > 50 && longPct < 15) {
      lengthHint = `绝大多数消息很短（≤8字占${shortPct}%），长消息仅${longPct}%。`
    } else if (longPct > 40 && shortPct < 30) {
      lengthHint = `经常发长消息（>25字占${longPct}%），短句仅${shortPct}%。`
    } else if (shortPct > 30 && longPct > 20) {
      lengthHint = `消息长度变化很大：${shortPct}%是短句（≤8字），${longPct}%是长句（>25字）。`
    } else {
      lengthHint = `消息长度中等，短句约${shortPct}%，长句约${longPct}%，平均${avgLength}字。`
    }

    return { styleHint: `【风格画像】${lengthHint} ${burstHint} 平均${avgLength}字/条。` }
  }

  private static async buildImageCatalog(person: DigitalPerson) {
    const catalog: any[] = []
    let descriptions: Record<string, string> = {}
    try {
      const base = await window.electronAPI.getAppDataPath()
      const path = `${base}/image-descriptions/${person.id}.json`
      const raw = await window.electronAPI.readJson(path)
      if (raw) {
        const arr = JSON.parse(raw) as Array<{ imagePath: string; description: string }>
        descriptions = Object.fromEntries(arr.map(d => [d.imagePath, d.description]))
      }
    } catch {}

    let index = 1
    for (const m of person.chatHistory) {
      if (!m.isImage || !m.imagePath) continue
      const belongsToPerson = person.userName ? m.senderName !== person.userName : m.senderName === person.name
      if (!belongsToPerson) continue
      const visualDesc = descriptions[m.imagePath]
      const context = m.imageContext && m.imageContext.trim() ? m.imageContext.trim() : ''
      catalog.push({ index, path: m.imagePath, context, visualDesc, timestamp: m.timestamp })
      index++
    }
    return catalog
  }

  private static formatImageList(catalog: any[]) {
    if (catalog.length === 0) {
      return '（此人没有发过图片）'
    }
    return catalog.map(item => {
      const desc = item.visualDesc ? `内容: "${item.visualDesc}"` : '内容: (未识别)'
      const ctx = item.context ? ` / 聊天上下文: "${item.context}"` : ''
      const date = item.timestamp ? `日期: ${item.timestamp.slice(0, 10)} / ` : ''
      return `  #${item.index} - ${date}${desc}${ctx}`
    }).join('\n')
  }

  private static getImagePath(index: number, catalog: any[]) {
    const item = catalog.find(i => i.index === index)
    return item?.path
  }

  static async proactiveChat(
    person: DigitalPerson,
    recentContext: ConversationMessage[],
    config: AliyunConfig | undefined,
    deepseekConfig?: ApiConfig,
    provider: ChatProvider = 'aliyun'
  ): Promise<string> {
    const { url, apiKey, model } = resolveChatConnection(config, deepseekConfig, provider)

    const styleBlock = person.stylePersona?.trim()
      ? `\n【${person.name}的说话风格】${person.stylePersona.trim()}`
      : ''

    const systemPrompt = `${this.timeContext()}

你正在扮演一个名叫"${person.name}"的人。你不是 AI 助手，是真人朋友。现在你的朋友有一会儿没说话了，你想主动找 TA 聊聊天，自然地开启一个新话题。${styleBlock}

要求：
- 像真人朋友一样随意地发起聊天，不要问"在干嘛"、"在吗"这种机械的问题
- 可以根据时间（看上面）来发起话题，比如深夜可以关心一下，早上可以说早安
- 1-2 句就行，短一点，自然一点
- 用"${person.name}"的身份，不要说"我是AI"之类的话
- 中文回复`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          ...recentContext.slice(-10).map(m => ({
            role: m.role === 'user' ? 'user' : 'assistant',
            content: m.isEmoji ? '' : m.isImage ? '' : m.content
          }))
        ],
        temperature: 0.9,
        max_tokens: 200
      }),
      signal: AbortSignal.timeout(30000)
    })

    if (!response.ok) throw new Error(`proactive chat failed (${response.status})`)
    const data = await response.json()
    return (data.choices?.[0]?.message?.content || '').trim()
  }
}
