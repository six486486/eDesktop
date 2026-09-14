const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { SkillRegistry } = require('../skill-registry.cjs')
const { OrganizerService, classificationPlan, validatePlan, parsePlan } = require('../organizer-service.cjs')
const { PetHarness } = require('../harness.cjs')
const { organizerRequest } = require('../organizer-intent.cjs')
const { createOrganizerAgentHost } = require('../../electron/organizer-agent-host.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edesktop-organizer-agent-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const desktop = path.join(root, 'desktop'), publicDesktop = path.join(root, 'public'), storage = path.join(root, 'storage')
  for (const dir of [desktop, publicDesktop, storage]) fs.mkdirSync(dir)
  let workspace = { widgets: [{ id: 'docs', kind: 'organizer', title: '文档', data: { files: [] } }] }, tail = Promise.resolve()
  const controls = { failPersist: false, beforeMove: null, afterSave: null, snapshots: 0, saves: 0 }
  const availableDestination = (folder, source, isDirectory) => {
    const parsed = path.parse(source); let result = path.join(folder, parsed.base), index = 2
    while (fs.existsSync(result)) result = path.join(folder, `${isDirectory ? parsed.base : parsed.name} (${index++})${isDirectory ? '' : parsed.ext}`)
    return result
  }
  const host = createOrganizerAgentHost({
    directories: () => [{ path: desktop, label: '个人桌面' }, { path: publicDesktop, label: '公共桌面' }],
    read: () => workspace,
    enqueue: operation => { const next = tail.then(operation); tail = next.catch(() => {}); return next },
    createWidget: () => ({ id: randomUUID(), kind: 'organizer', title: '', data: { files: [] } }),
    storagePath: id => path.join(storage, id), availableDestination,
    movePath: async (from, to) => { await controls.beforeMove?.(from, to); await fs.promises.rename(from, to) },
    describePath: async filePath => ({ id: filePath, name: path.basename(filePath), path: filePath, isDirectory: fs.statSync(filePath).isDirectory() }),
    persist: async next => {
      if (controls.failPersist) throw new Error('fixture disk full')
      fs.writeFileSync(path.join(root, 'workspace.json'), JSON.stringify(next)); controls.saves++
      await controls.afterSave?.(next)
    },
    publish: next => { workspace = next }, positionFor: () => ({ x: 10, y: 20 }),
    beforeExecute: async () => { controls.snapshots++ },
  })
  const service = new OrganizerService({ host, directory: root })
  const write = (name, content = 'fixture') => { const filePath = path.join(desktop, name); fs.writeFileSync(filePath, content); return filePath }
  const classification = ({ input }) => ({
    files: input.files.map(file => ({ fileId: file.id, targetId: 'docs', title: '', reason: '文档类型' })),
  })
  return { root, desktop, publicDesktop, storage, controls, host, service, write, classification, read: () => workspace }
}

test('skills expose only metadata until an allowlisted skill is selected; packaging keeps skill instructions', () => {
  const registry = new SkillRegistry()
  assert.equal(registry.loaded.size, 0)
  assert.equal(registry.list().length, 2)
  assert.equal(JSON.stringify(registry.list()).includes('instructions'), false)
  assert.throws(() => registry.load('../harness.cjs'), /未找到/)
  assert.ok(registry.load('desktop-by-type').instructions.includes('用户点击确认后才执行'))
  assert.equal(registry.loaded.size, 1)
  const { packagerConfig } = require('../../forge.config.cjs')
  for (const name of ['desktop-by-type.md', 'desktop-by-project.md', 'catalog.json']) {
    assert.equal(packagerConfig.ignore.some(pattern => pattern.test(`/desktop-pet/skills/${name}`)), false)
  }
  assert.equal(packagerConfig.ignore.some(pattern => pattern.test('/desktop-pet/tests/organizer.test.cjs')), true)
})

