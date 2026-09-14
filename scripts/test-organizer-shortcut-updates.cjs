const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { sameApplicationShortcut, reconcileShortcutUpdates } = require('../electron/organizer-shortcut-updates.cjs')

const oldLink = { target: 'C:\\Apps\\Example\\app-1.0.0\\Example.exe', args: '--start', appUserModelId: 'Example' }
const newLink = { ...oldLink, target: 'C:\\Apps\\Example\\app-2.0.0\\Example.exe', icon: 'new-icon' }

test('identifies versioned executable updates without conflating apps, arguments, or document links', () => {
  assert.equal(sameApplicationShortcut(oldLink, newLink), true)
  assert.equal(sameApplicationShortcut(oldLink, { ...oldLink, target: oldLink.target.toUpperCase() }), true)
  for (const changed of [
    { target: 'D:\\Apps\\Example\\app-2.0.0\\Example.exe' },
    { target: 'C:\\Other\\Example.exe' },
    { args: '--uninstall' }, { appUserModelId: 'Other' }, { target: '' },
  ]) assert.equal(sameApplicationShortcut(oldLink, { ...newLink, ...changed }), false)
  assert.equal(sameApplicationShortcut(null, newLink), false)
  assert.equal(sameApplicationShortcut({ target: 'C:\\document.txt' }, { target: 'C:\\document.txt' }), false)
})

const fixture = async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'edesktop-shortcut-update-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const desktop = path.join(root, 'Desktop')
  const publicDesktop = path.join(root, 'PublicDesktop')
  const storage = path.join(root, 'storage', 'box')
  for (const directory of [desktop, publicDesktop, storage]) await fs.mkdir(directory, { recursive: true })
  const file = {
    id: 'stable-id', name: 'Example.lnk', path: path.join(storage, 'Example.lnk'),
    originalPath: path.join(desktop, 'Example.lnk'), originalDesktopPosition: { x: 100, y: 200 },
  }
  const write = (destination, data) => fs.writeFile(destination, JSON.stringify(data))
  await write(file.path, oldLink)
  let persisted = 0
  const errors = []
  const options = {
    entries: [{ widgetId: 'box', file }], desktopDirectories: [desktop, publicDesktop],
    stagingDirectory: path.join(root, 'storage', '.shortcut-updates'), settleMs: 0,
    now: Date.now() + 1000,
    readShortcut: async (source) => JSON.parse(await fs.readFile(source, 'utf8')),
    persist: async (entry) => {
      assert.equal(entry.file, file)
      assert.deepEqual(JSON.parse(await fs.readFile(file.path, 'utf8')), newLink)
      persisted += 1
    },
    onError: (_source, error) => errors.push(error),
  }
  return { file, desktop, publicDesktop, write, options, errors, persisted: () => persisted }
}

for (const location of ['desktop', 'publicDesktop']) {
  test(`replaces updated shortcut from ${location}, preserving membership and id; repeated checks are idempotent`, async (t) => {
    const f = await fixture(t)
    const source = path.join(f[location], 'Example.lnk')
    await f.write(source, newLink)
    const before = JSON.stringify(f.file)
    assert.equal(await reconcileShortcutUpdates(f.options), 1)
    assert.equal(JSON.stringify(f.file), before)
    assert.equal(f.persisted(), 1)
    await assert.rejects(fs.stat(source), { code: 'ENOENT' })
    assert.equal(await reconcileShortcutUpdates(f.options), 0)
    assert.deepEqual(f.errors, [])
    assert.deepEqual(await fs.readdir(f.options.stagingDirectory), [])
  })
}

test('same name but different app is left on desktop', async (t) => {
  const f = await fixture(t)
  await f.write(f.file.originalPath, { target: 'C:\\Other\\Example.exe' })
  assert.equal(await reconcileShortcutUpdates(f.options), 0)
  assert.ok(await fs.stat(f.file.originalPath))
  assert.deepEqual(JSON.parse(await fs.readFile(f.file.path, 'utf8')), oldLink)
})

test('waits for installer writes to settle and retries an initially incomplete shortcut', async (t) => {
  const f = await fixture(t)
  await fs.writeFile(f.file.originalPath, '{')
  assert.equal(await reconcileShortcutUpdates({ ...f.options, settleMs: 5000 }), 0)
  assert.deepEqual(f.errors, [])
  assert.equal(await reconcileShortcutUpdates(f.options), 0)
  assert.equal(f.errors.length, 1)
  await f.write(f.file.originalPath, newLink)
  assert.equal(await reconcileShortcutUpdates(f.options), 1)
})

test('persistence failure rolls back stored contents and preserves desktop copy for retry', async (t) => {
  const f = await fixture(t)
  await f.write(f.file.originalPath, newLink)
  assert.equal(await reconcileShortcutUpdates({ ...f.options, persist: async () => { throw new Error('disk full') } }), 0)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file.path, 'utf8')), oldLink)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file.originalPath, 'utf8')), newLink)
  assert.equal(f.errors[0].message, 'disk full')
  assert.equal(await reconcileShortcutUpdates(f.options), 1)
})

test('does not remove a shortcut rewritten by installer while metadata is being saved', async (t) => {
  const f = await fixture(t)
  await f.write(f.file.originalPath, newLink)
  const newer = { ...newLink, target: 'C:\\Apps\\Example\\app-3.0.0\\Example.exe' }
  assert.equal(await reconcileShortcutUpdates({ ...f.options, persist: async () => f.write(f.file.originalPath, newer) }), 0)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file.originalPath, 'utf8')), newer)
  assert.equal(await reconcileShortcutUpdates({ ...f.options, persist: async () => {} }), 1)
  assert.deepEqual(JSON.parse(await fs.readFile(f.file.path, 'utf8')), newer)
})

test('ignores released, non-desktop, directory, and ambiguous organizer entries', async (t) => {
  const f = await fixture(t)
  await f.write(f.file.originalPath, newLink)
  for (const changes of [
    { temporarilyRestoredOnExit: true }, { isDirectory: true },
    { originalPath: path.join(f.desktop, 'subfolder', 'Example.lnk') },
  ]) {
    assert.equal(await reconcileShortcutUpdates({ ...f.options, entries: [{ widgetId: 'box', file: { ...f.file, ...changes } }] }), 0)
  }
  assert.equal(await reconcileShortcutUpdates({ ...f.options, entries: [] }), 0)
  assert.equal(await reconcileShortcutUpdates({ ...f.options, entries: [...f.options.entries, ...f.options.entries] }), 0)
  assert.ok(await fs.stat(f.file.originalPath))
  assert.equal(f.persisted(), 0)
})
