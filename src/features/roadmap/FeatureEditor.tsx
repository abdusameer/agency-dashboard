// Add or edit a roadmap item, with the feedback behind it.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, EmptyState, Field, Notice, Skeleton } from '../../components/ui.tsx';
import { ConfirmDialog } from '../../components/extras.tsx';
import { AddedBy } from '../../components/AddedBy.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { ApiRequestError, api, errorMessage } from '../../lib/api.ts';
import { invalidateRoadmap, useFeature, useMembers } from '../../lib/queries.ts';
import { newKey } from '../../lib/format.ts';
import { useUI, type FeatureDefaults } from '../shell/ui.tsx';
import { can, useMeData } from '../shell/me.tsx';
import { FEATURE_KINDS, FEATURE_STAGES } from '../../../shared/roadmap.ts';
import type { Feature, FeatureDetail, FeatureKind, FeaturePriority, FeatureStage } from '../../../shared/types.ts';
import { FeedbackKindTag, PULL_STATE, usePullsByFeature } from './roadmapUi.tsx';

export function FeatureEditor() {
  const ui = useUI();
  const ed = ui.featureEditor;
  const q = useFeature(ed?.id ?? null);
  return (
    <Dialog open={Boolean(ed)} onClose={ui.closeFeature} title={ed?.id ? 'Roadmap item' : 'New roadmap item'} size="md" initialFocus="#ft-title">
      {ed && !ed.id && <FeatureForm key="new" feature={null} defaults={ed.defaults} />}
      {ed?.id && q.isPending && <Skeleton h={220} />}
      {ed?.id && q.isError && (
        <EmptyState icon="roadmap" title="This item isn’t available">
          {errorMessage(q.error)}
        </EmptyState>
      )}
      {ed?.id && q.data && <FeatureForm key={q.data.id} feature={q.data} defaults={{}} />}
    </Dialog>
  );
}

const fieldsOf = (f: Feature | null, d: FeatureDefaults) => ({
  title: f?.title ?? d.title ?? '',
  details: f?.details ?? d.details ?? '',
  kind: f?.kind ?? d.kind ?? ('feature' as FeatureKind),
  stage: f?.stage ?? d.stage ?? ('idea' as FeatureStage),
  priority: f?.priority ?? ('medium' as FeaturePriority),
  ownerId: f?.ownerId ?? '',
  targetDate: f?.targetDate ?? '',
});
type Fields = ReturnType<typeof fieldsOf>;
const toBody = (f: Partial<Fields>) => ({
  ...f,
  ...(f.title === undefined ? {} : { title: f.title.trim() }),
  ...(f.ownerId === undefined ? {} : { ownerId: f.ownerId || null }),
  ...(f.targetDate === undefined ? {} : { targetDate: f.targetDate || null }),
});