test('preview uses metadata and saved preferences, never moves files, and preferences survive restart', async t => {
  const f = fixture(t)
  f.write('报告.pdf'); f.write('keep.txt'); f.write('desktop.ini'); fs.mkdirSync(path.join(f.desktop, '资料'))
  f.service.savePreferences({ instructions: '报告放入文档', includeFolders: false, excludeNames: ['keep.txt'] })
  let input
  await f.service.prepare('desktop-by-type', '请整理桌面', async request => { input = request.input; return f.classification(request) })
  assert.equal(f.controls.saves, 0); assert.ok(fs.existsSync(path.join(f.desktop, '报告.pdf')))
  assert.equal(input.preferences.instructions, '报告放入文档')
  assert.equal(input.files.length, 1); assert.equal(Object.hasOwn(input.files[0], 'path'), false)
  assert.equal(f.service.snapshot().plan.excluded.length, 2)
  assert.deepEqual(new OrganizerService({ host: f.host, directory: f.root }).preferences, f.service.preferences)
  assert.equal(new OrganizerService({ host: f.host, directory: f.root }).plan, null)
})

test('validation rejects invented sources/targets, duplicate assignments, incomplete coverage, and path-bearing output', async t => {
  const f = fixture(t); f.write('a.txt'); f.write('b.txt')
  const inventory = await f.host.scan(f.service.preferences)
  const classification = f.classification({ input: inventory })
  for (const corrupt of [
    value => { value.files[0].fileId = 'outside' },
    value => { value.files[1].fileId = value.files[0].fileId },
    value => { value.files.pop() },
    value => { value.files[0].targetId = 'unknown' },
    value => { value.files[0].targetId = 'new'; value.files[0].title = '../../outside' },
    value => { value.files[0].destinationPath = 'C:\\outside' },
  ]) { const value = structuredClone(classification); corrupt(value); assert.throws(() => classificationPlan(value, inventory), /未通过校验/) }
  const valid = classificationPlan(classification, inventory)
  for (const corrupt of [
    value => { value.assignments[0].fileId = 'outside' },
    value => { value.assignments[1].fileId = value.assignments[0].fileId },
    value => { value.assignments.pop() },
    value => { value.groups[0].existingOrganizerId = 'unknown' },
    value => { value.groups[0].id = '../../outside' },
    value => { value.assignments[0].destinationPath = 'C:\\outside' },
    value => { value.assignments[0].confidence = NaN },
  ]) { const value = structuredClone(valid); corrupt(value); assert.throws(() => validatePlan(value, inventory), /未通过校验/) }
  valid.assignments[0].confidence = .64
  const result = validatePlan(valid, inventory)
  assert.equal(result.assignments.length, 1); assert.equal(result.skipped.length, 1)
})

test('structured plans reject duplicate JSON fields and incomplete transport data', () => {
  assert.throws(() => parsePlan('{"files":[],"files":[]}'), /重复字段/)
  assert.throws(() => parsePlan('{"files":[{"fileId":"x","fileId":"y"}]}'), /重复字段/)
  assert.throws(() => parsePlan('{"files":['), /不完整/)
  assert.deepEqual(parsePlan('{"files":[]}'), { files: [] })
})

test('scan includes ordinary folders, honors exclusions and bounds model input', async t => {
  const f = fixture(t); fs.mkdirSync(path.join(f.desktop, '项目文件夹'))
  f.write('01.txt')
  let inventory = await f.host.scan(f.service.preferences)
  assert.equal(inventory.files.length, 2)
  inventory = await f.host.scan({ ...f.service.preferences, includeFolders: false })
  assert.equal(inventory.files.length, 1)
  for (let i = 0; i < 125; i++) f.write(`item-${i}.txt`)
  inventory = await f.host.scan({ ...f.service.preferences, includeFolders: false })
  assert.equal(inventory.files.length, 120)
  assert.equal(inventory.skipped.filter(item => item.reason.includes('120')).length, 6)
})

