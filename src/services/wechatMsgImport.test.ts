import path from 'path'
import { describe, expect, it } from 'vitest'
import { combineWechatMsgImports, parseWechatMsgJson } from '../../electron/wechatMsgImport'

function fixture() {
  return {
    session: 'session-a',
    display: '测试会话',
    messages: [
      {
        server_id: 102,
        local_id: 2,
        shard: 0,
        session: 'session-a',
        sender: '对方',
        sender_wxid: 'other-id',
        is_sender: false,
        create_time: 1700000001,
        type_name: '文本',
        text: '你好'
      },
      {
        server_id: 101,
        local_id: 1,
        shard: 0,
        session: 'session-a',
        sender: '我',
        sender_wxid: 'self-id',
        is_sender: true,
        create_time: 1700000000,
        type_name: '图片',
        text: '[图片]'
      }
    ]
  }
}

describe('WeChatMsg JSON 导入', () => {
  it('统一转换消息并保留自己的发送方向', () => {
    const parsed = parseWechatMsgJson(fixture())

    expect(parsed.messages).toHaveLength(2)
    expect(parsed.participants).toEqual(['对方', '我'])
    expect(parsed.selfNames).toEqual(['我'])
    expect(parsed.messages[1]).toMatchObject({
      id: 'wx4:session-a:0:s101',
      senderName: '我',
      content: '[图片]',
      timestamp: '2023-11-14T22:13:20.000Z',
      isImage: true,
      isSender: true,
      senderWxid: 'self-id',
      messageType: '图片',
      sessionId: 'session-a'
    })
  })

  it('同一消息重复导出时生成相同 ID', () => {
    const first = parseWechatMsgJson(fixture())
    const second = parseWechatMsgJson(JSON.stringify(fixture()))
    expect(first.messages.map(message => message.id)).toEqual(second.messages.map(message => message.id))
  })

  it('合并多个会话时去重并按时间排序', () => {
    const parsed = parseWechatMsgJson(fixture())
    const combined = combineWechatMsgImports([parsed, parseWechatMsgJson(fixture())])

    expect(combined.messages).toHaveLength(2)
    expect(combined.messages.map(message => message.content)).toEqual(['[图片]', '你好'])
    expect(combined.selfNames).toEqual(['我'])
  })

  it('跳过无效消息并拒绝错误文件结构', () => {
    const data = fixture()
    data.messages.push({ sender: '', text: '无发送者' } as any)
    expect(parseWechatMsgJson(data).messages).toHaveLength(2)
    expect(() => parseWechatMsgJson('{"messages":null}')).toThrow('缺少 messages 数组')
  })

  it('在解析阶段过滤系统通知，不把系统列为参与者', () => {
    const data = fixture()
    data.messages.push({
      server_id: 103,
      sender: '系统',
      sender_wxid: '',
      is_sender: false,
      create_time: 1700000002,
      type: 10000,
      type_name: '系统消息',
      kind: 'system',
      text: '你撤回了一条消息'
    } as any)

    const parsed = parseWechatMsgJson(data)
    expect(parsed.messages).toHaveLength(2)
    expect(parsed.participants).toEqual(['对方', '我'])
    expect(parsed.messages.some(message => message.senderName === '系统')).toBe(false)
  })

  it('保留真实姓名叫系统的普通联系人', () => {
    const data = fixture()
    data.messages.push({
      server_id: 103,
      sender: '系统',
      sender_wxid: 'real-contact-id',
      is_sender: false,
      create_time: 1700000002,
      type: 1,
      type_name: '文本',
      kind: 'text',
      text: '这是联系人的名字'
    } as any)

    expect(parseWechatMsgJson(data).participants).toContain('系统')
  })

  it('导入图片和语音路径，并补充图片附近的真实聊天上下文', () => {
    const root = path.resolve('synthetic-export')
    const imagePath = path.join(root, 'media', 'image', 'fitness.jpg')
    const voicePath = path.join(root, 'media', 'voice', 'voice.mp3')
    const voiceOriginalPath = path.join(root, 'media', 'voice', 'voice.silk')
    const parsed = parseWechatMsgJson({
      session: 'session-a',
      messages: [
        { local_id: 1, sender: '对方', create_time: 1700000000, type: 1, type_name: '文本', text: '最近健身效果不错' },
        {
          local_id: 2, sender: '对方', create_time: 1700000001, type: 3, type_name: '图片', kind: 'image', text: '[图片]',
          extra: { images: [path.join(root, 'media', 'image', 'locked.dat'), imagePath] }
        },
        { local_id: 3, sender: '我', create_time: 1700000002, type: 1, type_name: '文本', text: '腹肌很明显' },
        {
          local_id: 4, sender: '对方', create_time: 1700000003, type: 34, type_name: '语音', kind: 'voice', text: '[语音4"]',
          extra: { voice_mp3: voicePath, voice_file: voiceOriginalPath, voice_length: '4000' }
        }
      ]
    }, { baseDir: root, mediaRoot: root })

    expect(parsed.messages[1]).toMatchObject({
      isImage: true,
      imagePath,
      imageContext: '前文：最近健身效果不错；后文：腹肌很明显'
    })
    expect(parsed.messages[3]).toMatchObject({
      isVoice: true,
      voicePath,
      voiceOriginalPath,
      voiceDuration: 4
    })
  })

  it('拒绝导入任务目录之外的媒体路径', () => {
    const root = path.resolve('synthetic-export')
    const parsed = parseWechatMsgJson({
      messages: [{
        local_id: 1,
        sender: '对方',
        create_time: 1700000000,
        type: 3,
        type_name: '图片',
        text: '[图片]',
        extra: { images: [path.resolve(root, '..', 'outside.jpg')] }
      }]
    }, { baseDir: root, mediaRoot: root })

    expect(parsed.messages[0].isImage).toBe(true)
    expect(parsed.messages[0].imagePath).toBeUndefined()
  })
})
