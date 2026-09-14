const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const normalizedPath = (value) => path.resolve(value).toLowerCase()
const applicationTarget = (value) => {
  const target = path.win32.normalize(String(value || '').trim().replace(/^"|"$/g, '')).toLowerCase()
  if (!path.win32.isAbsolute(target) || path.win32.extname(target) !== '.exe') return ''
  // Installers such as Squirrel put each release in a new app-1.2.3 directory.
  return target.split('\\').map((part) => (
    /^(?:app-|v)?\d+\.\d+(?:\.\d+)*(?:[-+][\w.-]+)?$/.test(part) ? '<version>' : part
  )).join('\\')
}

const sameApplicationShortcut = (previous, current) => {
  const target = applicationTarget(previous?.target)
  return Boolean(target && target === applicationTarget(current?.target)
    && String(previous?.args || '').trim() === String(current?.args || '').trim()
    && String(previous?.appUserModelId || '') === String(current?.appUserModelId || ''))
}

const replaceContents = async (destination, contents, stagingDirectory) => {
  await fs.promises.mkdir(stagingDirectory, { recursive: true })
  const temporaryPath = path.join(stagingDirectory, `${randomUUID()}.tmp`)
  try {
    await fs.promises.writeFile(temporaryPath, contents, { flag: 'wx' })
    await fs.promises.rename(temporaryPath, destination)
  } finally {
    await fs.promises.unlink(temporaryPath).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

// Called under the workspace mutation queue. Keep the original entry/path and
// leave the desktop copy intact until its replacement and metadata are saved.
const reconcileShortcutUpdates = async ({
  entries, desktopDirectories, stagingDirectory, readShortcut, persist, onRemoved,
  onError = () => {}, now = Date.now(), settleMs = 1500,
}) => {
  const roots = new Set(desktopDirectories.map(normalizedPath))
  const tracked = entries.filter(({ file }) => (
    !file.isDirectory && !file.temporarilyRestoredOnExit
    && typeof file.originalPath === 'string'
    && roots.has(normalizedPath(path.dirname(file.originalPath)))
    && path.extname(file.path).toLowerCase() === '.lnk'
  ))
  if (!tracked.length) return 0
  let updated = 0
  for (const directory of desktopDirectories) {
    let children
    try {
      children = await fs.promises.readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error.code !== 'ENOENT') onError(directory, error)
      continue
    }
    for (const child of children) {
      if (!child.isFile() || path.extname(child.name).toLowerCase() !== '.lnk') continue
      const source = path.join(directory, child.name)
      const candidates = tracked.filter(({ file }) => (
        path.basename(file.originalPath).toLowerCase() === child.name.toLowerCase()
        && normalizedPath(file.path) !== normalizedPath(source)
      ))
      if (!candidates.length) continue
      try {
        const stat = await fs.promises.lstat(source)
        if (!stat.isFile() || now - stat.mtimeMs < settleMs) continue
        const contents = await fs.promises.readFile(source)
        const current = await readShortcut(source)
        const matches = []
        for (const entry of candidates) {
          const storedStat = await fs.promises.lstat(entry.file.path).catch(() => null)
          if (!storedStat?.isFile()) continue
          if (sameApplicationShortcut(await readShortcut(entry.file.path), current)) matches.push(entry)
        }
        // Ambiguous membership must not arbitrarily update one of several boxes.
        if (matches.length !== 1) continue
        if (!(await fs.promises.readFile(source)).equals(contents)) continue
        const entry = matches[0]
        const previousContents = await fs.promises.readFile(entry.file.path)
        await replaceContents(entry.file.path, contents, stagingDirectory)
        try {
          await persist(entry)
        } catch (error) {
          await replaceContents(entry.file.path, previousContents, stagingDirectory)
          throw error
        }
        // A second installer write during persistence belongs to the next pass.
        if (!(await fs.promises.readFile(source)).equals(contents)) continue
        await fs.promises.unlink(source)
        updated += 1
        await onRemoved?.(source, entry.file.path)
      } catch (error) {
        onError(source, error)
      }
    }
  }
  return updated
}

module.exports = { sameApplicationShortcut, reconcileShortcutUpdates }
