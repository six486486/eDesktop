const fs = require('node:fs')
const path = require('node:path')

class SkillRegistry {
  constructor(directory = path.join(__dirname, 'skills')) {
    this.directory = directory
    this.catalog = JSON.parse(fs.readFileSync(path.join(directory, 'catalog.json'), 'utf8'))
    const ids = new Set()
    for (const entry of this.catalog) {
      if (!/^[a-z][a-z0-9-]{1,60}$/.test(entry.id) || ids.has(entry.id)
        || !entry.name || !entry.description || !Number.isInteger(entry.version)
        || path.basename(entry.file) !== entry.file || !entry.file.endsWith('.md')) throw new Error('技能目录格式无效。')
      ids.add(entry.id)
    }
    this.loaded = new Map()
  }
  list() { return this.catalog.map(({ id, name, description, version }) => ({ id, name, description, version })) }
  load(id) {
    const entry = this.catalog.find(skill => skill.id === id)
    if (!entry) throw new Error('未找到这个整理技能。')
    if (!this.loaded.has(id)) {
      const instructions = fs.readFileSync(path.join(this.directory, entry.file), 'utf8')
      if (!instructions.trim() || instructions.length > 16000) throw new Error('整理技能内容无效。')
      this.loaded.set(id, Object.freeze({ ...this.list().find(skill => skill.id === id), instructions }))
    }
    return this.loaded.get(id)
  }
}
module.exports = { SkillRegistry }
