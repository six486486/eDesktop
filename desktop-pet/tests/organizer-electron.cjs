const { app, BrowserWindow, globalShortcut } = require('electron')
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { createDesktopPet } = require('../main.cjs')
const { createOrganizerAgentHost } = require('../../electron/organizer-agent-host.cjs')
const { createFocusPreview } = require('../focus-preview.cjs')
const directory = path.resolve('.artifacts/pet-organizer-electron', `run-${Date.now()}`)
const dataDirectory = path.join(directory, 'data'), desktop = path.join(directory, 'desktop'), publicDesktop = path.join(directory, 'public'), storage = path.join(directory, 'storage')
for (const folder of [dataDirectory, desktop, publicDesktop, storage]) fs.mkdirSync(folder, { recursive: true })
app.setPath('userData', path.join(directory, 'electron')); app.on('window-all-closed', () => {})
globalShortcut.register = () => false; globalShortcut.unregister = () => {}; globalShortcut.isRegistered = () => false
fs.writeFileSync(path.join(dataDirectory, 'state.json'), JSON.stringify({ model: 'fixture', messages: [] }))
for (const name of ['项目周报.pdf', '参考资料.docx', '截图.png', '保留.txt']) fs.writeFileSync(path.join(desktop, name), 'fixture content')
fs.writeFileSync(path.join(desktop, 'desktop.ini'), 'system'); fs.writeFileSync(path.join(publicDesktop, 'desktop.ini'), 'system')
let workspace = { widgets: [{ id: 'docs', kind: 'organizer', title: '工作资料', data: { files: [] } }] }, tail = Promise.resolve()
const host = createOrganizerAgentHost({
  directories: () => [desktop, publicDesktop], read: () => workspace,
  enqueue: operation => { const next = tail.then(operation); tail = next.catch(() => {}); return next },
  createWidget: () => ({ id: randomUUID(), kind: 'organizer', title: '', data: { files: [] } }),
  storagePath: id => path.join(storage, id), availableDestination: (folder, source) => path.join(folder, path.basename(source)),
  movePath: (from, to) => fs.promises.rename(from, to),
  describePath: async filePath => ({ id: filePath, name: path.basename(filePath), path: filePath }),
  persist: async next => fs.promises.writeFile(path.join(directory, 'workspace.json'), JSON.stringify(next)), publish: next => { workspace = next },
})
const requests = []
global.fetch = async (url, options) => {
  if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'fixture' }] }))
  if (url.endsWith('/api/generate')) return new Response(JSON.stringify({ done: true }))
  const request = JSON.parse(options.body); requests.push(request)
    if (request.stream) return new Response(JSON.stringify({ done: true, message: { content: JSON.stringify({ assessment: '用户请求整理桌面并预览', decision: { action: 'skill.load', params: { skillId: 'desktop-by-type' } }, response: { text: '开始准备', visual: 'none' } }) } }) + '\n')
  const input = JSON.parse(request.messages[1].content)
  assert.equal(input.preferences.excludeNames.includes('保留.txt'), true)
  const report = input.files.find(file => file.name === '项目周报.pdf')
  if (report) assert.match(report.contentSnippet || '', /Project progress report/, 'Electron must extract real PDF text before classification')
  return new Response(JSON.stringify({ done: true, message: { content: JSON.stringify({
    files: input.files.map(file => ({ fileId: file.id, targetId: file.extension === 'png' ? 'new' : 'docs', title: file.extension === 'png' ? '图片' : '', reason: file.extension === 'png' ? '图片文件，单独收纳' : '项目相关文档，放入工作资料' })),
  }) } }))
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const evaluate = (win, js) => win.webContents.executeJavaScript(js).catch(error => { throw new Error(`${error.message}\nUI command: ${js}`) })
async function until(check) { for (let i = 0; i < 200; i++) { if (await check()) return; await delay(50) } throw new Error('organizer UI timeout') }
const click = async (win, label) => {
  const find = `Array.from(document.querySelectorAll('button')).find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)})`
  await until(() => evaluate(win, `Boolean(${find}) && !(${find}).disabled`))
  return evaluate(win, `${find}.click()`)
}
const state = win => evaluate(win, 'window.petAPI.getState()')
let pet, chat
app.whenReady().then(async () => {
  const documentWindow = new BrowserWindow({ show: false })
  await documentWindow.loadURL('data:text/html,<h1>Project progress report</h1><p>Work completed this week.</p>')
  fs.writeFileSync(path.join(desktop, '项目周报.pdf'), await documentWindow.webContents.printToPDF({}))
  documentWindow.destroy()
  pet = createDesktopPet({ dataDirectory, organizerHost: host, focusHost: createFocusPreview(dataDirectory) }); pet.openChat()
  chat = BrowserWindow.getAllWindows().find(win => win.getTitle().includes('聊一会儿'))
  await until(() => evaluate(chat, 'Boolean(window.petAPI && document.querySelector("textarea"))'))
  await evaluate(chat, 'window.petAPI.saveOrganizerPreferences({instructions:"工作文档放在工作资料中",includeFolders:false,excludeNames:["保留.txt"]})')
  await evaluate(chat, 'window.petAPI.send("帮我整理桌面")')
  await until(async () => (await state(chat)).organizer.status === 'preview' && !(await state(chat)).busy)
  assert.equal(await evaluate(chat, 'Boolean(document.querySelector(".organizer-panel"))'), true, 'ordinary requests open the mandatory preview')
  assert.equal(workspace.widgets.flatMap(widget => widget.data.files).length, 0)
  assert.equal(fs.existsSync(path.join(desktop, '项目周报.pdf')), true)
  assert.match((await state(chat)).messages.at(-1).content, /确认后再移动/)
  await delay(250); fs.writeFileSync(path.join(directory, 'preview.png'), (await chat.webContents.capturePage()).toPNG())
  await click(chat, '确认收纳 3 项')
  await until(async () => (await state(chat)).organizer.status === 'completed')
  assert.equal(requests.length, 1, 'direct request loads skill without a routing model turn')
  assert.deepEqual(fs.readdirSync(desktop).sort(), ['desktop.ini', '保留.txt'])
  assert.deepEqual(fs.readdirSync(publicDesktop), ['desktop.ini'])
  assert.equal(workspace.widgets.flatMap(widget => widget.data.files).length, 3)
  assert.equal((await state(chat)).organizer.plan.results.every(result => result.status === 'moved'), true)
  assert.equal(await evaluate(chat, 'document.querySelector(".organizer-panel").textContent.includes("desktop.ini")'), false)
  assert.equal(await evaluate(chat, 'document.querySelector(".organizer-panel").textContent.includes("长期整理偏好")'), false)
  await evaluate(chat, 'document.querySelector(".organizer-preview").scrollIntoView()'); await delay(250)
  fs.writeFileSync(path.join(directory, 'completed.png'), (await chat.webContents.capturePage()).toPNG())
  const dimensions = await evaluate(chat, `({width:innerWidth,scrollWidth:document.querySelector('.organizer-panel').scrollWidth,clientWidth:document.querySelector('.organizer-panel').clientWidth})`)
  assert.ok(dimensions.scrollWidth <= dimensions.clientWidth + 1, 'preview must not overflow horizontally')
  await click(chat, '返回聊天')
  fs.writeFileSync(path.join(desktop, '新的资料.docx'), 'fixture')
  await evaluate(chat, 'window.petAPI.send("先看看桌面整理方案，不要移动文件")')
  await until(async () => (await state(chat)).organizer.status === 'preview' && !(await state(chat)).busy)
  assert.equal(fs.existsSync(path.join(desktop, '新的资料.docx')), true)
  await click(chat, '确认收纳 1 项')
  await until(async () => (await state(chat)).organizer.status === 'completed')
  assert.equal(fs.existsSync(path.join(desktop, '新的资料.docx')), false)
  await pet.dispose(); pet = createDesktopPet({ dataDirectory, organizerHost: host }); pet.openChat()
  chat = BrowserWindow.getAllWindows().find(win => win.getTitle().includes('聊一会儿'))
  await until(() => evaluate(chat, 'Boolean(window.petAPI && document.querySelector("textarea"))'))
  assert.equal((await state(chat)).organizer.plan, null, 'restart never replays a plan')
  assert.deepEqual((await state(chat)).organizer.preferences.excludeNames, ['保留.txt'])
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify({ passed: true, directory, movedAfterConfirmation: 3 }, null, 2))
  console.log(`PASS mandatory preview, confirmation-only moves, silent system-file exclusion and restart: ${directory}`)
}).catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => { await pet?.dispose(); app.exit(process.exitCode || 0) })
