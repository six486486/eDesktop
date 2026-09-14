const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { zipSync, strToU8 } = require('fflate')
const { readDocumentContext, documentPurpose } = require('../../electron/organizer-document.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-documents-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return (name, data) => { const file = path.join(root, name); fs.writeFileSync(file, data); return file }
}

test('resume recognition uses several structural clues; research and a name alone are insufficient', () => {
  assert.equal(documentPurpose('教育背景 2024.09-2027.06 硕士研究生 实习经历 项目经历 专业技能').kind, 'resume')
  assert.equal(documentPurpose('个人简历 教育经历 项目经历').kind, 'resume')
  assert.equal(documentPurpose('某研究院-27届-同学甲 - new'), null)
  assert.equal(documentPurpose('摘要 本文分析教育背景对专业技能的影响。实验方法、数据集、结果分析、参考文献。'), null)
})

test('DOCX text joins split runs, decodes entities, and ignores non-document ZIP entries', async t => {
  const write = fixture(t)
  const file = write('institute-27-candidate.docx', zipSync({
    'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>个人</w:t></w:r><w:r><w:t>简历</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">教育经历 &amp; 项目经验 &#x4E2D;</w:t></w:r></w:p></w:body></w:document>'),
    'irrelevant.txt': strToU8('this must never become document content'),
  }))
  const context = await readDocumentContext(file)
  assert.equal(context.contentSnippet, '个人简历 教育经历 & 项目经验 中')
  assert.equal((await readDocumentContext(file, { maxChars: 4 })).contentSnippet, '个人简历')
})

test('PDF extracts visible text through the production parser', async t => {
  const write = fixture(t)
  const stream = 'BT /F1 12 Tf 20 100 Td (Resume Education Experience Skills) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let pdf = '%PDF-1.4\n'; const offsets = [0]
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const context = await readDocumentContext(write('resume.pdf', pdf))
  assert.equal(context.contentSnippet, 'Resume Education Experience Skills')
})

test('text is bounded; unreadable, oversized and unsupported documents produce no invented excerpt', async t => {
  const write = fixture(t)
  assert.equal((await readDocumentContext(write('notes.md', '研究笔记'.repeat(1000)), { maxChars: 24 })).contentSnippet.length, 24)
  assert.deepEqual(await readDocumentContext(write('app.lnk', 'fake shortcut')), {})
  for (const extension of ['pdf', 'docx']) {
    const context = await readDocumentContext(write(`broken.${extension}`, 'not a document'))
    assert.equal(context.contentSnippet, undefined); assert.match(context.contentNote, /无法读取|可读正文/)
  }
  const large = write('large.pdf', '')
  fs.truncateSync(large, 10 * 1024 * 1024 + 1)
  assert.match((await readDocumentContext(large)).contentNote, /10 MB/)
  assert.match((await readDocumentContext(large, { timeoutMs: 1 })).contentNote, /超时/)
})
