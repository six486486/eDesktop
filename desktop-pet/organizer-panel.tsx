import { useEffect, useState } from 'react'
import { ArrowLeft, FolderOpen } from 'lucide-react'
import type { OrganizerState } from './types'

export function OrganizerPanel({ state, busy, onBack }: { state: OrganizerState; busy: boolean; modelReady: boolean; onBack: () => void }) {
  const [selected, setSelected] = useState<string[]>([])
  const [feedback, setFeedback] = useState('')
  const [pending, setPending] = useState(false)
  const plan = state.plan
  useEffect(() => { setSelected(plan?.assignments.map(item => item.fileId) || []); setFeedback('') }, [plan?.id])
  const fileFor = (id: string) => plan?.files.find(file => file.id === id)
  const preview = state.status === 'preview'
  const moved = plan?.results.filter(result => result.status === 'moved').length || 0
  const failed = plan?.results.filter(result => result.status === 'failed').length || 0
  return <section className="reminder-settings organizer-panel" aria-label="桌面整理结果">
    <div className="reminder-settings-heading"><button className="icon-button" aria-label="返回聊天" onClick={onBack}><ArrowLeft size={16} /></button><strong>{preview ? '整理预览' : '整理结果'}</strong><FolderOpen size={19} /></div>
    {!plan && <p className="memory-intro">和小栖说“帮我整理桌面”，先查看方案，确认后再收纳。</p>}
    {['planning', 'executing'].includes(state.status) && <div className="organizer-status" role="status">{state.status === 'planning' ? '正在分类…' : `已收纳 ${moved} 项…`}<button onClick={() => void window.petAPI?.cancelOrganizer()}>停止整理</button></div>}
    {plan && <div className="organizer-preview">
      {preview && <p className="memory-intro">文件尚未移动。核对去向和理由，取消勾选不合适的项目，确认后再收纳。</p>}
      {state.status === 'completed' && <p className="organizer-status" role="status">已收纳 {moved} 项{failed ? `，${failed} 项未能收纳` : ''}。</p>}
      {plan.groups.map(group => <article className="organizer-group" key={group.id}>
        <h3><FolderOpen size={15} />{group.title}{!group.existingOrganizerId && <small>新建</small>}</h3>
        {plan.assignments.filter(item => item.groupId === group.id).map(item => {
          const file = fileFor(item.fileId), result = plan.results.find(entry => entry.fileId === item.fileId)
          return <label key={item.fileId} className="organizer-file">
            {preview && <input type="checkbox" aria-label={`收纳 ${file?.name}`} disabled={busy || pending} checked={selected.includes(item.fileId)} onChange={event => setSelected(current => event.target.checked ? [...current, item.fileId] : current.filter(id => id !== item.fileId))} />}
            <span><strong>{file?.name}</strong>{preview || result?.status !== 'moved' ? <small className={result?.status === 'failed' ? 'organizer-failure' : ''}>{result?.message || (state.status === 'completed' ? '保持原位' : item.reason)}</small> : null}</span>
          </label>
        })}
      </article>)}
      {(plan.skipped.length + plan.excluded.length > 0) && <details className="organizer-kept"><summary>保持原位 · {plan.skipped.length + plan.excluded.length} 项</summary>
        {plan.skipped.map(item => <p key={item.fileId}><strong>{fileFor(item.fileId)?.name}</strong><small>{item.reason}</small></p>)}
        {plan.excluded.map((item, index) => <p key={index}><strong>{item.name}</strong><small>{item.reason}</small></p>)}
      </details>}
      {plan.warnings.map((warning, index) => <p className="organizer-failure" key={index}>{warning}</p>)}
      {preview && <div className="organizer-actions"><button disabled={busy || pending} onClick={() => void window.petAPI?.cancelOrganizer()}>取消</button><button className="organizer-primary" disabled={busy || pending || !selected.length} onClick={async () => {
        setPending(true); setFeedback('')
        try { await window.petAPI?.confirmOrganizer(plan.id, selected) }
        catch (error) { setFeedback(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '整理未完成') }
        finally { setPending(false) }
      }}>确认收纳 {selected.length} 项</button></div>}
    </div>}
    {(feedback || state.error) && <p className="reminder-feedback" role="status">{feedback || state.error}</p>}
  </section>
}
