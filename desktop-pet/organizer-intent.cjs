// Common direct commands do not need a separate model turn to select a skill.
// Keep materials, future instructions and prohibitions out of the execution path.
function organizerRequest(text) {
  const input = String(text || '').trim().replace(/^小栖[，,：:]?\s*/, '')
  if (!/桌面/.test(input) || !/整理|收拾|收纳|归类|分类/.test(input)) return null
  if (/^[“「"`]|^(?:请|帮我)?\s*(?:翻译|解释|分析|改写|润色|复述|举例|介绍)|(?:怎么|如何|假设|如果|比如|例如)|(?:实现|开发).{0,8}(?:功能|代码)|(?:明天|后天|稍后|待会|一会儿后|下周)|(?:\d+|[一二三四五六七八九十半]+)\s*(?:秒|分钟|小时|天)后/.test(input)) return null
  const previewOnly = /(?:先|只|仅).{0,6}(?:预览|看看|方案)|(?:生成|查看).{0,6}(?:预览|方案)/.test(input)
  if (!previewOnly && /(?:不要|不需要|无需|不用|不必|别|先不).{0,8}(?:整理|收拾|收纳|归类|分类)|不(?:整理|收拾|收纳|归类|分类)/.test(input)) return null
  if (/^(?:你)?(?:会不会|是否支持|会|支持).*(?:吗|么|[？?])$/.test(input)) return null
  if (!/(?:整理|收拾|收纳|归类|分类).{0,16}桌面|桌面.{0,24}(?:整理|收拾|收纳|归类|分类)/.test(input)) return null
  return { skillId: /按.{0,6}(?:项目|用途)/.test(input) ? 'desktop-by-project' : 'desktop-by-type', previewOnly: true }
}
module.exports = { organizerRequest }
