const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { retryOrganizerMove, organizerReleaseError } = require('../electron/organizer-move-core.cjs')

test('transient folder restore failure retries without deleting or duplicating content', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-restore-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'stored'), destination = path.join(root, 'desktop')
  fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'resume.txt'), 'original content')
  let calls = 0
  await retryOrganizerMove(async (from, to) => {
    if (++calls < 3) throw Object.assign(new Error('file in use'), { code: 'EPERM' })
    await fs.promises.rename(from, to)
  }, source, destination, { retryDelays: [0, 0] })
  assert.equal(calls, 3); assert.equal(fs.existsSync(source), false)
  assert.equal(fs.readFileSync(path.join(destination, 'resume.txt'), 'utf8'), 'original content')
})

test('permanent locks preserve the source and return a visible actionable error', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-restore-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'stored'); fs.mkdirSync(source); let calls = 0
  const error = Object.assign(new Error('denied'), { code: 'EPERM' })
  await assert.rejects(retryOrganizerMove(async () => { calls++; throw error }, source, path.join(root, 'desktop'), { retryDelays: [0] }), { code: 'EPERM' })
  assert.equal(calls, 2); assert.equal(fs.existsSync(source), true)
  assert.match(organizerReleaseError(error), /关闭.*重试/)
  assert.match(organizerReleaseError(error), /仍保留/)
  calls = 0
  await assert.rejects(retryOrganizerMove(async () => { calls++; throw Object.assign(new Error('bad target'), { code: 'EINVAL' }) }, source, root), { code: 'EINVAL' })
  assert.equal(calls, 1)
})