test('confirmation executes only selected ids, preserves collisions and persists original locations for restore', async t => {
  const f = fixture(t); f.write('a.txt', 'new'); f.write('b.txt')
  fs.mkdirSync(path.join(f.storage, 'docs')); fs.writeFileSync(path.join(f.storage, 'docs', 'a.txt'), 'existing')
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  const plan = f.service.plan, id = plan.inventory.files.find(file => file.name === 'a.txt').id
  await assert.rejects(f.service.confirm(plan.id, ['invented']), /请选择/)
  await f.service.confirm(plan.id, [id])
  assert.equal(f.controls.snapshots, 1); assert.equal(f.controls.saves, 1)
  const file = f.read().widgets[0].data.files[0]
  assert.equal(fs.readFileSync(path.join(f.storage, 'docs', 'a.txt'), 'utf8'), 'existing')
  assert.equal(fs.readFileSync(file.path, 'utf8'), 'new')
  assert.equal(file.name, 'a (2).txt'); assert.equal(file.originalPath, path.join(f.desktop, 'a.txt'))
  assert.deepEqual(file.originalDesktopPosition, { x: 10, y: 20 })
  assert.equal(fs.existsSync(path.join(f.desktop, 'a.txt')), false); assert.equal(fs.existsSync(path.join(f.desktop, 'b.txt')), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'workspace.json'), 'utf8')), f.read())
  await assert.rejects(f.service.confirm(plan.id, [id]), /已失效/)
})

test('revalidates the full selection before moving anything when a source or target changes', async t => {
  const f = fixture(t); f.write('a.txt'); f.write('b.txt')
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  fs.writeFileSync(path.join(f.desktop, 'b.txt'), 'changed after preview')
  await assert.rejects(f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId)), /已变化/)
  assert.equal(f.controls.saves, 0); assert.ok(fs.existsSync(path.join(f.desktop, 'a.txt')))
  await f.service.prepare('desktop-by-type', '重试', f.classification)
  f.read().widgets[0].title = '改名了'
  await assert.rejects(f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId)), /收纳盒已变化/)
  assert.equal(f.controls.saves, 0)
})

test('per-file persistence failure rolls back and does not leave false membership', async t => {
  const f = fixture(t); f.write('a.txt')
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  f.controls.failPersist = true
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  assert.equal(f.service.plan.results[0].status, 'failed')
  assert.ok(fs.existsSync(path.join(f.desktop, 'a.txt'))); assert.deepEqual(f.read().widgets[0].data.files, [])
})

test('locked files fail individually while other files still complete', async t => {
  const f = fixture(t); f.write('a.txt'); f.write('b.txt')
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  f.controls.beforeMove = from => { if (from.endsWith('a.txt')) throw Object.assign(new Error('file locked'), { code: 'EPERM' }) }
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  assert.deepEqual(f.service.plan.results.map(item => item.status), ['failed', 'moved'])
  assert.ok(fs.existsSync(path.join(f.desktop, 'a.txt'))); assert.equal(f.read().widgets[0].data.files.length, 1)
})

test('cancelling during a committed batch keeps completed files and stops the remaining work', async t => {
  const f = fixture(t); f.write('a.txt'); f.write('b.txt')
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  f.controls.afterSave = () => f.service.cancel()
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  assert.deepEqual(f.service.plan.results.map(item => item.status), ['moved', 'skipped'])
  assert.ok(fs.existsSync(path.join(f.desktop, 'b.txt')))
})

test('public desktop and new organizer creation use the same controlled execution path', async t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.publicDesktop, '图片.png'), 'image')
  await f.service.prepare('desktop-by-project', '图片单独放', async ({ input }) => ({
    files: [{ fileId: input.files[0].id, targetId: 'new', title: '图片', reason: '图片' }] }))
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  const widget = f.read().widgets.find(widget => widget.title === '图片')
  assert.equal(widget.data.files[0].originalPath, path.join(f.publicDesktop, '图片.png'))
})

test('expired plans, updated preferences, and cancelled generations cannot execute', async t => {
  const f = fixture(t); f.write('a.txt')
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  const old = f.service.plan; f.service.now = () => old.expiresAt + 1
  await assert.rejects(f.service.confirm(old.id, old.assignments.map(item => item.fileId)), /已过期/)
  let finish
  const generation = f.service.prepare('desktop-by-type', '整理桌面', request => new Promise(resolve => { finish = () => resolve(f.classification(request)) }))
  while (!finish) await new Promise(resolve => setImmediate(resolve))
  f.service.cancel(); finish(); assert.equal((await generation).status, 'cancelled')
  assert.equal(f.service.plan, null); assert.equal(f.controls.saves, 0)
})

