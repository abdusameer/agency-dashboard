import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Avatar, Button, EmptyState, Skeleton } from '../../components/ui.tsx';
import { Icon, LumeMark } from '../../lib/icons.tsx';
import { revealChildren } from '../../lib/motion.ts';
import { relativeTime } from '../../lib/format.ts';
import { useActivity, useClients, useDeals, useEvents, useMembers, useNotes, usePipelineSummary, useProjects, useTasks } from '../../lib/queries.ts';
import { QUIET_DAYS, daysQuiet, dealValue, followUpPrompt, quietTone, weightedCents } from '../crm/crmUi.tsx';
import { formatCents } from '../../../shared/money.ts';
import { AddedBy, useMemberLookup } from '../../components/AddedBy.tsx';
import { NoteCard } from '../notes/NotesPage.tsx';
import { useUI } from '../shell/ui.tsx';
import { can, tzOf, useMeData, useWords } from '../shell/me.tsx';
import { AppStrip, LatestFeedback, RoadmapNow } from './AppToday.tsx';
import { BriefingCard } from '../lume/BriefingCard.tsx';
import { GoalCard } from '../profit/GoalCard.tsx';
import { TaskRow } from '../tasks/TaskRow.tsx';
import { ProjectCard } from '../projects/ProjectsPage.tsx';
import { holdLine } from '../clients/hold.tsx';
import { addDays, addMonths, dateInZone, diffDays, formatISO, formatInstant, formatMonth, greetingFor, hourIn, monthKey, todayIn } from '../../../shared/dates.ts';
import { formatTime12, useTaskActions } from '../tasks/taskUtils.ts';
import { OPEN_STAGES, isClosedStage, stageLabel } from '../../../shared/crm.ts';
import type { Deal, EventOccurrence, PipelineSummary, Task } from '../../../shared/types.ts';

