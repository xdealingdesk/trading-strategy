import { useState } from 'react';
import { CalendarDays, Pencil } from 'lucide-react';
import { ApiError, errorMessage } from '../../lib/http';
import type { OperatorReview, OperatorReviewEdit } from '../../types/operator';

export function ReviewEditor({ current, save, reload }: { current: OperatorReview; save: (input: OperatorReviewEdit) => Promise<void>; reload: () => void }) {
  const [draft, setDraft] = useState<OperatorReviewEdit | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  function edit() {
    setDraft({ bindingId: current.bindingId, note: current.note, nextReviewDate: current.nextReviewDate, version: current.version });
    setNotice('');
    setConflict(false);
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setNotice('');
    try {
      await save(draft);
      setDraft(null);
      setNotice('运营记录已保存。');
    } catch (error) {
      const collided = error instanceof ApiError && error.status === 409;
      setConflict(collided);
      setNotice(collided ? '记录已有更新。请对照最新内容，确认后重新编辑。' : errorMessage(error));
      if (collided) reload();
    } finally {
      setBusy(false);
    }
  }
  return <section className="op-panel">
    <div className="op-title-row"><h2>运营记录</h2>{!draft && <button type="button" className="op-link" onClick={edit}><Pencil size={14} /> 编辑</button>}</div>
    <div className="op-review-read">
      <span className="op-due"><CalendarDays size={15} />下次复核 · {current.nextReviewDate ?? '未设置'}</span>
      <p>{current.note || '暂无运营备注。'}</p>
    </div>
    {draft && <form className="op-review-form" onSubmit={submit}>
      <label>运营备注<textarea value={draft.note} maxLength={2000} rows={4} onChange={e => setDraft({ ...draft, note: e.target.value })} /></label>
      <label>下次复核日期<input type="date" value={draft.nextReviewDate ?? ''} onChange={e => setDraft({ ...draft, nextReviewDate: e.target.value || null })} /></label>
      <div className="op-actions">
        <button type="submit" disabled={busy || conflict} className="op-primary">{busy ? '保存中…' : '保存'}</button>
        <button type="button" className="op-link" disabled={busy} onClick={() => { setDraft(null); setNotice(''); }}>取消</button>
        {conflict && (current.version > draft.version
          ? <button type="button" className="op-link" onClick={() => { setDraft({ ...draft, version: current.version }); setConflict(false); setNotice('已载入最新运营记录，请核对上方记录与编辑内容再保存。'); }}>基于最新版本继续编辑</button>
          : <button type="button" className="op-link" onClick={reload}>刷新最新版本</button>)}
      </div>
    </form>}
    {notice && <p className="op-small mt-3" role="status">{notice}</p>}
  </section>;
}