const envelope = action => ({ assessment: '处理用户请求', decision: action === 'none' ? { action, params: {} } : { action: 'skill.load', params: { skillId: 'desktop-by-type' } }, response: { text: '好的', visual: 'none' } })
const streamed = content => new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(content) } }) + '\n')

test('one chat command loads the skill and previews; only explicit confirmation can move files', async t => {
  const f = fixture(t); f.write('报告.pdf')
  const requests = []
  const harness = new PetHarness({ directory: f.root, organizerTools: f.service, fetchImpl: async (_url, options) => {
    const request = JSON.parse(options.body); requests.push(request)
    if (request.stream) return streamed(envelope(request.messages.at(-1).content.includes('整理') ? 'skill.load' : 'none'))
    const input = JSON.parse(request.messages[1].content)
    return new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(f.classification({ input })) } }))
  } })
  t.after(() => harness.stop()); harness.setPreferences({ model: 'fixture' })
  harness.start('你好'); await harness.running
  assert.equal(requests.length, 1); assert.equal(f.service.registry.loaded.size, 0)
  harness.start('帮我整理桌面'); await harness.running
  assert.equal(harness.error, ''); assert.equal(requests.length, 2)
  assert.equal(f.service.registry.loaded.size, 1); assert.equal(f.service.status, 'preview')
  assert.equal(requests[0].messages[0].content.includes('targetId'), false)
  assert.equal(requests[1].messages[0].content.includes('targetId'), true)
  assert.equal(f.controls.saves, 0); assert.match(harness.messages.at(-1).content, /确认后再移动/)
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  assert.equal(f.controls.saves, 1)
  harness.start('刚才结果如何'); await harness.running
  assert.equal(requests.length, 3)
  assert.ok(requests[2].messages[0].content.includes('最近一次桌面整理真实回执'))
  assert.equal(f.service.status, 'completed')
})

test('common requests route directly, while prohibitions, materials and future tasks never authorize moving files', () => {
  for (const message of ['帮我整理桌面', '收拾一下桌面', '帮我把桌面的文件收纳到收纳盒', '小栖，把桌面整理一下', '能不能帮我整理一下桌面', '把桌面上的代码文件整理到开发盒']) {
    assert.deepEqual(organizerRequest(message), { skillId: 'desktop-by-type', previewOnly: true }, message)
  }
  for (const message of ['先别整理桌面', '不要帮我整理桌面', '不需要整理桌面', '不整理桌面', '翻译“帮我整理桌面”', '如何整理桌面', '你会整理桌面吗？', '明天帮我整理桌面', '十分钟后整理桌面', '如果叫你整理桌面会怎样', '桌面整理功能怎么实现']) {
    assert.equal(organizerRequest(message), null, message)
  }
  assert.equal(organizerRequest('先看看桌面整理方案，不要移动文件').previewOnly, true)
})

test('desktop.ini from both desktop roots is silently excluded and existing box contents inform classification', async t => {
  const f = fixture(t); f.write('desktop.ini'); fs.writeFileSync(path.join(f.publicDesktop, 'Desktop.ini'), 'system')
  f.write('note.txt')
  f.read().widgets[0].data.files = [{ name: '之前的笔记.md', extension: 'md' }]
  const inventory = await f.host.scan(f.service.preferences)
  assert.deepEqual(inventory.files.map(file => file.name), ['note.txt'])
  assert.deepEqual(inventory.skipped, [])
  assert.deepEqual(inventory.organizers[0].examples, ['之前的笔记.md'])
  assert.deepEqual(inventory.organizers[0].extensions, { md: 1 })
  await f.service.prepare('desktop-by-type', '整理桌面', f.classification)
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  assert.equal(fs.existsSync(path.join(f.desktop, 'desktop.ini')), true)
  assert.equal(fs.existsSync(path.join(f.publicDesktop, 'Desktop.ini')), true)
  assert.equal(JSON.stringify(f.service.snapshot()).toLowerCase().includes('desktop.ini'), false)
})

