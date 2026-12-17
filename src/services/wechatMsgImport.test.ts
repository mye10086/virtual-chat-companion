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
})
