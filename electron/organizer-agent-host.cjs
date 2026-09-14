const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { readDocumentContext } = require('./organizer-document.cjs')

const fingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.birthtimeMs, stat.isDirectory()].join(':')
const key = value => path.resolve(value).toLowerCase()

function createOrganizerAgentHost({ directories, read, enqueue, createWidget, storagePath, availableDestination,
  movePath, describePath, persist, publish, capturePositions = async () => {}, positionFor = () => null,
  iconFor = async () => '', shortcutInfo = () => null, notifyMoves = async () => {}, beforeExecute = async () => {}, enabled = () => true }) {
  const roots = () => directories().map(directory => typeof directory === 'string' ? { path: directory, label: '桌面' } : directory)
  const isDesktop = source => roots().some(root => key(root.path) === key(path.dirname(source)))
  const organizers = () => read().widgets.filter(widget => widget.kind === 'organizer')
    .map(({ id, title, data }) => {
      const files = Array.isArray(data?.files) ? data.files : []
      const extensions = {}
      for (const file of files) {
        const extension = file.isDirectory ? 'folder' : String(file.extension || path.extname(file.name || '').slice(1)).toLowerCase()
        extensions[extension] = (extensions[extension] || 0) + 1
      }
      return { id, title, count: files.length, extensions, examples: files.slice(0, 12).map(file => String(file.name || '').slice(0, 120)) }
    })
  return {
    async scan(preferences) {
      const files = [], skipped = [], warnings = []
      let contentBudget = 8000
      for (const root of roots()) {
        let entries
        try { entries = await fs.readdir(root.path, { withFileTypes: true }) }
        catch (error) { if (error.code !== 'ENOENT') warnings.push(`${root.label}读取失败：${error.message}`); continue }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
          // Explorer merges the personal and public desktops. Their desktop.ini
          // files configure Windows folder display; they are not user clutter.
          if (entry.name.startsWith('.') || /^(?:desktop\.ini|thumbs\.db)$/i.test(entry.name)) continue
          const sourcePath = path.join(root.path, entry.name)
          const extension = path.extname(entry.name).slice(1).toLowerCase()
          let reason = ''
          if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) reason = '链接目录或特殊文件'
          else if (entry.isDirectory() && !preferences.includeFolders) reason = '按偏好保留文件夹'
          else if (preferences.excludeNames.some(name => name.toLowerCase() === entry.name.toLowerCase())) reason = '按偏好保持原位'
          else if (files.length >= 120) reason = '超过本次 120 项上限，下次继续整理'
          if (reason) { skipped.push({ name: entry.name, location: root.label, reason }); continue }
          try {
            const stat = await fs.lstat(sourcePath)
            if (stat.isSymbolicLink()) continue
            let shortcutTarget = ''
            if (extension === 'lnk') {
              try { shortcutTarget = path.win32.basename((await shortcutInfo(sourcePath))?.target || '') } catch {}
            }
            const context = stat.isDirectory() ? {} : await readDocumentContext(sourcePath, { maxChars: Math.min(1800, contentBudget) })
            contentBudget -= context.contentSnippet?.length || 0
            files.push({ id: randomUUID(), path: sourcePath, fingerprint: fingerprint(stat), name: entry.name,
              extension, isDirectory: stat.isDirectory(), size: stat.size, modifiedAt: stat.mtime.toISOString(), location: root.label,
              ...(shortcutTarget ? { shortcutTarget } : {}), ...context })
          } catch (error) { skipped.push({ name: entry.name, location: root.label, reason: `无法读取：${error.message}` }) }
        }
      }
      return { files, organizers: organizers(), skipped, warnings }
    },
    execute(plan, selectedIds, isCurrent = () => true, progress = () => {}) {
      return enqueue(async () => {
        if (!isCurrent() || !enabled()) throw new Error('整理已停止或桌面组件未启用。')
        const selected = new Set(selectedIds)
        const operations = plan.assignments.filter(item => selected.has(item.fileId))
        const sources = new Map(plan.inventory.files.map(file => [file.id, file]))
        const groups = new Map(plan.groups.map(group => [group.id, group]))
        // Validate the complete selection before the first filesystem change.
        for (const operation of operations) {
          const file = sources.get(operation.fileId), group = groups.get(operation.groupId)
          if (!file || !group || !isDesktop(file.path)) throw new Error('整理来源不再有效，请重新生成方案。')
          const stat = await fs.lstat(file.path).catch(() => null)
          if (!stat || stat.isSymbolicLink() || fingerprint(stat) !== file.fingerprint) throw new Error(`${file.name} 已变化，请重新生成方案。`)
          if (group.existingOrganizerId && !organizers().some(widget => widget.id === group.existingOrganizerId && widget.title === group.title)) {
            throw new Error('目标收纳盒已变化，请重新生成方案。')
          }
        }
        await beforeExecute()
        await capturePositions()
        const targets = new Map(), results = [], moves = []
        for (const operation of operations) {
          if (!isCurrent() || !enabled()) {
            results.push({ fileId: operation.fileId, status: 'skipped', message: '已停止，文件保持原位' }); progress(results); continue
          }
          const file = sources.get(operation.fileId), group = groups.get(operation.groupId)
          let destination = '', moved = false, committed = false
          try {
            // An earlier file or icon lookup can take time; check again per item.
            const stat = await fs.lstat(file.path)
            if (stat.isSymbolicLink() || fingerprint(stat) !== file.fingerprint) throw new Error('文件已变化，保持原位')
            const next = structuredClone(read())
            let widget = next.widgets.find(candidate => candidate.id === (targets.get(group.id) || group.existingOrganizerId))
            if (!widget) {
              if (group.existingOrganizerId) throw new Error('收纳盒已移除')
              widget = createWidget(next)
              widget.title = group.title
              next.widgets.push(widget)
            }
            const folder = storagePath(widget.id)
            await fs.mkdir(folder, { recursive: true })
            const iconDataUrl = await iconFor(file.path).catch(() => '')
            if (!isCurrent()) throw new Error('已停止，文件保持原位')
            if (fingerprint(await fs.lstat(file.path)) !== file.fingerprint) throw new Error('文件已变化，保持原位')
            destination = availableDestination(folder, file.path, file.isDirectory)
            await movePath(file.path, destination, { notifyShell: false })
            moved = true
            const described = await describePath(destination)
            if (!described) throw new Error('收纳后无法读取文件')
            widget.data.files.push({ ...described, originalPath: file.path,
              originalDesktopPosition: positionFor(file.path, file.isDirectory), ...(iconDataUrl ? { iconDataUrl } : {}) })
            // Each successful move is durable before continuing the batch.
            await persist(next)
            committed = true
            targets.set(group.id, widget.id)
            moves.push({ sourcePath: file.path, destinationPath: destination, isDirectory: file.isDirectory })
            publish(next)
            results.push({ fileId: file.id, status: 'moved', message: `已收纳到 ${group.title}` })
          } catch (error) {
            if (moved && !committed) {
              // Never overwrite a new file created at the source during the move.
              const restorePath = availableDestination(path.dirname(file.path), file.path, file.isDirectory)
              try { await movePath(destination, restorePath, { notifyShell: false }) }
              catch (rollbackError) { throw new Error(`恢复失败，文件保留在 ${destination}：${rollbackError.message}`) }
            }
            results.push({ fileId: file.id, status: committed ? 'moved' : 'failed', message: error.message })
          }
          progress([...results])
        }
        await notifyMoves(moves).catch(() => {})
        return results
      })
    },
  }
}
module.exports = { createOrganizerAgentHost, fingerprint }