function FeatureForm({ feature, defaults }: { feature: FeatureDetail | null; defaults: FeatureDefaults }) {
  const me = useMeData();
  const ui = useUI();
  const qc = useQueryClient();
  const toast = useToast();
  const members = useMembers().data ?? [];
  // What the form started from; only fields changed since then are saved.
  const [base, setBase] = useState<Feature | null>(feature);
  const [f, setF] = useState<Fields>(() => fieldsOf(feature, defaults));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Feature | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [key] = useState(newKey);
  const up = (k: keyof Fields) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }) as Fields);
  const canDelete = base && (base.createdBy === me.user.id || can(me, 'tasks.deleteAny'));
  const linked = feature?.feedback ?? [];
  const pulls = usePullsByFeature().get(feature?.id ?? '') ?? [];

  const save = async (e: FormEvent | null, version = base?.version) => {
    e?.preventDefault();
    if (!f.title.trim()) return setErrors({ title: 'Name it, for example “Workout streaks”.' });
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      if (base) {
        const was = fieldsOf(base, {});
        const changes = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== was[k as keyof Fields])) as Partial<Fields>;
        if (Object.keys(changes).length) await api.patch(`/features/${base.id}`, { version, changes: toBody(changes) });
        toast({ tone: 'success', message: 'Roadmap item saved' });
      } else {
        const made = await api.post<Feature>('/features', { ...toBody(f), idempotencyKey: key });
        if (defaults.fromFeedback) await api.patch(`/feedback/${defaults.fromFeedback.id}`, { version: defaults.fromFeedback.version, changes: { featureId: made.id, status: defaults.fromFeedback.status === 'new' ? 'noted' : defaults.fromFeedback.status } });
        toast({ tone: 'success', message: `Added ${made.title} to the roadmap` });
      }
      invalidateRoadmap(qc);
      ui.closeFeature();
    } catch (err) {
      if (base && err instanceof ApiRequestError && err.code === 'conflict') setConflict(await api.get<Feature>(`/features/${base.id}`).catch(() => null));
      else {
        if (err instanceof ApiRequestError) setErrors(err.fields ?? {});
        setFormError(errorMessage(err));
      }
      invalidateRoadmap(qc);
    } finally {
      setBusy(false);
    }
  };

  const loadTheirs = () => {
    if (!conflict) return;
    setBase(conflict);
    setF(fieldsOf(conflict, {}));
    setConflict(null);
  };

  const remove = async () => {
    if (!base) return;
    setBusy(true);
    try {
      await api.del(`/features/${base.id}`);
      invalidateRoadmap(qc);
      setConfirmDelete(false);
      ui.closeFeature();
      toast({ tone: 'info', message: `Removed ${base.title}` });
    } catch (err) {
      setConfirmDelete(false);
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={(e) => void save(e)} noValidate>
      {base && (
        <p className="note-form-meta">
          <AddedBy userId={base.createdBy} at={base.createdAt} variant="text" verb="Added by" full />
        </p>
      )}
      <Field label="What are you building?" htmlFor="ft-title" error={errors.title}>
        <input id="ft-title" className="input" value={f.title} onChange={up('title')} maxLength={160} placeholder="e.g. Workout streaks" />
      </Field>
      <div className="form-row">
        <Field label="Stage" htmlFor="ft-stage" hint={FEATURE_STAGES.find((s) => s.value === f.stage)?.summary}>
          <select id="ft-stage" className="select" value={f.stage} onChange={up('stage')}>
            {FEATURE_STAGES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Type" htmlFor="ft-kind">
          <select id="ft-kind" className="select" value={f.kind} onChange={up('kind')}>
            {FEATURE_KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="form-row form-row-3">
        <Field label="Priority" htmlFor="ft-priority">
          <select id="ft-priority" className="select" value={f.priority} onChange={up('priority')}>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </Field>
        <Field label="Owner" htmlFor="ft-owner" optional error={errors.ownerId}>
          <select id="ft-owner" className="select" value={f.ownerId} onChange={up('ownerId')}>
            <option value="">No one yet</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Target date" htmlFor="ft-target" optional error={errors.targetDate}>
          <input id="ft-target" type="date" className="input" value={f.targetDate} onChange={up('targetDate')} />
        </Field>
      </div>
      <Field label="Details" htmlFor="ft-details" optional error={errors.details}>
        <textarea id="ft-details" className="textarea" rows={5} value={f.details} onChange={up('details')} maxLength={10000} placeholder="Who it’s for, what it should do, links to designs…" />
      </Field>

      {base && (
        <section className="linked-feedback" aria-labelledby="ft-feedback">
          <div className="linked-feedback-head">
            <h3 className="card-title" id="ft-feedback">
              <Icon name="feedback" size={17} /> Feedback <span className="muted-sm">{linked.length}</span>
            </h3>
            <Button size="sm" variant="ghost" icon="plus" onClick={() => ui.openFeedback(null, { featureId: base.id })}>
              Add
            </Button>
          </div>
          {linked.length === 0 ? (
            <p className="muted-sm">No one has asked for this yet. Link feedback here to see how many people want it.</p>
          ) : (
            <ul className="linked-feedback-list">
              {linked.map((b) => (
                <li key={b.id}>
                  <button type="button" className="linked-feedback-item" onClick={() => ui.openFeedback(b)}>
                    <FeedbackKindTag kind={b.kind} />
                    <span className="linked-feedback-body">{b.body}</span>
                    {b.clientName && <span className="muted-sm">{b.clientName}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {pulls.length > 0 && (
        <section className="linked-feedback" aria-labelledby="ft-pulls">
          <h3 className="card-title" id="ft-pulls">
            <Icon name="progress" size={17} /> On GitHub <span className="muted-sm">{pulls.length}</span>
          </h3>
          <ul className="linked-feedback-list">
            {pulls.map((p) => (
              <li key={p.number}>
                <a className="linked-feedback-item" href={p.url} target="_blank" rel="noreferrer">
                  <span className={`tag tag-xs ${PULL_STATE[p.state].tone}`}>{PULL_STATE[p.state].label}</span>
                  <span className="linked-feedback-body">{p.title}</span>
                  <span className="muted-sm">#{p.number}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {conflict && (
        <Notice
          tone="warning"
          action={
            <span className="notice-actions">
              <Button size="sm" variant="secondary" onClick={loadTheirs}>
                Load their version
              </Button>
              <Button size="sm" variant="primary" onClick={() => void save(null, conflict.version)} loading={busy}>
                Save mine instead
              </Button>
            </span>
          }
        >
          Your teammate changed this while you were editing. Load their version, or save your changes over it.
        </Notice>
      )}
      {formError && <Notice tone="danger">{formError}</Notice>}
      <div className="form-actions">
        {canDelete && (
          <Button variant="ghost" icon="trash" className="form-actions-start" onClick={() => setConfirmDelete(true)}>
            Delete
          </Button>
        )}
        <Button variant="ghost" onClick={ui.closeFeature}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy && !conflict}>
          {base ? 'Save item' : 'Add to roadmap'}
        </Button>
      </div>
      <ConfirmDialog open={confirmDelete} title="Delete this roadmap item?" confirmLabel="Delete item" onConfirm={() => void remove()} onClose={() => setConfirmDelete(false)} busy={busy}>
        It’s removed for everyone. Feedback linked to it stays, without the link.
      </ConfirmDialog>
    </form>
  );
}