test('equivalent group titles reuse existing organizers and duplicate model groups merge', async t => {
  const f = fixture(t); f.write('a.txt'); f.write('b.txt')
  f.read().widgets[0].title = '开发'
  await f.service.prepare('desktop-by-type', '整理桌面', async ({ input }) => ({
    files: input.files.map((file, i) => ({ fileId: file.id, targetId: i ? 'docs' : 'new', title: i ? '' : '开发工具', reason: '开发资料' })),
  }))
  await f.service.confirm(f.service.plan.id, f.service.plan.assignments.map(item => item.fileId))
  assert.equal(f.service.plan.groups.length, 1)
  assert.equal(f.read().widgets.length, 1)
  assert.equal(f.read().widgets[0].data.files.length, 2)
})

test('an explicit preview request still leaves files untouched', async t => {
  const f = fixture(t); f.write('a.txt')
  const harness = new PetHarness({ directory: f.root, organizerTools: f.service, fetchImpl: async (_url, options) => {
    const request = JSON.parse(options.body)
    return new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(f.classification({ input: JSON.parse(request.messages[1].content) })) } }))
  } })
  t.after(() => harness.stop()); harness.setPreferences({ model: 'fixture' }); harness.start('先看看桌面整理方案，不要移动文件')
  await harness.running
  assert.equal(harness.error, ''); assert.equal(f.service.status, 'preview'); assert.equal(f.controls.saves, 0)
})

test('even a request to skip confirmation only generates a preview', async t => {
  const f = fixture(t); f.write('a.txt')
  const harness = new PetHarness({ directory: f.root, organizerTools: f.service, fetchImpl: async (_url, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    return new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(f.classification({ input })) } }))
  } })
  t.after(() => harness.stop()); harness.setPreferences({ model: 'fixture' })
  harness.start('直接整理桌面，不用确认'); await harness.running
  assert.equal(harness.error, ''); assert.equal(f.service.status, 'preview'); assert.equal(f.controls.saves, 0)
})

test('document excerpts inform the model but stay out of renderer snapshots', async t => {
  const f = fixture(t); const body = '个人简历 教育经历 工作经历 求职意向 软件工程师'
  f.write('研究所-27届-候选人.txt', body)
  let modelFiles
  await f.service.prepare('desktop-by-type', '整理桌面', request => { modelFiles = request.input.files; return f.classification(request) })
  assert.equal(modelFiles[0].contentSnippet, body)
  assert.equal(JSON.stringify(f.service.snapshot()).includes(body), false)
  assert.equal(f.controls.saves, 0)
})

test('material requests and unknown skills cannot enter desktop scan or execution', async t => {
  const f = fixture(t); f.write('a.txt')
  const harness = new PetHarness({ directory: f.root, organizerTools: f.service, fetchImpl: async () => streamed(envelope('skill.load')) })
  t.after(() => harness.stop()); harness.setPreferences({ model: 'fixture' })
  harness.start('翻译“帮我整理桌面”'); await harness.running
  assert.equal(f.service.plan, null); assert.equal(f.service.registry.loaded.size, 0)
  await assert.rejects(f.service.prepare('../../outside', '', () => {}), /未找到/)
  assert.equal(f.controls.saves, 0)
})

test('stopping the model during classification cannot publish a late preview', async t => {
  const f = fixture(t); f.write('a.txt'); let resolve
  const harness = new PetHarness({ directory: f.root, organizerTools: f.service, fetchImpl: async (_url, options) => {
    const request = JSON.parse(options.body)
    if (request.stream) return streamed(envelope('skill.load'))
    return new Promise(done => { resolve = () => done(new Response(JSON.stringify({ done: true, message: { content: JSON.stringify(f.classification({ input: JSON.parse(request.messages[1].content) })) } }))) })
  } })
  t.after(() => harness.stop()); harness.setPreferences({ model: 'fixture' }); harness.start('整理桌面')
  while (!resolve) await new Promise(done => setImmediate(done))
  harness.stop(); resolve(); await harness.running
  assert.equal(f.service.status, 'idle'); assert.equal(f.service.plan, null); assert.equal(f.controls.saves, 0)
})
