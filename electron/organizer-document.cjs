const fs = require('node:fs/promises')
const path = require('node:path')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

const supported = new Set(['pdf', 'docx', 'txt', 'md', 'csv'])
const clean = text => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/\s+/g, ' ').trim()
function documentPurpose(text) {
  const compact = text.replace(/\s+/g, '')
  const sections = [
    ['教育经历', /教育(?:背景|经历)|学历背景/], ['实习经历', /实习经历/],
    ['工作经历', /工作经历|职业经历/], ['项目经历', /项目经历/], ['技能', /专业技能|技术技能|技能/],
  ].filter(([, pattern]) => pattern.test(compact)).map(([label]) => label)
  const contact = /[\w.+-]+@[\w.-]+\.[a-z]+/i.test(text)
  const dates = (text.match(/20\d\d[.\/-]\d{1,2}/g) || []).length >= 2
  if (/^(?:.{0,30})(?:个人简历|求职简历|curriculum\s*vitae)/i.test(text)
    || (sections.includes('教育经历') && sections.some(label => ['实习经历', '工作经历', '项目经历'].includes(label))
      && sections.length >= 3 && (contact || dates))) {
    return { kind: 'resume', label: '求职简历', evidence: sections.length ? sections : ['简历标题'] }
  }
  return null
}
const decodeXml = text => text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_match, entity) => {
  if (entity[0] === '#') {
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[entity.toLowerCase()]
})

async function extract(filePath, maxChars) {
  const extension = path.extname(filePath).slice(1).toLowerCase()
  const stat = await fs.lstat(filePath)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 10 * 1024 * 1024) return { contentNote: '未读取正文：文件超过 10 MB 或不是普通文件' }
  let text = ''
  if (extension === 'pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g, '/')
    const task = getDocument({ data: new Uint8Array(await fs.readFile(filePath)), verbosity: 0, isEvalSupported: false,
      cMapUrl: `${pdfRoot}/cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${pdfRoot}/standard_fonts/`, useSystemFonts: false })
    try {
      const doc = await task.promise
      for (let pageIndex = 1; pageIndex <= Math.min(doc.numPages, 2) && clean(text).length < maxChars; pageIndex++) {
        const page = await doc.getPage(pageIndex)
        const content = await page.getTextContent()
        text += content.items.map(item => item.str || '').join(' ') + '\n'
        page.cleanup()
      }
    } finally { await task.destroy() }
  } else if (extension === 'docx') {
    const { unzipSync, strFromU8 } = require('fflate')
    const entries = unzipSync(await fs.readFile(filePath), { filter: entry => entry.name === 'word/document.xml' && entry.originalSize <= 2 * 1024 * 1024 })
    if (entries['word/document.xml']) {
      const xml = strFromU8(entries['word/document.xml'])
      text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<\/w:p>/g)].map(match => match[1] === undefined ? '\n' : decodeXml(match[1])).join('')
    }
  } else {
    const handle = await fs.open(filePath, 'r')
    try {
      const buffer = Buffer.alloc(Math.min(stat.size, maxChars * 4 + 4))
      const { bytesRead } = await handle.read(buffer)
      text = buffer.subarray(0, bytesRead).toString(buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf16le' : 'utf8')
    } finally { await handle.close() }
  }
  const contentSnippet = clean(text).slice(0, maxChars)
  const purpose = documentPurpose(contentSnippet)
  return contentSnippet ? { contentSnippet, ...(purpose ? { documentPurpose: purpose } : {}) } : { contentNote: '未提取到可读正文，请核对文件用途' }
}

function readDocumentContext(filePath, { maxChars = 1800, timeoutMs = 8000 } = {}) {
  if (!supported.has(path.extname(filePath).slice(1).toLowerCase())) return Promise.resolve({})
  if (maxChars <= 0) return Promise.resolve({ contentNote: '本次正文摘要额度已用完，仅参考文件名' })
  if (/\.(?:txt|md|csv)$/i.test(filePath)) return extract(filePath, maxChars).catch(() => ({ contentNote: '正文无法读取，请核对文件用途' }))
  return new Promise(resolve => {
    const worker = new Worker(__filename, { workerData: { organizerDocument: true, filePath, maxChars }, resourceLimits: { maxOldGenerationSizeMb: 128 } })
    let settled = false
    const finish = result => { if (settled) return; settled = true; clearTimeout(timer); void worker.terminate(); resolve(result) }
    const timer = setTimeout(() => finish({ contentNote: '正文读取超时，仅参考文件名' }), timeoutMs)
    worker.once('message', finish)
    worker.once('error', () => finish({ contentNote: '正文无法读取，请核对文件用途' }))
    worker.once('exit', code => { if (code !== 0) finish({ contentNote: '正文读取已停止，仅参考文件名' }) })
  })
}

if (!isMainThread && workerData?.organizerDocument) {
  extract(workerData.filePath, workerData.maxChars).then(result => parentPort.postMessage(result))
    .catch(() => parentPort.postMessage({ contentNote: '正文无法读取，请核对文件用途' }))
}
module.exports = { readDocumentContext, documentPurpose }
