// The roadmap: everything you might build, by stage. Drag to move.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { Avatar, Button, EmptyState, Menu, Notice, Segmented, Skeleton } from '../../components/ui.tsx';
import { useMemberLookup } from '../../components/AddedBy.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { invalidateRoadmap, keys, useFeatures } from '../../lib/queries.ts';
import { setPageTitle } from '../../lib/workspace.ts';
import { useUI } from '../shell/ui.tsx';
import { tzOf, useMeData } from '../shell/me.tsx';
import { FEATURE_KINDS, FEATURE_STAGES, featureStageLabel } from '../../../shared/roadmap.ts';
import { formatInstant, todayIn } from '../../../shared/dates.ts';
import type { Feature, FeatureStage, Pull } from '../../../shared/types.ts';
import { FeatureKindTag, PullBadge, targetInfo, usePullsByFeature } from './roadmapUi.tsx';

/** Shipped items shown before "Show all". */
const SHIPPED_SHOWN = 8;

export function RoadmapPage() {
  const me = useMeData();
  const ui = useUI();
  const q = useFeatures();
  const [params, setParams] = useSearchParams();
  const mine = params.get('owner') === 'me';
  const kind = params.get('kind') ?? '';

  useEffect(() => setPageTitle('Roadmap'), []);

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

  // Open an item linked from elsewhere (?item=…), for example from Lume.
  const linked = params.get('item');
  useEffect(() => {
    if (!linked) return;
    ui.openFeature(linked);
    set('item', null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked]);

  const all = q.data ?? [];
  const shown = all.filter((f) => (!mine || f.ownerId === me.user.id) && (!kind || f.kind === kind));
  const building = all.filter((f) => f.stage === 'building').length;
  const testing = all.filter((f) => f.stage === 'testing').length;

  return (
    <div className="page">
      <header className="page-header">
        <div className="page-header-text">
          <p className="mono-label">What you’re building</p>
          <h1 className="page-title">Roadmap</h1>
          {q.data && all.length > 0 && (
            <p className="page-subtitle">
              {building} building now, {testing} in testing
            </p>
          )}
        </div>
        <div className="page-actions">
          <label className="sr-only" htmlFor="rm-kind">
            Type
          </label>
          <select id="rm-kind" className="select select-sm" value={kind} onChange={(e) => set('kind', e.target.value || null)}>
            <option value="">All types</option>
            {FEATURE_KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}s
              </option>
            ))}
          </select>
          <Segmented
            label="Whose items"
            size="sm"
            value={mine ? 'me' : 'all'}
            options={[
              { value: 'all', label: 'Everyone' },
              { value: 'me', label: 'Mine' },
            ]}
            onChange={(v) => set('owner', v === 'me' ? 'me' : null)}
          />
          <Button variant="primary" icon="plus" onClick={() => ui.openNewFeature()}>
            New item
          </Button>
        </div>
      </header>

      {q.isError && (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void q.refetch()}>Retry</Button>}>
          {errorMessage(q.error)}
        </Notice>
      )}
      {q.isPending && <Skeleton h={240} />}
      {q.data && all.length === 0 && (
        <div className="card">
          <EmptyState icon="roadmap" title="Nothing on the roadmap yet" action={<Button variant="secondary" icon="plus" onClick={() => ui.openNewFeature()}>Add the first item</Button>}>
            Add features, improvements and bugs. Move each one along from idea to shipped, so you both know what’s next.
          </EmptyState>
        </div>
      )}
      {all.length > 0 && shown.length === 0 && (
        <div className="card">
          <EmptyState icon="search" title="Nothing matches" action={<Button variant="secondary" onClick={() => setParams({}, { replace: true })}>Clear filters</Button>}>
            Try another type, or show everyone’s items.
          </EmptyState>
        </div>
      )}
      {shown.length > 0 && <Board items={shown} today={todayIn(tzOf(me))} tz={tzOf(me)} />}
    </div>
  );
}

