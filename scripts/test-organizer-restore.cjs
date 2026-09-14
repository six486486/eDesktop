const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { retryOrganizerMove } = require('../electron/organizer-move-core.cjs')
const { createDesktopIconLayoutPlan } = require('../electron/desktop-icon-layout-core.cjs')

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edesktop-restore-regression-'))
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.join(os.tmpdir(), 'edesktop-restore-regression-')))
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

test('retry after partial shutdown preserves restored memberships and replays their saved positions', async t => {
  const root = temporaryRoot(t), desktop = path.join(root, 'desktop'), storage = path.join(root, 'storage')
  fs.mkdirSync(desktop); fs.mkdirSync(storage)
  const files = ['report.txt', '工作'].map((name, index) => {
    const source = path.join(storage, name)
    if (index) fs.mkdirSync(source); else fs.writeFileSync(source, 'report')
    return { id: name, name, path: source, originalPath: path.join(desktop, name), isDirectory: Boolean(index), originalDesktopPosition: { x: index * 80, y: 240 } }
  })
  let workspace = { widgets: [{ id: 'box', kind: 'organizer', data: { files } }] }, locked = true, replayed
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8')
  const start = source.indexOf('const restoreOrganizerFilesToOriginalLocations =')
  const end = source.indexOf('const persistOrganizerReconcileFileProgress =', start)
  const context = vm.createContext({ fs, path,
    get workspaceState() { return workspace }, cloneWorkspace: () => structuredClone(workspace),
    currentDesktopIconPositionMap: () => new Map(), isOrganizerShellItem: () => false,
    organizerStoragePath: () => storage, pathIsInside: (parent, child) => child.startsWith(parent + path.sep),
    pathIsDesktopItem: file => path.dirname(file) === desktop,
    desktopIconPositionSnapshot: async () => [],
    desktopIconNamesForPath: file => [path.basename(file)],
    moveOrganizerFileToRestoreDestination: async file => {
      if (file.name === '工作' && locked) throw new Error('fixture locked')
      await fs.promises.rename(file.path, file.originalPath); return file.originalPath
    },
    notifyShellMoves: async () => {}, updateWorkspace: async next => { workspace = next },
    restoreDesktopIconPositions: async entries => { replayed = createDesktopIconLayoutPlan(entries); return entries.length },
  })
  const restore = vm.runInContext(source.slice(start, end) + '\nrestoreOrganizerFilesToOriginalLocations', context)
  const first = await restore({ preserveOrganizerMembership: true })
  assert.equal(first.restored, 1); assert.equal(first.errors.length, 1)
  assert.equal(workspace.widgets[0].data.files.length, 2)
  locked = false
  const second = await restore({ preserveOrganizerMembership: true })
  assert.equal(second.restored, 1); assert.equal(second.errors.length, 0)
  assert.equal(workspace.widgets[0].data.files.length, 2, 'already restored file remains a member for next startup')
  assert.equal(workspace.widgets[0].data.files.every(file => file.temporarilyRestoredOnExit), true)
  assert.deepEqual(replayed.groups.map(group => group.position), [{ x: 0, y: 240 }, { x: 80, y: 240 }])
  assert.equal(fs.readFileSync(path.join(desktop, 'report.txt'), 'utf8'), 'report')
  assert.equal(fs.existsSync(path.join(desktop, '工作')), true)
})

test('Windows folder in use is restored after its owning process releases it', { skip: process.platform !== 'win32' }, async t => {
  const root = temporaryRoot(t), source = path.join(root, '工作'), destination = path.join(root, 'desktop-work')
  const nested = path.join(source, '简历'); fs.mkdirSync(nested, { recursive: true }); fs.writeFileSync(path.join(nested, 'resume.txt'), 'original')
  const holder = spawn(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"], { cwd: nested, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { if (holder.exitCode === null) holder.kill() })
  await once(holder.stdout, 'data')
  let retried = false
  await retryOrganizerMove((from, to) => fs.promises.rename(from, to), source, destination, {
    retryDelays: [0], delay: async () => { retried = true; const exited = once(holder, 'exit'); holder.kill(); await exited },
  })
  assert.equal(retried, true, 'the real Windows directory lock must be exercised')
  assert.equal(fs.readFileSync(path.join(destination, '简历/resume.txt'), 'utf8'), 'original')
  assert.equal(fs.existsSync(source), false)
})

test('guardian after partial graceful exit preserves all restored icon positions without another shell refresh', async t => {
  const root = temporaryRoot(t), storage = path.join(root, 'storage'), desktop = path.join(root, 'desktop')
  fs.mkdirSync(path.join(storage, 'box'), { recursive: true }); fs.mkdirSync(desktop)
  const workspacePath = path.join(root, 'workspace.json')
  const existingPath = path.join(desktop, 'report.txt'), pendingPath = path.join(storage, 'box', 'work')
  fs.writeFileSync(existingPath, 'report'); fs.mkdirSync(pendingPath)
  const files = [
    { id: 'report', name: 'report.txt', path: existingPath, temporarilyRestoredOnExit: true, originalDesktopPosition: { x: 80, y: 240 } },
    { id: 'work', name: 'work', path: pendingPath, originalPath: path.join(desktop, 'work'), isDirectory: true, originalDesktopPosition: { x: 160, y: 240 } },
    { id: 'pc', name: 'This PC', shellClsid: 'pc', temporarilyRestoredOnExit: true, originalDesktopPosition: { x: 0, y: 0 } },
  ]
  fs.writeFileSync(workspacePath, JSON.stringify({ widgets: [{ id: 'box', kind: 'organizer', data: { files } }] }))
  const commands = []; let positions
  class Helper {
    start() {} stop() {}
    async request(command) { commands.push(command); return command === 'list' ? [] : true }
  }
  const source = fs.readFileSync(path.join(__dirname, '../electron/restore-guardian.cjs'), 'utf8')
  const start = source.indexOf('const restoreAfterAbruptExit ='), end = source.indexOf('const main =', start)
  const context = vm.createContext({ fs, path, DesktopIconHelper: Helper,
    desktopShellItemAliases: new Map(), writeLog: () => {},
    pathIsInside: (parent, child) => { const relative = path.relative(parent, child); return !relative.startsWith('..') && !path.isAbsolute(relative) },
    movePath: (from, to) => fs.promises.rename(from, to),
    desktopIconNamesForPath: file => [path.basename(file)],
    atomicWriteJson: (file, value) => fs.promises.writeFile(file, JSON.stringify(value)),
    restoreIconPositions: async (_helper, protectedEntries, restorations) => { positions = createDesktopIconLayoutPlan([...protectedEntries, ...restorations]) },
  })
  const restore = vm.runInContext(source.slice(start, end) + '\nrestoreAfterAbruptExit', context)
  await restore({ workspacePath, storageRoot: storage, desktopPath: desktop })
  assert.equal(commands.includes('desktop-view-refresh'), false)
  assert.equal(commands.includes('shell-item-visibility-set'), false)
  assert.deepEqual(positions.groups.map(group => group.position), [{ x: 80, y: 240 }, { x: 160, y: 240 }, { x: 0, y: 0 }])
  const restored = JSON.parse(fs.readFileSync(workspacePath)).widgets[0].data.files
  assert.equal(restored.length, 3)
  assert.equal(restored.every(file => file.temporarilyRestoredOnExit), true)
  assert.equal(fs.readFileSync(existingPath, 'utf8'), 'report')
  assert.equal(fs.existsSync(path.join(desktop, 'work')), true)
})
