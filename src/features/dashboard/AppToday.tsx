// The app workspace's part of Today: how the build and the audience are going.
import { Link } from 'react-router';
import { Avatar, Button, EmptyState, Skeleton } from '../../components/ui.tsx';
import { useMemberLookup } from '../../components/AddedBy.tsx';
import { Icon } from '../../lib/icons.tsx';
import { useFeatures, useFeedback } from '../../lib/queries.ts';
import { useUI } from '../shell/ui.tsx';
import { FeatureStagePill, FeedbackCard, targetInfo } from '../roadmap/roadmapUi.tsx';
import { isClosedStage } from '../../../shared/crm.ts';
import { dateInZone, monthKey } from '../../../shared/dates.ts';
import type { Deal } from '../../../shared/types.ts';

const n = (v: number | undefined) => (v === undefined ? '—' : v);

/** Four numbers: what's being built, what shipped, what people say, who to answer. */
export function AppStrip({ deals, today, tz }: { deals: Deal[] | undefined; today: string; tz: string }) {
  const features = useFeatures().data;
  const feedback = useFeedback().data;
  const building = features?.filter((f) => f.stage === 'building').length;
  const testing = features?.filter((f) => f.stage === 'testing').length;
  const shipped = features?.filter((f) => f.shippedAt && monthKey(dateInZone(new Date(f.shippedAt), tz)) === monthKey(today)).length;
  const planned = features?.filter((f) => f.stage === 'planned').length;
  const fresh = feedback?.filter((b) => b.status === 'new').length;
  const open = deals?.filter((d) => !isClosedStage(d.stage) && !d.clientOnHold);
  const due = open?.filter((d) => d.followUpOn && d.followUpOn <= today);
  const late = due?.filter((d) => d.followUpOn! < today).length ?? 0;
  return (
    <section className="money-strip" aria-label="How the app is going">
      <Link to="/app/roadmap" className="money-tile glass">
        <span className="money-label">Building now</span>
        <strong className="money-num">{n(building)}</strong>
        <span className="money-sub">{testing === undefined ? ' ' : `${testing} in testing`}</span>
      </Link>
      <Link to="/app/roadmap" className="money-tile glass">
        <span className="money-label">Shipped this month</span>
        <strong className="money-num">{n(shipped)}</strong>
        <span className="money-sub">{planned === undefined ? ' ' : `${planned} planned next`}</span>
      </Link>
      <Link to="/app/feedback?status=new" className="money-tile glass">
        <span className="money-label">New feedback</span>
        <strong className="money-num">{n(fresh)}</strong>
        <span className="money-sub">{feedback === undefined ? ' ' : `${feedback.length} in total`}</span>
      </Link>
      <Link to="/app/pipeline?view=followups" className={`money-tile ${due?.length ? 'is-due' : 'glass'}`}>
        <span className="money-label">
          {Boolean(due?.length) && <span className="due-dot fx-pulse" aria-hidden="true" />}Follow-ups due
        </span>
        <strong className="money-num">{n(due?.length)}</strong>
        <span className="money-sub">{due === undefined ? ' ' : due.length === 0 ? 'All caught up' : late ? `${late} overdue` : 'All due today'}</span>
      </Link>
    </section>
  );
}

/** What's being built and tested, or what's planned next if nothing is. */
export function RoadmapNow({ today }: { today: string }) {
  const ui = useUI();
  const lookup = useMemberLookup();
  const q = useFeatures();
  const order = { building: 0, testing: 1, planned: 2 } as Record<string, number>;
  const items = (q.data ?? []).filter((f) => f.stage in order).sort((a, b) => order[a.stage] - order[b.stage]);
  return (
    <section className="card" aria-labelledby="rn-title">
      <div className="card-header">
        <h2 className="card-title" id="rn-title">
          <Icon name="roadmap" size={18} /> Roadmap now
        </h2>
        <Link to="/app/roadmap" className="btn btn-ghost btn-sm">
          Full roadmap
        </Link>
      </div>
      <div className="card-body">
        {q.isPending && <Skeleton h={80} />}
        {q.data && items.length === 0 && (
          <EmptyState icon="roadmap" title="Nothing being built" action={<Button size="sm" variant="secondary" icon="plus" onClick={() => ui.openNewFeature({ stage: 'planned' })}>Plan something</Button>}>
            Items you’re planning, building or testing show up here.
          </EmptyState>
        )}
        <ul className="mini-list">
          {items.slice(0, 6).map((f) => {
            const owner = lookup(f.ownerId);
            const target = targetInfo(f, today);
            return (
              <li key={f.id}>
                <button type="button" className="mini-item roadmap-row" onClick={() => ui.openFeature(f.id)}>
                  <FeatureStagePill stage={f.stage} />
                  <span className="mini-title">{f.title}</span>
                  {target && <span className={`due due-${target.tone}`}>{target.text}</span>}
                  {owner && <Avatar member={owner} size={22} />}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export function LatestFeedback() {
  const ui = useUI();
  const q = useFeedback();
  return (
    <section className="card" aria-labelledby="lf-title">
      <div className="card-header">
        <h2 className="card-title" id="lf-title">
          <Icon name="feedback" size={18} /> Latest feedback
        </h2>
        <Link to="/app/feedback" className="btn btn-ghost btn-sm">
          All feedback
        </Link>
      </div>
      <div className="card-body">
        {q.isPending && <Skeleton h={80} />}
        {q.data?.length === 0 && (
          <EmptyState icon="feedback" title="No feedback yet" action={<Button size="sm" variant="secondary" icon="plus" onClick={() => ui.openFeedback(null)}>Add feedback</Button>}>
            What testers and users tell you shows up here.
          </EmptyState>
        )}
        {Boolean(q.data?.length) && (
          <ul className="note-grid is-compact" aria-label="Latest feedback">
            {q.data!.slice(0, 4).map((b) => (
              <li key={b.id}>
                <FeedbackCard item={b} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