function Board({ items, today, tz }: { items: Feature[]; today: string; tz: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const [dragging, setDragging] = useState<Feature | null>(null);
  const pulls = usePullsByFeature();

  const move = async (f: Feature, stage: FeatureStage) => {
    // Show the move straight away; the server answer (or a conflict) refreshes it.
    qc.setQueryData<Feature[]>([...keys.features, 'list'], (old) => old?.map((x) => (x.id === f.id ? { ...x, stage, shippedAt: stage === 'shipped' ? new Date().toISOString() : null } : x)));
    try {
      await api.patch(`/features/${f.id}`, { version: f.version, changes: { stage } });
      toast({ tone: stage === 'shipped' ? 'success' : 'info', message: stage === 'shipped' ? `Shipped ${f.title}` : `${f.title} → ${featureStageLabel(stage)}` });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    } finally {
      invalidateRoadmap(qc);
    }
  };
  const onDragStart = (e: DragStartEvent) => setDragging(items.find((f) => f.id === e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const f = items.find((x) => x.id === e.active.id);
    const to = e.over?.id as FeatureStage | undefined;
    if (f && to && to !== f.stage) void move(f, to);
  };

  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
      <div className="board pipe-board roadmap-board">
        {FEATURE_STAGES.map((s) => (
          <Column key={s.value} stage={s.value} label={s.label} summary={s.summary} items={items.filter((f) => f.stage === s.value)} today={today} tz={tz} pulls={pulls} onMove={move} />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="deal-lift">
            <p className="deal-lift-title">{dragging.title}</p>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function Column({ stage, label, summary, items, today, tz, pulls, onMove }: { stage: FeatureStage; label: string; summary: string; items: Feature[]; today: string; tz: string; pulls: Map<string, Pull[]>; onMove: (f: Feature, s: FeatureStage) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const ui = useUI();
  const [all, setAll] = useState(false);
  const shipped = stage === 'shipped';
  const ordered = shipped ? [...items].sort((a, b) => (b.shippedAt ?? '').localeCompare(a.shippedAt ?? '')) : items;
  const visible = shipped && !all ? ordered.slice(0, SHIPPED_SHOWN) : ordered;
  return (
    <section ref={setNodeRef} className={`board-col pipe-col st-${stage} ${isOver ? 'is-over' : ''}`} aria-label={`${label}, ${items.length} items`}>
      <header className="board-col-head">
        <span className={`stage-dot st-${stage}`} />
        {label}
        <span className="muted-sm">{items.length}</span>
        <button type="button" className="icon-btn icon-btn-sm icon-btn-ghost board-add" aria-label={`Add item to ${label}`} onClick={() => ui.openNewFeature({ stage })}>
          <Icon name="plus" size={15} />
        </button>
      </header>
      <div className="board-cards">
        {visible.map((f) => (
          <Card key={f.id} item={f} today={today} tz={tz} pulls={pulls.get(f.id)} onMove={onMove} />
        ))}
        {items.length === 0 && <p className="board-empty">{summary}</p>}
        {visible.length < items.length && (
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            Show all {items.length} shipped
          </Button>
        )}
      </div>
    </section>
  );
}

function Card({ item: f, today, tz, pulls, onMove }: { item: Feature; today: string; tz: string; pulls: Pull[] | undefined; onMove: (f: Feature, s: FeatureStage) => void }) {
  const ui = useUI();
  const owner = useMemberLookup()(f.ownerId);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: f.id });
  const target = targetInfo(f, today);
  return (
    <article ref={setNodeRef} className={`board-card deal-card ${isDragging ? 'is-ghost' : ''}`} {...attributes} {...listeners} aria-roledescription="Draggable roadmap item">
      <div className="board-card-top">
        <button type="button" className="board-card-title" onClick={() => ui.openFeature(f.id)} onPointerDown={(e) => e.stopPropagation()}>
          {f.title}
        </button>
        <span onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Menu label={`Move ${f.title}`} items={FEATURE_STAGES.filter((s) => s.value !== f.stage).map((s) => ({ label: `Move to ${s.label}`, icon: 'arrowRight' as const, onSelect: () => onMove(f, s.value) }))} />
        </span>
      </div>
      <div className="feature-tags">
        <FeatureKindTag kind={f.kind} />
        {f.priority === 'high' && f.stage !== 'shipped' && <span className="tag tag-xs tag-high">High priority</span>}
        <PullBadge pulls={pulls} />
      </div>
      <div className="board-card-meta">
        {target && <span className={`due due-${target.tone}`}>{target.text}</span>}
        {f.stage === 'shipped' && f.shippedAt && <span className="muted-sm">Shipped {formatInstant(f.shippedAt, tz, { month: 'short', day: 'numeric' })}</span>}
        {f.feedbackCount > 0 && (
          <span className="feature-count" title={`${f.feedbackCount} piece${f.feedbackCount === 1 ? '' : 's'} of feedback`}>
            <Icon name="feedback" size={14} /> {f.feedbackCount}
            <span className="sr-only"> pieces of feedback</span>
          </span>
        )}
        {owner && <Avatar member={owner} size={20} />}
      </div>
    </article>
  );
}
