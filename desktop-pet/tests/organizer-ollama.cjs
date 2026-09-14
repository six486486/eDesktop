// Real model, isolated metadata and execution stub: never touches the desktop.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
const { OrganizerService } = require('../organizer-service.cjs')
const { PetHarness } = require('../harness.cjs')
const { readDocumentContext, documentPurpose } = require('../../electron/organizer-document.cjs')
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-organizer-model-'))
const examples = [
  ['dev', '开发', ['IntelliJ IDEA.lnk', 'PyCharm.lnk']],
  ['browser', '浏览器', ['Microsoft Edge.lnk', 'Firefox.lnk']],
  ['social', '聊天社交', ['QQ.lnk', '钉钉.lnk']],
  ['research', '研究用文件', ['实验记录.md', '研究笔记.txt']],
  ['work', '工作', ['工作']], ['video', '视频', ['VLC.lnk', '哔哩哔哩.lnk']],
]
const files = [
  ['f1', 'Visual Studio Code.lnk', 'Code.exe'], ['f2', 'Google Chrome.lnk', 'chrome.exe'],
  ['f3', '微信.lnk', 'WeChat.exe'], ['f4', '研究笔记.md', ''], ['f5', '旅游照片.jpg', ''],
  ['f6', '某研究院-27届-同学甲 - new.pdf', ''], ['f7', 'PotPlayer.lnk', 'PotPlayerMini64.exe'],
  ['f8', '某研究院-课题研究.pdf', ''], ['f9', '未命名2.pdf', ''],
].map(([id, name, shortcutTarget]) => ({ id, name, extension: path.extname(name).slice(1), shortcutTarget,
  isDirectory: false, size: 100, modifiedAt: '2026-09-13T12:00:00.000Z', location: '桌面' }))
files.find(file => file.id === 'f6').contentSnippet = '个人简历 教育经历 2024-2027 示例大学 硕士研究生 实习经历 软件开发实习生 项目经历 机器学习系统开发 专业技能 Python Java 求职意向 软件工程师'
files.find(file => file.id === 'f6').documentPurpose = documentPurpose(files.find(file => file.id === 'f6').contentSnippet)
files.find(file => file.id === 'f8').contentSnippet = '摘要 本文提出一种自动控制方法。关键词 深度学习 实验方法 数据集 结果分析 参考文献'
files.find(file => file.id === 'f9').contentNote = '未提取到可读正文，请核对文件用途'
let execution
const service = new OrganizerService({ directory, host: {
  scan: async () => ({ files, skipped: [], warnings: [], organizers: examples.map(([id, title, names]) => ({ id, title, examples: names, count: names.length })) }),
  execute: async plan => {
    const groups = new Map(plan.groups.map(group => [group.id, group]))
    execution = plan.assignments.map(item => ({ fileId: item.fileId, name: files.find(file => file.id === item.fileId).name,
      title: groups.get(item.groupId).title, existingOrganizerId: groups.get(item.groupId).existingOrganizerId }))
    return plan.assignments.map(item => ({ fileId: item.fileId, status: 'moved', message: 'fixture receipt' }))
  },
} })
let modelOutput
const harness = new PetHarness({ directory, organizerTools: service, fetchImpl: async (url, options) => {
  const response = await fetch(url, options)
  if (url.endsWith('/api/chat')) modelOutput = await response.clone().json()
  return response
} })
async function main() {
  const models = await harness.listModels(), model = process.env.EDESKTOP_ORGANIZER_MODEL || models.find(name => name.startsWith('qwen3:4b')) || models[0]
  if (!model) throw new Error('No local model available')
  if (process.env.EDESKTOP_ORGANIZER_DOCUMENT) {
    const context = await readDocumentContext(process.env.EDESKTOP_ORGANIZER_DOCUMENT)
    assert.ok(context.contentSnippet, 'the supplied document must have readable text')
    Object.assign(files.find(file => file.id === 'f6'), context)
  }
  harness.setPreferences({ model }); harness.start('帮我整理一下桌面')
  await harness.running
  assert.equal(harness.error, ''); assert.equal(service.status, 'preview'); assert.equal(execution, undefined)
  assert.ok(service.plan.skipped.some(item => item.fileId === 'f9'), 'unknown document stays for user review')
  await service.confirm(service.plan.id, service.plan.assignments.map(item => item.fileId))
  for (const [fileId, target] of [['f1', 'dev'], ['f2', 'browser'], ['f3', 'social'], ['f4', 'research'], ['f6', 'work'], ['f7', 'video'], ['f8', 'research']]) {
    assert.equal(execution.find(item => item.fileId === fileId)?.existingOrganizerId, target, `${fileId} must reuse ${target}`)
  }
  assert.equal(execution.find(item => item.fileId === 'f5')?.existingOrganizerId, '')
  assert.equal(service.plan.groups.filter(group => !group.existingOrganizerId).length, 1)
  console.log(JSON.stringify({ passed: true, model, realDocument: Boolean(process.env.EDESKTOP_ORGANIZER_DOCUMENT), execution, reply: harness.messages.at(-1).content }, null, 2))
}
main().catch(error => { console.error(error, execution, modelOutput?.message?.content); process.exitCode = 1 }).finally(() => { harness.stop(); fs.rmSync(directory, { recursive: true, force: true }) })
