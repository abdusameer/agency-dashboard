// The sales pipeline: every deal by stage, drag to move, plus a follow-up
// list so no lead goes quiet.
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { Avatar, Button, EmptyState, Menu, Notice, Segmented, Skeleton } from '../../components/ui.tsx';
import { useMemberLookup } from '../../components/AddedBy.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon, LumeMark } from '../../lib/icons.tsx';
import { skipMotion } from '../../lib/motion.ts';
import { api, errorMessage } from '../../lib/api.ts';
import { invalidateCrm, keys, useDeals, usePipelineSummary } from '../../lib/queries.ts';
import { useUI } from '../shell/ui.tsx';
import { tzOf, useMeData, useWords } from '../shell/me.tsx';
import { QUIET_DAYS, daysQuiet, dealValue, followUpInfo, followUpPrompt, quietTone } from './crmUi.tsx';
import { dealStages, isClosedStage, serviceLabel, stageLabel } from '../../../shared/crm.ts';
import { addDays, dateInZone, formatISO, todayIn } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import type { Deal, DealStage } from '../../../shared/types.ts';
import { HoldBadge } from '../clients/hold.tsx';
import { setPageTitle } from '../../lib/workspace.ts';

type View = 'board' | 'followups';
const CLOSED_DAYS = 30;

export function PipelinePage() {
  const me = useMeData();
  const ui = useUI();
  const tz = tzOf(me);
  const today = todayIn(tz);
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') as View) || 'board';
  const mine = params.get('owner') === 'me';
  const q = useDeals(mine ? { ownerId: me.user.id } : {});
  const summary = usePipelineSummary();

  useEffect(() => {
    setPageTitle('Pipeline');
  }, []);

  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (value === null) p.delete(key);
        else p.set(key, value);
        return p;
      },
      { replace: true },
    );

  const deals = q.data ?? [];
  const s = summary.data;
  const w = useWords();
  const paying = deals.filter((d) => d.stage === 'won').length;
  const quiet = deals.filter((d) => !isClosedStage(d.stage) && !d.clientOnHold && daysQuiet(d, today, tz) >= QUIET_DAYS).length;

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-text">
          <p className="mono-label">{w.app ? 'From interested to paying' : 'Sales'}</p>
          <h1 className="page-title">Pipeline</h1>
          {s && (
            <p className="page-subtitle">
              {w.app ? (
                `${s.openCount} open ${s.openCount === 1 ? w.deal : w.deals}`
              ) : (
                <>
                  <span className="mono-num">{formatCents(s.openOneTimeCents)}</span> open across {s.openCount} deal{s.openCount === 1 ? '' : 's'}
                </>
              )}
              {quiet > 0 && <span className="pipe-quiet-note"> · {quiet} going quiet</span>}
            </p>
          )}
        </div>
        <div className="page-actions">
          <Segmented
            label={`Whose ${w.deals}`}
            size="sm"
            value={mine ? 'me' : 'all'}
            options={[
              { value: 'all', label: 'Everyone' },
              { value: 'me', label: 'Mine' },
            ]}
            onChange={(v) => set('owner', v === 'me' ? 'me' : null)}
          />
          <Button variant="primary" icon="plus" onClick={() => ui.openDealEditor()}>
            New {w.deal}
          </Button>
        </div>
      </header>

      <section className="pipe-stats" aria-label="Pipeline totals">
        {w.app ? (
          <>
            <div className="pipe-stat">
              <span className="mono-label">In conversation</span>
              <strong className="mono-num">{s ? s.openCount : '—'}</strong>
              <span className="muted-sm">Interested through active</span>
            </div>
            <div className="pipe-stat">
              <span className="mono-label">Paying</span>
              <strong className="mono-num">{q.data ? paying : '—'}</strong>
              <span className="muted-sm">{s ? `${s.wonThisMonthCount} new this month` : ' '}</span>
            </div>
          </>
        ) : (
          <>
        <div className="pipe-stat">
          <span className="mono-label">Open pipeline</span>
          <strong className="mono-num">{s ? formatCents(s.openOneTimeCents) : '—'}</strong>
          <span className="muted-sm">
            {s ? `${s.openMonthlyCents ? `+ ${formatCents(s.openMonthlyCents)}/mo · ` : ''}${s.openCount} open deal${s.openCount === 1 ? '' : 's'}` : ' '}
          </span>
        </div>
        <div className="pipe-stat">
          <span className="mono-label">Won this month</span>
          <strong className="mono-num">{s ? formatCents(s.wonThisMonthOneTimeCents) : '—'}</strong>
          <span className="muted-sm">{s ? `${s.wonThisMonthMonthlyCents ? `+ ${formatCents(s.wonThisMonthMonthlyCents)}/mo · ` : ''}${s.wonThisMonthCount} deal${s.wonThisMonthCount === 1 ? '' : 's'}` : ' '}</span>
        </div>
          </>
        )}
        <button type="button" className={`pipe-stat pipe-stat-btn ${s?.followUpsDue ? 'is-due' : ''}`} onClick={() => set('view', 'followups')}>
          <span className="mono-label">Follow-ups due</span>
          <strong className="mono-num">{s ? s.followUpsDue : '—'}</strong>
          <span className="muted-sm">{s?.followUpsDue ? 'Today or overdue' : 'All caught up'}</span>
        </button>
      </section>

      <div className="tabs" role="tablist" aria-label="Pipeline views">
        {(
          [
            { value: 'board', label: 'Board' },
            { value: 'followups', label: 'Follow-ups' },
          ] as const
        ).map((v) => (
          <button key={v.value} type="button" role="tab" aria-selected={view === v.value} className={`tab-btn ${view === v.value ? 'is-active' : ''}`} onClick={() => set('view', v.value === 'board' ? null : v.value)}>
            {v.label}
          </button>
        ))}
      </div>

      {q.isError && <Notice tone="danger">{errorMessage(q.error)}</Notice>}
      {q.isPending ? (
        <Skeleton h={240} />
      ) : deals.length === 0 ? (
        <div className="card">
          <EmptyState icon="pipeline" title={mine ? `No ${w.deals} of yours yet` : `No ${w.deals} yet`} action={<Button variant="secondary" icon="plus" onClick={() => ui.openDealEditor()}>Add your first lead</Button>}>
            {w.app
              ? 'Add everyone who’s interested in the app: testers, trainers, gyms, investors. Move them along as you talk to them.'
              : 'Every lead becomes a deal: a free audit request, a referral, or someone you reached out to. Move it along as you talk to them.'}
          </EmptyState>
        </div>
      ) : view === 'board' ? (
        <DealBoard deals={deals} today={today} tz={tz} />
      ) : (
        <FollowUps deals={deals} today={today} />
      )}
    </div>
  );
}

