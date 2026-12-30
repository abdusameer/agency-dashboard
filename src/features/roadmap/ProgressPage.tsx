// What's being built, read from the app's GitHub repository.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, EmptyState, Notice, Skeleton } from '../../components/ui.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { relativeTime } from '../../lib/format.ts';
import { invalidateRoadmap, keys, useFeatures, useProgress } from '../../lib/queries.ts';
import { setPageTitle } from '../../lib/workspace.ts';
import { can, useMeData } from '../shell/me.tsx';
import { useUI } from '../shell/ui.tsx';
import { FEATURE_STAGES } from '../../../shared/roadmap.ts';
import type { Feature, Progress, ProgressData, Pull } from '../../../shared/types.ts';

const CHECKS: Record<NonNullable<ProgressData['checks']>['state'], { label: string; tone: string }> = {
  passing: { label: 'Passing', tone: 'is-good' },
  failing: { label: 'Failing', tone: 'is-bad' },
  running: { label: 'Running', tone: '' },
  none: { label: 'None yet', tone: '' },
};
const MERGED_SHOWN = 8;

export function ProgressPage() {
  const me = useMeData();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useProgress();
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => setPageTitle('Progress'), []);
  const p = q.data;
  const refresh = async () => {
    setRefreshing(true);
    try {
      qc.setQueryData<Progress>(keys.progress, await api.get<Progress>('/progress?refresh=1'));
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    } finally {
      setRefreshing(false);
    }
  };
  const settings = can(me, 'workspace.connect') && (
    <Link to="/app/settings/workspace" className="btn btn-secondary btn-md">
      Open settings
    </Link>
  );

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-text">
          <p className="mono-label">From GitHub</p>
          <h1 className="page-title">Progress</h1>
          {p?.data && (
            <p className="page-subtitle">
              {p.repo} · checked {relativeTime(p.data.fetchedAt)}
            </p>
          )}
        </div>
        {p?.repo && p.status !== 'no_key' && (
          <div className="page-actions">
            <Button variant="secondary" icon="refresh" loading={refreshing} onClick={() => void refresh()}>
              Refresh
            </Button>
          </div>
        )}
      </header>

      {q.isPending && <Skeleton h={240} />}
      {q.isError && (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void q.refetch()}>Retry</Button>}>
          {errorMessage(q.error)}
        </Notice>
      )}
      {p?.status === 'unset' && (
        <div className="card">
          <EmptyState icon="progress" title="No repository connected" action={settings || undefined}>
            {settings ? 'Add the app’s GitHub repository in Settings to see what was finished and what’s being worked on.' : 'An owner can add the app’s GitHub repository in Settings.'}
          </EmptyState>
        </div>
      )}
      {p?.status === 'no_key' && (
        <div className="card">
          <EmptyState icon="progress" title="Waiting for the GitHub key">
            {p.repo} is chosen, but the server doesn’t have a key to read it yet. Add a read-only key as GITHUB_READ_TOKEN in the server’s private settings.
          </EmptyState>
        </div>
      )}
      {p?.status === 'error' && (
        <Notice tone="warning" action={<Button size="sm" loading={refreshing} onClick={() => void refresh()}>Try again</Button>}>
          {p.message}
        </Notice>
      )}
      {p?.data && <Overview data={p.data} />}
    </div>
  );
}

