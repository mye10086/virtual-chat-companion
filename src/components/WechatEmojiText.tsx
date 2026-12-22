import { splitWechatEmojiText } from '../services/wechatEmojis'

export default function WechatEmojiText({ text }: { text: string }) {
  return (
    <>
      {splitWechatEmojiText(text).map((part, index) => part.type === 'emoji' ? (
        <img
          key={`${part.text}-${index}`}
          className="wechat-inline-emoji"
          src={part.emoji.src}
          alt={part.text}
          title={part.emoji.name}
        />
      ) : (
        <span key={index}>{part.text}</span>
      ))}
    </>
  )
}
