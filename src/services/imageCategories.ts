import { ImageDescription } from './imageDesc'

export interface ImageCategoryCount {
  category: string
  count: number
}

const CATEGORY_RULES: Array<{ category: string; pattern: RegExp }> = [
  { category: '猫咪', pattern: /猫|橘猫|英短|美短|布偶|狸花|kitten|cat/i },
  { category: '其他宠物', pattern: /狗|犬|金毛|柯基|泰迪|哈士奇|萨摩耶|宠物|兔|仓鼠|鹦鹉|鸟|鱼|dog|puppy/i },
  { category: '健身运动', pattern: /健身|肌肉|腹肌|哑铃|杠铃|锻炼|身材|跑步|瑜伽|体育馆|运动|篮球|足球|游泳|骑行|gym|fitness/i },
  { category: '美食饮品', pattern: /美食|食物|餐|饭|菜|咖啡|奶茶|蛋糕|水果|饮料|火锅|外卖|烧烤|厨房|碗|盘|food|coffee/i },
  { category: '人物自拍', pattern: /自拍|人像|人物|男子|女子|男人|女人|男孩|女孩|小孩|儿童|宝宝|合影|脸部|portrait|selfie/i },
  { category: '游戏', pattern: /游戏|电竞|手游|steam|原神|王者|英雄联盟|和平精英|我的世界|switch|playstation|xbox|金铲铲|云顶/i },
  { category: '风景旅游', pattern: /风景|旅游|旅行|出游|出去玩|游玩|山|海|湖|天空|晚霞|日落|夕阳|城市|街道|建筑|公园|花|树|雪景|沙滩|景点|酒店|landscape|travel/i },
  { category: '聊天/界面截图', pattern: /截图|屏幕|界面|聊天记录|对话框|二维码|网页|软件|应用|桌面|订单|支付|页面|票据|文档|表格|screenshot|screen/i }
]

export function matchImageCategory(text: string): string | undefined {
  return CATEGORY_RULES.find(rule => rule.pattern.test(text.trim()))?.category
}

/** 每张图片只进入一个主要类别，避免分类总数超过图片总数。 */
export function summarizeImageCategories(
  descriptions: Array<Pick<ImageDescription, 'description'>>
): ImageCategoryCount[] {
  const counts = new Map<string, number>()

  for (const item of descriptions) {
    const category = matchImageCategory(item.description) || '其他'
    counts.set(category, (counts.get(category) || 0) + 1)
  }

  return CATEGORY_RULES.map(rule => rule.category)
    .concat('其他')
    .filter(category => counts.has(category))
    .map(category => ({ category, count: counts.get(category)! }))
    .sort((a, b) => b.count - a.count)
}