function Overview({ data: d }: { data: ProgressData }) {
  const [all, setAll] = useState(false);
  const features = useFeatures().data ?? [];
  const checks = d.checks && CHECKS[d.checks.state];
  const merged = all ? d.merged : d.merged.slice(0, MERGED_SHOWN);
  return (
    <>
      <section className="money-strip progress-strip" aria-label="This week">
        <div className="money-tile glass">
          <span className="money-label">Finished this week</span>
          <strong className="money-num">{d.week.merged}</strong>
          <span className="money-sub">pull request{d.week.merged === 1 ? '' : 's'} merged</span>
        </div>
        <div className="money-tile glass">
          <span className="money-label">Being worked on</span>
          <strong className="money-num">{d.open.length}</strong>
          <span className="money-sub">open now</span>
        </div>
        <div className="money-tile glass">
          <span className="money-label">Commits this week</span>
          <strong className="money-num">
            {d.week.commits}
            {d.week.more ? '+' : ''}
          </strong>
          <span className="money-sub">on {d.branch}</span>
        </div>
        <div className="money-tile glass">
          <span className="money-label">Automated checks</span>
          <strong className={`money-num progress-checks ${checks?.tone ?? ''}`}>{checks?.label ?? 'Unknown'}</strong>
          <span className="money-sub">
            {d.checks ? (
              <a href={d.checks.url} target="_blank" rel="noreferrer">
                {d.checks.at ? `Ran ${relativeTime(d.checks.at)}` : 'See on GitHub'}
              </a>
            ) : (
              'The key can’t read these'
            )}
          </span>
        </div>
      </section>

      <div className="dash-grid progress-grid">
        <div className="dash-main">
          <section className="card" aria-labelledby="pg-open">
            <div className="card-header">
              <h2 className="card-title" id="pg-open">
                <Icon name="progress" size={18} /> Being worked on <span className="muted-sm">{d.open.length}</span>
              </h2>
            </div>
            <div className="card-body">{d.open.length === 0 ? <p className="muted-sm">Nothing is open right now.</p> : <PullList pulls={d.open} features={features} />}</div>
          </section>
          <section className="card" aria-labelledby="pg-merged">
            <div className="card-header">
              <h2 className="card-title" id="pg-merged">
                <Icon name="checkFilled" size={18} /> Finished
              </h2>
            </div>
            <div className="card-body">
              {merged.length === 0 ? <p className="muted-sm">Nothing has been merged yet.</p> : <PullList pulls={merged} features={features} />}
              {merged.length < d.merged.length && (
                <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
                  Show {d.merged.length - merged.length} more
                </Button>
              )}
            </div>
          </section>
        </div>
        <div className="dash-side">
          <section className="card" aria-labelledby="pg-commits">
            <div className="card-header">
              <h2 className="card-title" id="pg-commits">
                <Icon name="clock" size={18} /> Latest changes
              </h2>
            </div>
            <ul className="card-body commit-list">
              {d.commits.length === 0 && <li className="muted-sm">No commits yet.</li>}
              {d.commits.map((c) => (
                <li key={c.url}>
                  <a href={c.url} target="_blank" rel="noreferrer">
                    {c.title}
                  </a>
                  <span className="muted-sm">
                    {c.author} · {relativeTime(c.at)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}

function PullList({ pulls, features }: { pulls: Pull[]; features: Feature[] }) {
  return (
    <ul className="pull-list">
      {pulls.map((p) => (
        <PullRow key={p.number} pull={p} features={features} />
      ))}
    </ul>
  );
}

function PullRow({ pull: p, features }: { pull: Pull; features: Feature[] }) {
  const ui = useUI();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const link = async (featureId: string | null) => {
    setBusy(true);
    try {
      const r = await api.put<{ feature: Feature | null; moved: boolean }>(`/progress/pulls/${p.number}`, { featureId });
      if (!r.feature) toast({ tone: 'info', message: `#${p.number} is no longer linked to the roadmap` });
      else {
        const f = r.feature;
        toast({
          tone: 'success',
          message: featureId === 'new' ? `Added ${f.title} to the roadmap` : `Linked #${p.number} to ${f.title}${r.moved ? ', now Building' : ''}`,
          action: { label: 'Open', onClick: () => ui.openFeature(f.id) },
        });
      }
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    } finally {
      setBusy(false);
      invalidateRoadmap(qc);
    }
  };
  return (
    <li className="pull-row">
      <div className="pull-main">
        <a className="pull-title" href={p.url} target="_blank" rel="noreferrer">
          {p.title}
        </a>
        <span className="muted-sm">
          #{p.number} · {p.author} · {p.state === 'merged' ? 'merged' : 'opened'} {relativeTime(p.at)}
          {p.state === 'draft' ? ' · draft' : ''}
        </span>
      </div>
      <label className="sr-only" htmlFor={`pull-${p.number}`}>
        Roadmap item for {p.title}
      </label>
      <select id={`pull-${p.number}`} className={`select select-sm pull-link ${p.featureId ? 'is-linked' : ''}`} value={p.featureId ?? ''} disabled={busy} onChange={(e) => void link(e.target.value || null)}>
        <option value="">Not on the roadmap</option>
        {!p.featureId && <option value="new">Add as a new item</option>}
        {p.featureId && !features.some((f) => f.id === p.featureId) && <option value={p.featureId}>{p.featureTitle}</option>}
        {FEATURE_STAGES.map((s) => {
          const items = features.filter((f) => f.stage === s.value);
          return (
            items.length > 0 && (
              <optgroup key={s.value} label={s.label}>
                {items.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </optgroup>
            )
          );
        })}
      </select>
    </li>
  );
}
