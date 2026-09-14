const assert = require('node:assert/strict')
const {
  createDesktopIconLayoutPlan,
  findDesktopIconPositionByNames,
  inspectDesktopIconLayout,
  restoreDesktopIconLayout,
} = require('../electron/desktop-icon-layout-core.cjs')

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

const main = async () => {
  const entries = [
    { names: ['report.txt', 'report'], position: { x: 120, y: 240 }, required: true },
    { names: ['回收站', 'Recycle Bin'], position: { x: 24, y: 548 }, required: true },
  ]
  const plan = createDesktopIconLayoutPlan(entries)
  assert.equal(plan.groups.length, 2)
  assert.equal(plan.positions.length, 4)

  const shellOverridePlan = createDesktopIconLayoutPlan([
    { names: ['回收站'], position: { x: 500, y: 500 }, required: true },
    { names: ['回收站', 'Recycle Bin'], position: { x: 24, y: 548 }, required: true },
  ])
  assert.equal(shellOverridePlan.groups.length, 1)
  assert.equal(shellOverridePlan.positions.length, 2)
  assert.deepEqual(shellOverridePlan.groups[0].position, { x: 24, y: 548 })

  const currentPositions = new Map([
    ['回收站', { x: 24, y: 184 }],
    ['vdi', { x: 24, y: 548 }],
  ])
  assert.deepEqual(
    findDesktopIconPositionByNames(currentPositions, ['Recycle Bin', '回收站']),
    { x: 24, y: 184 },
  )
  assert.equal(findDesktopIconPositionByNames(currentPositions, ['此电脑', 'This PC']), null)

  const localizedStatus = inspectDesktopIconLayout(plan.groups, [
    { Name: 'report', X: 120, Y: 240 },
    { Name: 'Recycle Bin', X: 24, Y: 548 },
  ])
  assert.equal(localizedStatus.allRequiredMatched, true)

  let current = []
  let setCalls = 0
  let listCalls = 0
  const restored = await restoreDesktopIconLayout({
    entries,
    retryAtMs: [0, 5, 12, 24, 42],
    stableMs: 16,
    delay,
    setPositions: async () => {
      setCalls += 1
      current = [
        { Name: 'report.txt', X: 120, Y: 240 },
        { Name: '回收站', X: 24, Y: 548 },
      ]
    },
    listPositions: async () => {
      listCalls += 1
      // Simulate Explorer rebuilding its desktop list after the first successful write.
      if (listCalls === 3) current = [
        { Name: 'report.txt', X: 500, Y: 500 },
        { Name: '回收站', X: 600, Y: 600 },
      ]
      return current
    },
  })
  assert.equal(restored.allRequiredMatched, true)
  assert.ok(setCalls >= 2, `expected correction after Explorer rebuild, got ${setCalls}`)

  // Explorer can move icons between reads while every set call succeeds. Check
  // stability before writing so those resets cannot be hidden by our own replay.
  let clock = 0, repeatedCurrent = [], corrections = 0
  const repeated = await restoreDesktopIconLayout({
    entries: [entries[0]], retryAtMs: [0, 20, 40, 60, 80, 100, 120], stableMs: 30, now: () => clock,
    delay: async ms => { clock += ms; if (clock <= 60) repeatedCurrent = [{ Name: 'report.txt', X: 0, Y: 0 }] },
    listPositions: async () => repeatedCurrent,
    setPositions: async () => { corrections++; repeatedCurrent = [{ Name: 'report.txt', X: 120, Y: 240 }] },
  })
  assert.equal(repeated.stable, true)
  assert.ok(clock >= 100, `must wait after the final Explorer reset, stopped at ${clock}`)
  assert.equal(corrections, 4)

  clock = 0; repeatedCurrent = []
  const neverStable = await restoreDesktopIconLayout({
    entries: [entries[0]], retryAtMs: [0, 20, 40, 60], stableMs: 30, now: () => clock,
    delay: async ms => { clock += ms; repeatedCurrent = [] },
    listPositions: async () => repeatedCurrent,
    setPositions: async () => { repeatedCurrent = [{ Name: 'report.txt', X: 120, Y: 240 }] },
  })
  assert.equal(neverStable.stable, false)

  clock = 0; repeatedCurrent = [{ Name: 'report.txt', X: 0, Y: 0 }]
  const optional = await restoreDesktopIconLayout({
    entries: [{ ...entries[0], required: false }, { names: ['absent.txt'], position: { x: 40, y: 40 } }],
    retryAtMs: [0, 20, 40], stableMs: 30, now: () => clock, delay: async ms => { clock += ms },
    listPositions: async () => repeatedCurrent,
    setPositions: async () => { repeatedCurrent = [{ Name: 'report.txt', X: 120, Y: 240 }] },
  })
  assert.equal(optional.stable, true, 'present optional icons are corrected; absent optional icons do not prevent settling')
  assert.equal(optional.matched, 1)

  const missing = inspectDesktopIconLayout(plan.groups, [{ Name: 'report.txt', X: 120, Y: 240 }])
  assert.equal(missing.allRequiredMatched, false)
  assert.equal(missing.missingRequired.length, 1)
  console.log('[desktop-icon-layout] delayed Explorer rebuild + localized system icon assertions passed')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