function DealBoard({ deals, today, tz }: { deals: Deal[]; today: string; tz: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const cutoff = addDays(today, -CLOSED_DAYS);
  const [dragging, setDragging] = useState<Deal | null>(null);
  const [burst, setBurst] = useState(0);
  const w = useWords();
  const columns = dealStages(w.kind).map((s) => ({ ...s, deals: deals.filter((d) => d.stage === s.value && (!isClosedStage(s.value) || (d.closedAt ?? '').slice(0, 10) >= cutoff)) }));
  const oneTime = (ds: Deal[]) => ds.filter((d) => d.billing === 'one_time').reduce((n, d) => n + (d.valueCents ?? 0), 0);
  const boardTotal = Math.max(columns.filter((c) => c.value !== 'lost').reduce((n, c) => n + oneTime(c.deals), 0), 1);

  const move = async (deal: Deal, stage: DealStage) => {
    // Show the move straight away; the server answer (or a conflict) refreshes it.
    qc.setQueriesData<Deal[]>({ queryKey: [...keys.deals, 'list'] }, (old) => old?.map((d) => (d.id === deal.id ? { ...d, stage } : d)));
    try {
      await api.patch(`/deals/${deal.id}`, { version: deal.version, changes: { stage } });
      if (stage === 'won' && !skipMotion()) setBurst((n) => n + 1);
      toast({ tone: stage === 'won' ? 'success' : 'info', message: stage === 'won' && !w.app ? `Won ${deal.title}${deal.valueCents !== null ? ` · ${dealValue(deal)}` : ''}` : `${deal.title} → ${stageLabel(stage, w.kind)}` });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    } finally {
      invalidateCrm(qc);
    }
  };
  const onDragStart = (e: DragStartEvent) => setDragging(deals.find((d) => d.id === e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const deal = deals.find((d) => d.id === e.active.id);
    const to = e.over?.id as DealStage | undefined;
    if (deal && to && to !== deal.stage) void move(deal, to);
  };

  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
      <div className="board pipe-board">
        {columns.map((c) => (
          <StageColumn key={c.value} stage={c.value} label={c.label} deals={c.deals} today={today} tz={tz} share={c.value === 'lost' ? 0 : oneTime(c.deals) / boardTotal} onMove={move} />
        ))}
      </div>
      {/* No drop animation: the card is already in its new column, so flying back to the old spot would mislead. */}
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="deal-lift">
            <p className="deal-lift-title">{dragging.title}</p>
            <p className="board-card-project">{dragging.clientName}</p>
            <span className="deal-card-value mono-num">{dealValue(dragging, '—')}</span>
          </div>
        )}
      </DragOverlay>
      {burst > 0 && <Confetti key={burst} />}
    </DndContext>
  );
}

