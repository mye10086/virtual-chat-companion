// 简单 Markdown → HTML（用于档案渲染）
export function renderMarkdown(text: string): string {
  if (!text) return ''
  let html = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  // 标题
  html = html.replace(/^#### (.+)$/gm, '<h4 style="margin:12px 0 4px;font-size:14px;font-weight:600">$1</h4>')
  html = html.replace(/^### (.+)$/gm, '<h3 style="margin:14px 0 4px;font-size:15px;font-weight:700">$1</h3>')
  html = html.replace(/^## (.+)$/gm, '<h2 style="margin:16px 0 6px;font-size:17px;font-weight:700;color:#333">$1</h2>')

  // 删除线（先处理，避免影响后面的格式）
  html = html.replace(/~~(.+?)~~/g, '<span style="text-decoration:line-through;color:#999">$1</span>')

  // 列表项
  html = html.replace(/^- (.+)$/gm, '<li style="margin:2px 0 2px 16px;line-height:1.7">$1</li>')

  // 空行 → 段落间距
  html = html.replace(/\n\n/g, '<br>')

  // 单换行（非标题/列表后）
  html = html.replace(/\n(?!<)/g, '<br>')

  // 包裹列表
  html = html.replace(/((?:<li[^>]*>.*<\/li>\n?)+)/g, '<ul style="margin:4px 0;padding:0">$1</ul>')

  return html
}
