// What people say about the app, newest first.
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button, EmptyState, Notice, Skeleton } from '../../components/ui.tsx';
import { Icon } from '../../lib/icons.tsx';
import { errorMessage } from '../../lib/api.ts';
import { useFeedback } from '../../lib/queries.ts';
import { setPageTitle } from '../../lib/workspace.ts';
import { useUI } from '../shell/ui.tsx';
import { FEEDBACK_KINDS, FEEDBACK_STATUSES } from '../../../shared/roadmap.ts';
import { FeedbackCard } from './roadmapUi.tsx';

export function FeedbackPage() {
  const ui = useUI();
  const q = useFeedback();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const status = params.get('status') ?? '';
  const kind = params.get('kind') ?? '';

  useEffect(() => setPageTitle('Feedback'), []);

  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (value) p.set(key, value);
        else p.delete(key);
        return p;
      },
      { replace: true },
    );

  // Open feedback linked from elsewhere (?item=…), for example from Lume.
  const linked = params.get('item');
  useEffect(() => {
    if (!linked || !q.data) return;
    const match = q.data.find((b) => b.id === linked);
    if (match) ui.openFeedback(match);
    set('item', null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, q.data]);

  const all = q.data ?? [];
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((b) => (!status || b.status === status) && (!kind || b.kind === kind) && words.every((w) => `${b.body} ${b.clientName ?? ''} ${b.featureTitle ?? ''}`.toLowerCase().includes(w)));
  }, [all, status, kind, search]);
  const filtered = Boolean(status || kind || search.trim());

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-text">
          <p className="mono-label">What people are saying</p>
          <h1 className="page-title">Feedback</h1>
        </div>
        <div className="page-actions">
          <Button variant="primary" icon="plus" onClick={() => ui.openFeedback(null)}>
            New feedback
          </Button>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Feedback by status">
        {[{ value: '', label: 'All' }, ...FEEDBACK_STATUSES].map((s) => {
          const n = s.value ? all.filter((b) => b.status === s.value).length : all.length;
          return (
            <button key={s.value} type="button" role="tab" aria-selected={status === s.value} className={`tab-btn ${status === s.value ? 'is-active' : ''}`} onClick={() => set('status', s.value || null)}>
              {s.label} {n > 0 && <span className="muted-sm">{n}</span>}
            </button>
          );
        })}
      </div>

      <div className="filters" role="group" aria-label="Filters">
        <div className="search">
          <Icon name="search" size={16} />
          <label className="sr-only" htmlFor="fb-search">
            Search feedback
          </label>
          <input id="fb-search" className="input" placeholder="Search feedback" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <label className="sr-only" htmlFor="fb-filter-kind">
          Type
        </label>
        <select id="fb-filter-kind" className="select select-sm" value={kind} onChange={(e) => set('kind', e.target.value || null)}>
          <option value="">All types</option>
          {FEEDBACK_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </div>

      {q.isError && (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void q.refetch()}>Retry</Button>}>
          {errorMessage(q.error)}
        </Notice>
      )}
      {q.isPending && (
        <div className="note-grid">
          <Skeleton h={140} r={12} />
          <Skeleton h={140} r={12} />
          <Skeleton h={140} r={12} />
        </div>
      )}
      {q.data && shown.length === 0 && (
        <div className="card">
          {filtered ? (
            <EmptyState icon="search" title="No matching feedback">
              Try another status or type, or clear the search.
            </EmptyState>
          ) : (
            <EmptyState icon="feedback" title="No feedback yet" action={<Button variant="secondary" icon="plus" onClick={() => ui.openFeedback(null)}>Add the first one</Button>}>
              Write down what testers and users tell you, and link it to the roadmap item it’s about.
            </EmptyState>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <ul className="note-grid" aria-label="Feedback">
          {shown.map((b) => (
            <li key={b.id}>
              <FeedbackCard item={b} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