function StageColumn({ stage, label, deals, today, tz, share, onMove }: { stage: DealStage; label: string; deals: Deal[]; today: string; tz: string; share: number; onMove: (d: Deal, s: DealStage) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const ui = useUI();
  const w = useWords();
  const oneTime = deals.filter((d) => d.billing === 'one_time').reduce((n, d) => n + (d.valueCents ?? 0), 0);
  const monthly = deals.filter((d) => d.billing === 'monthly').reduce((n, d) => n + (d.valueCents ?? 0), 0);
  return (
    <section ref={setNodeRef} className={`board-col pipe-col st-${stage} ${isOver ? 'is-over' : ''}`} aria-label={`${label}, ${deals.length} ${w.deals}`}>
      <header className="board-col-head">
        <span className={`stage-dot st-${stage}`} />
        {label}
        <span className="muted-sm">{deals.length}</span>
        {!isClosedStage(stage) && (
          <button type="button" className="icon-btn icon-btn-sm icon-btn-ghost board-add" aria-label={`Add ${w.deal} to ${label}`} onClick={() => ui.openDealEditor(null, { stage })}>
            <Icon name="plus" size={15} />
          </button>
        )}
      </header>
      {(oneTime > 0 || monthly > 0) && (
        <p className="pipe-col-total mono-num">
          {oneTime > 0 && formatCents(oneTime)}
          {oneTime > 0 && monthly > 0 && ' + '}
          {monthly > 0 && `${formatCents(monthly)}/mo`}
        </p>
      )}
      {stage !== 'lost' && (
        <span className="pipe-col-bar" aria-hidden="true">
          <span className="fx-grow-x" style={{ width: `${Math.max(share * 100, oneTime > 0 ? 2 : 0)}%` }} />
        </span>
      )}
      <div className="board-cards">
        {deals.map((d) => (
          <DealCard key={d.id} deal={d} today={today} tz={tz} onMove={onMove} />
        ))}
        {deals.length === 0 && <p className="board-empty">{isClosedStage(stage) ? `None in the last ${CLOSED_DAYS} days` : `Drop ${w.deals} here`}</p>}
        <p className="pipe-drop-hint" aria-hidden="true">
          <Icon name="send" size={14} className="pipe-drop-icon" /> Drop to move here
        </p>
      </div>
    </section>
  );
}

function DealCard({ deal, today, tz, onMove }: { deal: Deal; today: string; tz: string; onMove: (d: Deal, s: DealStage) => void }) {
  const ui = useUI();
  const w = useWords();
  const lookup = useMemberLookup();
  const owner = lookup(deal.ownerId);
  // The overlay follows the pointer; the card itself stays put as a ghost.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: deal.id });
  const closed = isClosedStage(deal.stage);
  // A client on hold isn't chased: no late follow-ups, no "quiet" warnings.
  const paused = deal.clientOnHold && !closed;
  const fu = followUpInfo(deal.followUpOn, today, closed || paused);
  const quiet = closed || paused ? 0 : daysQuiet(deal, today, tz);
  const tone = quietTone(quiet);
  const wonToday = deal.stage === 'won' && deal.closedAt && dateInZone(new Date(deal.closedAt), tz) === today;
  return (
    <article
      ref={setNodeRef}
      className={`board-card deal-card ${isDragging ? 'is-ghost' : ''} ${fu.tone === 'overdue' ? 'is-overdue' : ''} ${wonToday ? 'is-won-today' : ''} ${deal.clientOnHold ? 'is-on-hold' : ''}`}
      {...attributes}
      {...listeners}
      aria-roledescription={`Draggable ${w.deal}`}
    >
      <div className="board-card-top">
        <button type="button" className="board-card-title" onClick={() => ui.openDeal(deal.id)} onPointerDown={(e) => e.stopPropagation()}>
          {deal.title}
        </button>
        <span onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Menu
            label={`Move ${deal.title}`}
            items={dealStages(w.kind).filter((s) => s.value !== deal.stage).map((s) => ({ label: `Move to ${s.label}`, icon: 'arrowRight' as const, onSelect: () => onMove(deal, s.value) }))}
          />
        </span>
      </div>
      <p className="board-card-project">
        {deal.clientName} · {serviceLabel(deal.service)}
      </p>
      <div className="board-card-meta">
        {w.app && deal.valueCents === null ? <span /> : <span className="deal-card-value mono-num">{dealValue(deal, '—')}</span>}
        {owner && <Avatar member={owner} size={20} />}
      </div>
      {deal.clientOnHold && <HoldBadge title={`${deal.clientName} put the work on hold`} />}
      {fu.tone !== 'none' && <span className={`due due-${fu.tone === 'later' ? 'none' : fu.tone} deal-card-follow`}>{fu.text}</span>}
      {tone !== 'fine' && (
        <span className={`deal-quiet is-${tone}`}>
          <span aria-hidden="true" />
          {quiet}d quiet
        </span>
      )}
      {fu.tone === 'overdue' && (
        <span onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" className="btn-lume deal-card-lume" leading={<LumeMark size={14} />} onClick={() => ui.openLume(followUpPrompt(deal, w.kind))}>
            {w.app ? 'Draft with Lume' : 'Draft follow-up with Lume'}
          </Button>
        </span>
      )}
      {!w.app && wonToday && !deal.projectId && (
        <span onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Button size="sm" variant="secondary" className="deal-card-start" icon="projects" onClick={() => ui.openProjectEditor(null, { name: deal.title, clientId: deal.clientId, dealId: deal.id })}>
            Start project
          </Button>
        </span>
      )}
    </article>
  );
}

function FollowUps({ deals, today }: { deals: Deal[]; today: string }) {
  const w = useWords();
  const ui = useUI();
  const lookup = useMemberLookup();
  const weekEnd = addDays(today, 7);
  const groups = useMemo(() => {
    const all = deals.filter((d) => !isClosedStage(d.stage)).sort((a, b) => (a.followUpOn ?? '9999').localeCompare(b.followUpOn ?? '9999'));
    const open = all.filter((d) => !d.clientOnHold);
    return [
      { key: 'overdue', label: 'Overdue', items: open.filter((d) => d.followUpOn && d.followUpOn < today) },
      { key: 'today', label: 'Today', items: open.filter((d) => d.followUpOn === today) },
      { key: 'week', label: 'Next 7 days', items: open.filter((d) => d.followUpOn && d.followUpOn > today && d.followUpOn <= weekEnd) },
      { key: 'later', label: 'Later', items: open.filter((d) => d.followUpOn && d.followUpOn > weekEnd) },
      { key: 'none', label: 'No follow-up set', items: open.filter((d) => !d.followUpOn) },
      { key: 'hold', label: 'On hold', items: all.filter((d) => d.clientOnHold) },
    ].filter((g) => g.items.length);
  }, [deals, today, weekEnd]);

  if (groups.length === 0)
    return (
      <div className="card">
        <EmptyState icon="check" title={`No open ${w.deals}`}>
          {w.app ? 'Paying people and “not now” don’t need follow-ups.' : 'Won and lost deals don’t need follow-ups.'}
        </EmptyState>
      </div>
    );
  return (
    <div className="stack-lg">
      {groups.map((g) => (
        <section key={g.key} className="card" aria-labelledby={`fu-${g.key}`}>
          <div className="card-header">
            <h2 className="card-title" id={`fu-${g.key}`}>
              {g.label} <span className="muted-sm">{g.items.length}</span>
            </h2>
          </div>
          <ul className="fu-list">
            {g.items.map((d) => {
              const owner = lookup(d.ownerId);
              return (
                <li key={d.id}>
                  <button type="button" className="fu-item" onClick={() => ui.openDeal(d.id)}>
                    <span className={`fu-date ${g.key === 'overdue' ? 'is-overdue' : ''}`}>{d.followUpOn ? formatISO(d.followUpOn, { month: 'short', day: 'numeric' }) : '—'}</span>
                    <span className="fu-main">
                      <span className="fu-title">{d.title}</span>
                      <span className="muted-sm">
                        {d.clientName}
                        {d.contactName && ` · ${d.contactName}`} · {stageLabel(d.stage, w.kind)}
                      </span>
                      {d.nextStep && <span className="fu-next">Next: {d.nextStep}</span>}
                    </span>
                    <span className="mono-num muted-sm">{dealValue(d, '')}</span>
                    {owner && <Avatar member={owner} size={22} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** A short burst of confetti when a deal is won (skipped under reduced motion). */
function Confetti() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setOn(false), 2200);
    return () => window.clearTimeout(t);
  }, []);
  const pieces = useMemo(
    () =>
      Array.from({ length: 36 }, (_, i) => ({
        left: 30 + Math.random() * 40,
        x: (Math.random() - 0.5) * 520,
        y: 260 + Math.random() * 320,
        r: (Math.random() - 0.5) * 900,
        delay: Math.random() * 0.25,
        tone: i % 5,
        round: i % 3 === 0,
      })),
    [],
  );
  if (!on) return null;
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <span
          key={i}
          className={`confetti-bit is-${p.tone} ${p.round ? 'is-round' : ''}`}
          style={{ left: `${p.left}%`, animationDelay: `${p.delay}s`, ['--x' as string]: `${p.x}px`, ['--y' as string]: `${p.y}px`, ['--r' as string]: `${p.r}deg` }}
        />
      ))}
    </div>
  );
}
