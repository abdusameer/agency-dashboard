// Record what someone said about the app, who said it, and what it led to.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Field, Notice } from '../../components/ui.tsx';
import { ConfirmDialog } from '../../components/extras.tsx';
import { AddedBy } from '../../components/AddedBy.tsx';
import { useToast } from '../../components/Toast.tsx';
import { ApiRequestError, api, errorMessage } from '../../lib/api.ts';
import { invalidateRoadmap, useClients, useFeatures } from '../../lib/queries.ts';
import { newKey } from '../../lib/format.ts';
import { useUI, type FeedbackDefaults } from '../shell/ui.tsx';
import { can, useMeData } from '../shell/me.tsx';
import { FEEDBACK_KINDS, FEEDBACK_STATUSES, featureStageLabel } from '../../../shared/roadmap.ts';
import type { Feedback, FeedbackKind, FeedbackStatus } from '../../../shared/types.ts';

export function FeedbackEditor() {
  const ui = useUI();
  const ed = ui.feedbackEditor;
  return (
    <Dialog open={Boolean(ed)} onClose={ui.closeFeedback} title={ed?.item ? 'Feedback' : 'New feedback'} size="md" initialFocus="#fb-body">
      {ed && <FeedbackForm key={ed.item?.id ?? 'new'} item={ed.item} defaults={ed.defaults} />}
    </Dialog>
  );
}

const fieldsOf = (b: Feedback | null, d: FeedbackDefaults) => ({
  body: b?.body ?? '',
  kind: b?.kind ?? ('idea' as FeedbackKind),
  status: b?.status ?? ('new' as FeedbackStatus),
  clientId: b?.clientId ?? d.clientId ?? '',
  featureId: b?.featureId ?? d.featureId ?? '',
});
type Fields = ReturnType<typeof fieldsOf>;
const toBody = (f: Partial<Fields>) => ({
  ...f,
  ...(f.clientId === undefined ? {} : { clientId: f.clientId || null }),
  ...(f.featureId === undefined ? {} : { featureId: f.featureId || null }),
});

function FeedbackForm({ item, defaults }: { item: Feedback | null; defaults: FeedbackDefaults }) {
  const me = useMeData();
  const ui = useUI();
  const qc = useQueryClient();
  const toast = useToast();
  const [base, setBase] = useState(item);
  const people = (useClients().data ?? []).filter((c) => !c.archived || c.id === base?.clientId);
  const features = useFeatures().data ?? [];
  const [f, setF] = useState<Fields>(() => fieldsOf(item, defaults));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [key] = useState(newKey);
  const up = (k: keyof Fields) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }) as Fields);
  const canDelete = base && (base.createdBy === me.user.id || can(me, 'tasks.deleteAny'));

  const save = async (e: FormEvent | null, version = base?.version) => {
    e?.preventDefault();
    if (!f.body.trim()) return setErrors({ body: 'Write what they said.' });
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      if (base) {
        const was = fieldsOf(base, {});
        const changes = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== was[k as keyof Fields])) as Partial<Fields>;
        if (Object.keys(changes).length) await api.patch(`/feedback/${base.id}`, { version, changes: toBody(changes) });
      } else await api.post('/feedback', { ...toBody(f), idempotencyKey: key });
      invalidateRoadmap(qc);
      ui.closeFeedback();
      toast({ tone: 'success', message: base ? 'Feedback saved' : 'Feedback added' });
    } catch (err) {
      if (base && err instanceof ApiRequestError && err.code === 'conflict') {
        const all = await api.get<Feedback[]>('/feedback').catch(() => []);
        setConflict(all.find((x) => x.id === base.id) ?? null);
      } else {
        if (err instanceof ApiRequestError) setErrors(err.fields ?? {});
        setFormError(errorMessage(err));
      }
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
      await api.del(`/feedback/${base.id}`);
      invalidateRoadmap(qc);
      setConfirmDelete(false);
      ui.closeFeedback();
      toast({ tone: 'info', message: 'Feedback deleted' });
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
      <Field label="What did they say?" htmlFor="fb-body" error={errors.body}>
        <textarea id="fb-body" className="textarea" rows={4} value={f.body} onChange={up('body')} maxLength={4000} placeholder="Their own words are best." />
      </Field>
      <div className="form-row">
        <Field label="Type" htmlFor="fb-kind">
          <select id="fb-kind" className="select" value={f.kind} onChange={up('kind')}>
            {FEEDBACK_KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Status" htmlFor="fb-status">
          <select id="fb-status" className="select" value={f.status} onChange={up('status')}>
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="form-row">
        <Field label="Who said it" htmlFor="fb-client" optional error={errors.clientId}>
          <select id="fb-client" className="select" value={f.clientId} onChange={up('clientId')}>
            <option value="">Not recorded</option>
            {people.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Roadmap item" htmlFor="fb-feature" optional error={errors.featureId}>
          <select id="fb-feature" className="select" value={f.featureId} onChange={up('featureId')}>
            <option value="">Not linked</option>
            {features.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title} ({featureStageLabel(x.stage)})
              </option>
            ))}
          </select>
        </Field>
      </div>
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
        <Button variant="ghost" onClick={ui.closeFeedback}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy && !conflict}>
          {base ? 'Save feedback' : 'Add feedback'}
        </Button>
      </div>
      <ConfirmDialog open={confirmDelete} title="Delete this feedback?" confirmLabel="Delete feedback" onConfirm={() => void remove()} onClose={() => setConfirmDelete(false)} busy={busy}>
        It will be removed for everyone in the workspace. This can’t be undone.
      </ConfirmDialog>
    </form>
  );
}