export function DashboardPage() {
  const me = useMeData();
  const ui = useUI();
  const tz = tzOf(me);
  const today = todayIn(tz);
  const w = useWords();
  const scope = useRef<HTMLDivElement>(null);
  const deals = useDeals({});
  const summary = usePipelineSummary().data;
  const events = useEvents({ from: today, to: today, tz, scope: 'mine' });

  useEffect(() => {
    document.title = `Today · ${me.workspace!.name}`;
    revealChildren(scope.current, { stagger: 0.05 });
  }, [me.workspace]);

  // Clients on hold are paused: their deals don't need chasing.
  const due = (deals.data ?? []).filter((d) => !isClosedStage(d.stage) && !d.clientOnHold && d.followUpOn && d.followUpOn <= today);
  const nowHm = formatInstant(new Date(), tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const next = (events.data ?? []).filter((o) => !o.allDay && o.startsAt && formatInstant(o.startsAt, tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) >= nowHm)[0];

  return (
    <div className="page dashboard today-page" ref={scope}>
      <header className="hello" data-reveal>
        <div>
          <p className="mono-label">{formatISO(today, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
          <h1 className="hello-title">
            {greetingFor(hourIn(tz))}, <em className="fx-shine">{me.user.name.split(' ')[0]}.</em>
          </h1>
          <p className="hello-sub">
            {due.length > 0 ? `${due.length} ${due.length === 1 ? `${w.deal} is` : `${w.deals} are`} waiting on a follow-up` : 'No follow-ups waiting'}
            {next ? ` and ${next.title} starts at ${formatInstant(next.startsAt!, tz, { hour: 'numeric', minute: '2-digit' })}.` : '.'}
          </p>
        </div>
        <div className="quick-actions" role="group" aria-label="Quick actions">
          <Button variant="secondary" size="sm" icon="tasks" onClick={() => ui.openNewTask({ assigneeIds: [me.user.id], dueDate: today })}>
            Task
          </Button>
          <Button variant="secondary" size="sm" icon="calendarAdd" onClick={() => ui.openNewEvent({ date: today })}>
            Event
          </Button>
          <Button variant="secondary" size="sm" icon="notes" onClick={() => ui.openNote()}>
            Note
          </Button>
          {w.app ? (
            <>
              <Button variant="secondary" size="sm" icon="feedback" onClick={() => ui.openFeedback(null)}>
                Feedback
              </Button>
              <Button variant="secondary" size="sm" icon="roadmap" onClick={() => ui.openNewFeature()}>
                Roadmap item
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" icon="projects" onClick={() => ui.openProjectEditor()}>
              Project
            </Button>
          )}
          {!w.app && can(me, 'finance.record') && (
            <Button variant="secondary" size="sm" icon="profit" onClick={() => ui.openProfitEditor()}>
              Profit
            </Button>
          )}
          <Button variant="accent" size="sm" icon="plus" onClick={() => ui.openDealEditor()}>
            New {w.deal}
          </Button>
        </div>
      </header>

      <div data-reveal>
        {w.app ? <AppStrip deals={deals.data} today={today} tz={tz} /> : <MoneyStrip deals={deals.data} summary={summary} today={today} tz={tz} />}
      </div>

      <div className="dash-grid">
        <div className="dash-main">
          <div data-reveal>
            <TodayList due={due} today={today} />
          </div>
          {w.app && (
            <>
              <div data-reveal>
                <RoadmapNow today={today} />
              </div>
              <div data-reveal>
                <LatestFeedback />
              </div>
            </>
          )}
        </div>
        <div className="dash-side">
          <div data-reveal>
            <BriefingCard />
          </div>
          {!w.app && <OnHold />}
          <div data-reveal>
            <GoingQuiet deals={deals.data} today={today} tz={tz} />
          </div>
          <div data-reveal>
            <Upcoming />
          </div>
        </div>
      </div>

      <div className="dash-more">
        <div className="dash-main">
          <div data-reveal>
            <MyPriorities />
          </div>
          {!w.app && (
            <div data-reveal>
              <ActiveProjects />
            </div>
          )}
          <div data-reveal>
            <TeamNotes />
          </div>
        </div>
        <div className="dash-side">
          {!w.app && can(me, 'finance.viewSummary') && (
            <div data-reveal>
              <GoalCard compact />
            </div>
          )}
          <div data-reveal>
            <TeamLoad />
          </div>
          <div data-reveal>
            <Activity />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Four numbers that say how the month is going, each with a small picture of it. */
function MoneyStrip({ deals, summary, today, tz }: { deals: Deal[] | undefined; summary: PipelineSummary | undefined; today: string; tz: string }) {
  const all = deals ?? [];
  const open = all.filter((d) => !isClosedStage(d.stage));
  const weighted = weightedCents(open);
  const openTotal = open.reduce((n, d) => n + (d.billing === 'one_time' ? (d.valueCents ?? 0) : 0), 0);
  const byStage = OPEN_STAGES.map((st) => ({ st, cents: open.filter((d) => d.stage === st && d.billing === 'one_time').reduce((n, d) => n + (d.valueCents ?? 0), 0) })).filter((x) => x.cents > 0);

  // Win rate over deals closed in the last 90 days.
  const since = addDays(today, -90);
  const closed = all.filter((d) => isClosedStage(d.stage) && d.closedAt && dateInZone(new Date(d.closedAt), tz) >= since);
  const wins = closed.filter((d) => d.stage === 'won').length;
  const rate = closed.length ? Math.round((wins / closed.length) * 100) : null;

  // Monthly recurring: every won monthly plan, built up month by month.
  // Plans for clients on hold are paused, so they're left out and noted.
  const won = all.filter((d) => d.stage === 'won' && d.billing === 'monthly' && d.closedAt);
  const plans = won.filter((d) => !d.clientOnHold);
  const paused = won.length - plans.length;
  const mrr = plans.reduce((n, d) => n + (d.valueCents ?? 0), 0);
  const thisMonth = monthKey(today);
  const months = Array.from({ length: 8 }, (_, i) => addMonths(thisMonth, i - 7));
  const mrrBy = months.map((m) => plans.filter((d) => monthKey(dateInZone(new Date(d.closedAt!), tz)) <= m).reduce((n, d) => n + (d.valueCents ?? 0), 0));
  const mrrMax = Math.max(...mrrBy, 1);

  const due = open.filter((d) => !d.clientOnHold && d.followUpOn && d.followUpOn <= today).sort((a, b) => a.followUpOn!.localeCompare(b.followUpOn!));
  const overdue = due.filter((d) => d.followUpOn! < today).length;

  return (
    <section className="money-strip" aria-label="How the month is going">
      <Link to="/app/pipeline" className="money-tile glass">
        <span className="money-label">Open pipeline</span>
        <strong className="money-num">{summary ? formatCents(summary.openOneTimeCents) : '—'}</strong>
        <span className="money-sub">
          {summary ? `${summary.openCount} deal${summary.openCount === 1 ? '' : 's'}` : ' '}
          {weighted > 0 && <> · <span title="Each open deal counted by its stage: new 10%, contacted 20%, audit 40%, proposal 60%">{formatCents(weighted)} weighted</span></>}
        </span>
        <span className="money-stack" aria-hidden="true">
          {byStage.map((x) => (
            <span key={x.st} className={`fx-grow-x st-${x.st}`} style={{ width: `${(x.cents / Math.max(openTotal, 1)) * 100}%` }} />
          ))}
        </span>
      </Link>
      <div className="money-tile glass is-won">
        <span className="money-copy">
          <span className="money-label">Won this month</span>
          <strong className="money-num">{summary ? formatCents(summary.wonThisMonthOneTimeCents) : '—'}</strong>
          <span className="money-sub">
            {summary ? `${summary.wonThisMonthCount} deal${summary.wonThisMonthCount === 1 ? '' : 's'}` : ' '}
            {summary?.wonThisMonthMonthlyCents ? ` · + ${formatCents(summary.wonThisMonthMonthlyCents)}/mo` : ''}
          </span>
        </span>
        <svg className="money-ring" viewBox="0 0 52 52" role="img" aria-label={rate === null ? 'No deals closed in the last 90 days' : `Win rate ${rate}% over the last 90 days`}>
          <circle cx="26" cy="26" r="22" pathLength={1} className="ring-track" />
          {rate !== null && <circle cx="26" cy="26" r="22" pathLength={1} className="ring-fill fx-ring" style={{ strokeDasharray: `${rate / 100} 1` }} />}
          <text x="26" y="25" textAnchor="middle">{rate === null ? '—' : `${rate}%`}</text>
          <text x="26" y="35" textAnchor="middle" className="ring-cap">win rate</text>
        </svg>
      </div>
      <div className="money-tile glass">
        <span className="money-label">Monthly recurring</span>
        <strong className="money-num">{formatCents(mrr)}</strong>
        <span className="money-sub">
          {plans.length} won monthly plan{plans.length === 1 ? '' : 's'}
          {paused > 0 && ` · ${paused} paused`}
        </span>
        <span className="money-bars" aria-hidden="true">
          {mrrBy.map((v, i) => (
            <span key={months[i]} className={i === mrrBy.length - 1 ? 'is-now' : ''} style={{ height: `${Math.max((v / mrrMax) * 100, 6)}%`, animationDelay: `${0.3 + i * 0.05}s` }} title={`${formatMonth(months[i])}: ${formatCents(v)}`} />
          ))}
        </span>
      </div>
      <Link to="/app/pipeline?view=followups" className={`money-tile ${due.length ? 'is-due' : 'glass'}`}>
        <span className="money-label">
          {due.length > 0 && <span className="due-dot fx-pulse" aria-hidden="true" />}Follow-ups due
        </span>
        <strong className="money-num">{summary ? summary.followUpsDue : '—'}</strong>
        <span className="money-sub">{due.length === 0 ? 'All caught up' : overdue ? `${overdue} overdue` : 'All due today'}</span>
        {due.length > 0 && (
          <span className="money-pips" aria-hidden="true">
            {due.slice(0, 8).map((d) => (
              <span key={d.id} className={d.followUpOn! < today ? 'is-late' : ''} />
            ))}
          </span>
        )}
      </Link>
    </section>
  );
}

type Row =
  | { key: string; at: string; kind: 'deal'; d: Deal }
  | { key: string; at: string; kind: 'event'; o: EventOccurrence }
  | { key: string; at: string; kind: 'task'; t: Task };

/** Everything that needs you today, in time order, with a live "now" line. */
function TodayList({ due, today }: { due: Deal[]; today: string }) {
  const w = useWords();
  const me = useMeData();
  const ui = useUI();
  const tz = tzOf(me);
  const { setStatus } = useTaskActions();
  const events = useEvents({ from: today, to: today, tz, scope: 'mine' });
  const tasks = useTasks({ view: 'mine', from: today, to: today, status: 'todo,in_progress,review,done' });
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const hm = (iso: string) => formatInstant(iso, tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const nowHm = formatInstant(now, tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  const rows = useMemo<Row[]>(() => {
    // Follow-ups have no time of day: they lead the list, oldest first.
    const fus = [...due].sort((a, b) => a.followUpOn!.localeCompare(b.followUpOn!)).map((d) => ({ key: `d-${d.id}`, at: '', kind: 'deal' as const, d }));
    const evs = (events.data ?? []).map((o) => ({ key: o.key, at: o.allDay ? '00:00' : hm(o.startsAt!), kind: 'event' as const, o }));
    const tks = (tasks.data?.items ?? []).map((t) => ({ key: t.id, at: t.dueTime ?? '23:59', kind: 'task' as const, t }));
    return [...fus, ...[...evs, ...tks].sort((a, b) => a.at.localeCompare(b.at))];
  }, [due, events.data, tasks.data, tz]);
  const nowAt = rows.findIndex((r) => r.at !== '' && r.at !== '00:00' && r.at > nowHm);
  const nowIndex = rows.some((r) => r.at !== '') ? (nowAt === -1 ? rows.length : nowAt) : -1;
  const loading = events.isPending || tasks.isPending;

  const nowLine = (
    <li key="now" className="today-now" aria-label={`Now, ${formatInstant(now, tz, { hour: 'numeric', minute: '2-digit' })}`}>
      <span className="today-time">{formatInstant(now, tz, { hour: 'numeric', minute: '2-digit' })}</span>
      <span className="today-now-dot" aria-hidden="true" />
      <span className="today-now-line" aria-hidden="true">
        <span />
      </span>
    </li>
  );

  return (
    <section className="card today-card" aria-labelledby="today-title">
      <div className="card-header">
        <h2 className="today-heading" id="today-title">
          Today
        </h2>
        <span className="muted-sm">{loading ? ' ' : `${rows.length} item${rows.length === 1 ? '' : 's'} · in time order`}</span>
      </div>
      {loading && (
        <div className="card-body">
          <Skeleton h={48} />
        </div>
      )}
      {!loading && rows.length === 0 && (
        <div className="card-body">
          <EmptyState icon="calendar" title="A clear day" action={<Button size="sm" variant="secondary" icon="calendarAdd" onClick={() => ui.openNewEvent({ date: today })}>Schedule something</Button>}>
            No follow-ups, meetings or tasks for you today.
          </EmptyState>
        </div>
      )}
      {!loading && rows.length > 0 && (
        <ol className="today-list">
          {rows.flatMap((r, i) => {
            const items = i === nowIndex ? [nowLine] : [];
            if (r.kind === 'deal') {
              const late = r.d.followUpOn! < today;
              items.push(
                <li key={r.key} className={`today-row ${late ? 'is-late' : ''}`}>
                  <span className="today-time">{late ? formatISO(r.d.followUpOn!, diffDays(today, r.d.followUpOn!) < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' }) : 'Today'}</span>
                  <span className={`today-dot ${late ? 'is-late fx-pulse' : 'is-follow'}`} aria-hidden="true" />
                  <span className={`today-chip ${late ? 'is-late' : 'is-follow'}`}>{late ? 'Overdue' : 'Follow-up'}</span>
                  <button type="button" className="today-main" onClick={() => ui.openDeal(r.d.id)}>
                    <span className="today-title">Follow up with {r.d.contactName ?? r.d.clientName}</span>
                    <span className="today-sub">
                      {r.d.clientName} · {r.d.title} · {stageLabel(r.d.stage, w.kind)}
                      {r.d.valueCents !== null && ` · ${dealValue(r.d)}`}
                    </span>
                  </button>
                  <Button size="sm" variant="ghost" className="btn-lume" leading={<LumeMark size={14} />} onClick={() => ui.openLume(followUpPrompt(r.d, w.kind))}>
                    Draft with Lume
                  </Button>
                </li>,
              );
            } else if (r.kind === 'event') {
              const o = r.o;
              const past = !o.allDay && new Date(o.endsAt!).getTime() < now.getTime();
              const mins = !o.allDay ? Math.round((new Date(o.startsAt!).getTime() - now.getTime()) / 60_000) : null;
              items.push(
                <li key={r.key} className={`today-row ${past ? 'is-past' : ''}`}>
                  <span className="today-time">{o.allDay ? 'All day' : formatInstant(o.startsAt!, tz, { hour: 'numeric', minute: '2-digit' })}</span>
                  <span className="today-dot is-event" aria-hidden="true" />
                  <span className="today-chip is-event">Meeting</span>
                  <button type="button" className="today-main" onClick={() => ui.showEvent(o)}>
                    <span className="today-title">{o.title}</span>
                    <span className="today-sub">
                      {o.allDay ? 'All day' : `until ${formatInstant(o.endsAt!, tz, { hour: 'numeric', minute: '2-digit' })}`}
                      {o.location ? ` · ${o.location}` : ''}
                      {mins !== null && mins > 0 && mins <= 90 && <span className="today-soon"> · in {mins} min</span>}
                    </span>
                  </button>
                  <Button size="sm" variant="secondary" onClick={() => ui.showEvent(o)}>
                    Open
                  </Button>
                </li>,
              );
            } else {
              const t = r.t;
              const done = t.status === 'done';
              items.push(
                <li key={r.key} className={`today-row ${done ? 'is-past' : ''}`}>
                  <span className="today-time">{t.dueTime ? formatTime12(t.dueTime) : 'Due'}</span>
                  <span className="today-dot is-task" aria-hidden="true" />
                  <span className="today-chip is-task">Task</span>
                  <button type="button" className="today-main" onClick={() => ui.openTask(t.id)}>
                    <span className="today-title">{t.title}</span>
                    <span className="today-sub">
                      {w.app ? '' : (t.projectName ?? 'Task')}
                      <AddedBy userId={t.createdBy} showVerb />
                    </span>
                  </button>
                  <Button size="sm" variant={done ? 'ghost' : 'secondary'} icon={done ? 'checkFilled' : 'check'} onClick={() => setStatus(t, done ? 'todo' : 'done')} aria-label={done ? `Reopen ${t.title}` : `Mark ${t.title} done`}>
                    {done ? 'Done' : 'Mark done'}
                  </Button>
                </li>,
              );
            }
            return items;
          })}
          {nowIndex === rows.length && nowLine}
        </ol>
      )}
    </section>
  );
}

/** Open deals nobody has called, emailed, texted or met in a week or more. */
function GoingQuiet({ deals, today, tz }: { deals: Deal[] | undefined; today: string; tz: string }) {
  const w = useWords();
  const ui = useUI();
  const lookup = useMemberLookup();
  const quiet = (deals ?? [])
    .filter((d) => !isClosedStage(d.stage) && !d.clientOnHold)
    .map((d) => ({ d, days: daysQuiet(d, today, tz) }))
    .filter((x) => x.days >= QUIET_DAYS)
    .sort((a, b) => b.days - a.days);
  return (
    <section className="card" aria-labelledby="quiet-title">
      <div className="card-header">
        <h2 className="card-title" id="quiet-title">
          <Icon name="history" size={18} /> Going quiet
        </h2>
        <span className="muted-sm">no contact {QUIET_DAYS}+ days</span>
      </div>
      <div className="card-body">
        {!deals && <Skeleton h={60} />}
        {deals && quiet.length === 0 && <p className="muted-sm">Every open {w.deal} has been in touch this week.</p>}
        <ul className="quiet-list">
          {quiet.slice(0, 5).map(({ d, days }) => {
            const owner = lookup(d.ownerId);
            const tone = quietTone(days);
            return (
              <li key={d.id}>
                <button type="button" className="quiet-item" onClick={() => ui.openDeal(d.id)}>
                  <span className="quiet-main">
                    <span className="quiet-name">{d.clientName}</span>
                    <span className="muted-sm">
                      {stageLabel(d.stage, w.kind)}
                      {owner ? ` · ${owner.name.split(' ')[0]}` : ''}
                    </span>
                  </span>
                  <span className="quiet-side">
                    <span className="mono-num">{dealValue(d, '')}</span>
                    <span className={`quiet-days is-${tone}`}>{days} days</span>
                  </span>
                  <span className="quiet-heat" aria-hidden="true">
                    <span className={`fx-grow-x is-${tone}`} style={{ width: `${Math.min(days / 14, 1) * 100}%` }} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {quiet.length > 5 && (
          <Link to="/app/pipeline" className="muted-sm">
            +{quiet.length - 5} more on the pipeline
          </Link>
        )}
      </div>
    </section>
  );
}

function TeamNotes() {
  const ui = useUI();
  const q = useNotes();
  const notes = q.data ?? [];
  return (
    <section className="card" aria-labelledby="notes-title">
      <div className="card-header">
        <h2 className="card-title" id="notes-title">
          <Icon name="notes" size={18} /> Team notes
        </h2>
        <Link to="/app/notes" className="btn btn-ghost btn-sm">
          All notes
        </Link>
      </div>
      <div className="card-body">
        {q.isPending && <Skeleton h={80} />}
        {q.data?.length === 0 && (
          <EmptyState icon="notes" title="No notes yet" action={<Button size="sm" variant="secondary" icon="plus" onClick={() => ui.openNote()}>Write a note</Button>}>
            Notes you and your partner write show up here, with who wrote each one.
          </EmptyState>
        )}
        {notes.length > 0 && (
          <ul className="note-grid is-compact" aria-label="Latest notes">
            {notes.slice(0, 4).map((n) => (
              <li key={n.id}>
                <NoteCard note={n} compact />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function MyPriorities() {
  const me = useMeData();
  const ui = useUI();
  const today = todayIn(tzOf(me));
  const q = useTasks({ view: 'mine', limit: 12 });
  // Work for clients on hold waits; it isn't a priority today.
  const mine = q.data?.items.filter((t) => !t.onHold).slice(0, 8);
  return (
    <section className="card" aria-labelledby="mine-title">
      <div className="card-header">
        <h2 className="card-title" id="mine-title">
          <Icon name="flag" size={18} /> Your priorities
        </h2>
        <Link to="/app/tasks" className="btn btn-ghost btn-sm">
          All tasks
        </Link>
      </div>
      <div className="card-body list-flush">
        {q.isPending && <Skeleton h={40} />}
        {mine?.length === 0 && (
          <EmptyState icon="tasks" title="Nothing assigned to you" action={<Button size="sm" variant="secondary" icon="plus" onClick={() => ui.openNewTask({ assigneeIds: [me.user.id] })}>Add your first task</Button>}>
            Tasks assigned to you appear here, soonest first.
          </EmptyState>
        )}
        {mine?.map((t) => (
          <TaskRow key={t.id} task={t} today={today} compact />
        ))}
      </div>
    </section>
  );
}

function ActiveProjects() {
  const ui = useUI();
  const q = useProjects('active');
  return (
    <section className="card" aria-labelledby="proj-title">
      <div className="card-header">
        <h2 className="card-title" id="proj-title">
          <Icon name="projects" size={18} /> Active projects
        </h2>
        <Link to="/app/projects" className="btn btn-ghost btn-sm">
          All projects
        </Link>
      </div>
      <div className="card-body">
        {q.isPending && <Skeleton h={80} />}
        {q.data?.length === 0 && (
          <EmptyState icon="projects" title="No active projects" action={<Button size="sm" variant="secondary" icon="plus" onClick={() => ui.openProjectEditor()}>Create a project</Button>}>
            Start with a client project and optional starter tasks for each stage.
          </EmptyState>
        )}
        <div className="project-grid is-compact">
          {q.data?.slice(0, 4).map((p) => (
            <ProjectCard key={p.id} p={p} />
          ))}
        </div>
      </div>
    </section>
  );
}

function Upcoming() {
  const me = useMeData();
  const ui = useUI();
  const tz = tzOf(me);
  const today = todayIn(tz);
  const events = useEvents({ from: addDays(today, 1), to: addDays(today, 7), tz, scope: 'team' });
  const tasks = useTasks({ view: 'team', from: addDays(today, 1), to: addDays(today, 7), limit: 12 });
  const items = [
    ...(events.data ?? []).map((o) => ({ key: o.key, date: o.allDay ? o.startDate! : dateInZone(new Date(o.startsAt!), tz), label: o.title, sub: o.allDay ? 'All day' : formatInstant(o.startsAt!, tz, { hour: 'numeric', minute: '2-digit' }), onClick: () => ui.showEvent(o), kind: 'event', by: o.createdBy })),
    ...(tasks.data?.items ?? []).filter((t) => !t.onHold).map((t) => ({ key: t.id, date: t.dueDate!, label: t.title, sub: 'Deadline', onClick: () => ui.openTask(t.id), kind: 'task', by: t.createdBy })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <section className="card" aria-labelledby="up-title">
      <div className="card-header">
        <h2 className="card-title" id="up-title">
          <Icon name="calendarMark" size={18} /> Next 7 days
        </h2>
      </div>
      <div className="card-body">
        {(events.isPending || tasks.isPending) && <Skeleton h={60} />}
        {items.length === 0 && !events.isPending && <p className="muted-sm">No meetings or deadlines in the next week.</p>}
        <ul className="mini-list">
          {items.slice(0, 8).map((it) => (
            <li key={it.key}>
              <button type="button" className="mini-item" onClick={it.onClick}>
                <span className="mini-date">{formatISO(it.date, { weekday: 'short', day: 'numeric' })}</span>
                <span className={`legend-${it.kind}`} aria-hidden="true" />
                <span className="mini-title">{it.label}</span>
                <AddedBy userId={it.by} variant="avatar" />
                <span className="muted-sm">{it.sub}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function TeamLoad() {
  const members = useMembers().data ?? [];
  const q = useTasks({ view: 'team', limit: 200 });
  const me = useMeData();
  const today = todayIn(tzOf(me));
  const rows = members
    .map((m) => {
      // Work for clients on hold is paused, so it isn’t anyone’s load right now.
      const mine = (q.data?.items ?? []).filter((t) => t.assigneeIds.includes(m.id) && !t.onHold);
      return { m, open: mine.length, overdue: mine.filter((t) => t.dueDate && t.dueDate < today).length };
    })
    .sort((a, b) => b.open - a.open);
  const max = Math.max(...rows.map((r) => r.open), 1);
  return (
    <section className="card" aria-labelledby="team-title">
      <div className="card-header">
        <h2 className="card-title" id="team-title">
          <Icon name="people" size={18} /> Team assignments
        </h2>
      </div>
      <div className="card-body">
        {q.isPending && <Skeleton h={60} />}
        <ul className="load-list">
          {rows.map(({ m, open, overdue }) => (
            <li key={m.id}>
              <Link to={`/app/tasks?view=team&assignee=${m.id}`} className="load-row">
                <Avatar member={m} size={26} />
                <span className="load-name">{m.name.split(' ')[0]}</span>
                <span className="load-bar" aria-hidden="true">
                  <span style={{ width: `${(open / max) * 100}%` }} />
                </span>
                <span className="load-count">
                  {open}
                  {overdue > 0 && <span className="due-overdue"> · {overdue} late</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {members.length <= 1 && can(me, 'members.invite') && (
          <Link to="/app/settings/members" className="btn btn-ghost btn-sm">
            <Icon name="invite" size={16} /> Invite your team
          </Link>
        )}
      </div>
    </section>
  );
}

function Activity() {
  const q = useActivity();
  const members = useMembers().data ?? [];
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="card" aria-labelledby="act-title">
      <div className="card-header">
        <h2 className="card-title" id="act-title">
          <Icon name="history" size={18} /> Recent activity
        </h2>
      </div>
      <div className="card-body">
        {q.isPending && <Skeleton h={60} />}
        {items.length === 0 && !q.isPending && <p className="muted-sm">Changes by the team will show up here.</p>}
        <ul className="activity">
          {items.map((a) => {
            const who = members.find((m) => m.id === a.actorId);
            return (
              <li key={a.id}>
                <Avatar member={who ?? { id: a.actorId ?? 'x', name: 'Someone', avatarUrl: null }} size={22} />
                <p>
                  <strong>{who?.name.split(' ')[0] ?? 'Someone'}</strong> {a.summary}
                  <time className="muted-sm" dateTime={a.createdAt}>
                    {' '}
                    · {relativeTime(a.createdAt)}
                  </time>
                </p>
              </li>
            );
          })}
        </ul>
        {q.hasNextPage && (
          <Button size="sm" variant="ghost" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
            Show more
          </Button>
        )}
      </div>
    </section>
  );
}


/** Businesses that paused the work, so nobody chases them by mistake. */
function OnHold() {
  const me = useMeData();
  const tz = tzOf(me);
  const held = (useClients().data ?? []).filter((c) => c.hold && !c.archived);
  if (held.length === 0) return null;
  return (
    <section className="card" aria-labelledby="hold-title">
      <div className="card-header">
        <h2 className="card-title" id="hold-title">
          <Icon name="pause" size={18} /> On hold
        </h2>
        <span className="muted-sm">
          {held.length} client{held.length === 1 ? '' : 's'}
        </span>
      </div>
      <div className="card-body">
        <ul className="mini-list">
          {held.map((c) => (
            <li key={c.id}>
              <Link className="mini-item mini-2" to={`/app/clients/${c.id}`}>
                <span className="mini-title">{c.name}</span>
                <span className="muted-sm">
                  {holdLine(c.hold!, tz)}
                  {c.hold!.reason && ` · ${c.hold!.reason}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
