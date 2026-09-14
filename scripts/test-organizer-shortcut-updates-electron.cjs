const { app, shell } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { reconcileShortcutUpdates } = require('../electron/organizer-shortcut-updates.cjs')

app.whenReady().then(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'edesktop-native-shortcut-update-'))
  try {
    const desktop = path.join(root, 'Desktop')
    const storage = path.join(root, 'box')
    await fs.mkdir(desktop)
    await fs.mkdir(storage)
    const source = path.join(desktop, 'Example.lnk')
    const destination = path.join(storage, 'Example.lnk')
    const oldTarget = path.join(root, 'App', 'app-1.0.0', 'Example.exe')
    const newTarget = path.join(root, 'App', 'app-2.0.0', 'Example.exe')
    // These files are never launched. Real Shell links exercise Windows parsing
    // and atomic replacement without touching the user's actual desktop.
    for (const target of [oldTarget, newTarget]) {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, '')
    }
    const details = { args: '--start', appUserModelId: 'eDesktop.ShortcutUpdateTest' }
    assert.equal(shell.writeShortcutLink(destination, { ...details, target: oldTarget }), true)
    assert.equal(shell.writeShortcutLink(source, { ...details, target: newTarget }), true)
    let saved = false
    const options = {
      entries: [{ widgetId: 'box', file: { id: 'same-id', path: destination, originalPath: source } }],
      desktopDirectories: [desktop], stagingDirectory: path.join(root, '.staging'),
      readShortcut: (filePath) => shell.readShortcutLink(filePath), settleMs: 0, now: Date.now() + 1000,
      persist: async ({ file }) => {
        assert.equal(file.id, 'same-id')
        assert.equal(shell.readShortcutLink(file.path).target, newTarget)
        saved = true
      },
      onError: (_filePath, error) => { throw error },
    }
    assert.equal(await reconcileShortcutUpdates(options), 1)
    assert.equal(saved, true)
    await assert.rejects(fs.stat(source), { code: 'ENOENT' })
    assert.equal(shell.readShortcutLink(destination).args, '--start')
    assert.equal(await reconcileShortcutUpdates(options), 0)
    // Simulate releasing the entry back to its original location on exit.
    await fs.rename(destination, source)
    assert.equal(shell.readShortcutLink(source).target, newTarget)
    console.log('[organizer] native Windows shortcut update + single-copy restore assertions passed')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}).then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
})
