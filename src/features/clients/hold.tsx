// "On hold": the business paused the work. One badge used everywhere, the
// banner on the client page, and the form to put a client on hold or resume.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice } from '../../components/ui.tsx';
import { ConfirmDialog } from '../../components/extras.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, ApiRequestError, errorMessage } from '../../lib/api.ts';
import { useMembers } from '../../lib/queries.ts';
import { tzOf, useMeData } from '../shell/me.tsx';
import { formatInstant, formatISO, todayIn } from '../../../shared/dates.ts';
import type { Client, ClientHold } from '../../../shared/types.ts';

export function HoldBadge({ title }: { title?: string }) {
  return (
    <span className="tag tag-xs tag-hold" title={title ?? 'The client put this work on hold'}>
      <Icon name="pause" size={12} />
      On hold
    </span>
  );
}

/** "Since Dec 14 · back Jan 5": short hold summary for cards and lists. */
export function holdLine(hold: ClientHold, tz: string) {
  const since = formatInstant(hold.since, tz, { month: 'short', day: 'numeric' });
  return hold.until ? `Since ${since} · back ${formatISO(hold.until, { month: 'short', day: 'numeric' })}` : `Since ${since}`;
}

export function HoldBanner({ client }: { client: Client }) {
  const me = useMeData();
  const tz = tzOf(me);
  const members = useMembers().data ?? [];
  const [editing, setEditing] = useState(false);
  const [resuming, setResuming] = useState(false);
  const resume = useResume(client);
  const hold = client.hold!;
  const by = members.find((m) => m.id === hold.byId)?.name;
  const overdueBack = hold.until && hold.until < todayIn(tz);

  return (
    <section className="hold-banner" aria-label={`${client.name} is on hold`}>
      <span className="hold-banner-icon" aria-hidden="true">
        <Icon name="pause" size={22} />
      </span>
      <div className="hold-banner-body">
        <p className="hold-banner-title">
          {client.name} is on hold
          {by && <span className="muted-sm"> · put on hold by {by}</span>}
        </p>
        <p className="hold-banner-meta">
          Since {formatInstant(hold.since, tz, { month: 'long', day: 'numeric', year: 'numeric' })}
          {hold.until && (
            <>
              {' · '}
              <span className={overdueBack ? 'due due-overdue' : undefined}>
                {overdueBack ? 'Expected back ' : 'Back '}
                {formatISO(hold.until, { weekday: 'short', month: 'short', day: 'numeric' })}
              </span>
            </>
          )}
        </p>
        {hold.reason && <p className="hold-banner-reason">“{hold.reason}”</p>}
        <p className="fine-print">Their projects are paused. Their tasks and follow-ups won’t show as due or overdue until work resumes.</p>
      </div>
      <div className="hold-banner-actions">
        <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button size="sm" variant="primary" icon="play" onClick={() => setResuming(true)}>
          Resume work
        </Button>
      </div>
      <HoldDialog client={client} open={editing} onClose={() => setEditing(false)} />
      <ConfirmDialog
        open={resuming}
        title={`Resume work with ${client.name}?`}
        confirmLabel="Resume work"
        tone="primary"
        onClose={() => setResuming(false)}
        onConfirm={() => void resume()}
      >
        Projects the hold paused go back to how they were, and their tasks and follow-ups count again. The team is notified.
      </ConfirmDialog>
    </section>
  );
}

export function HoldDialog({ client, open, onClose }: { client: Client; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={client.hold ? 'Edit hold' : `Put ${client.name} on hold`} size="sm">
      {open && <HoldForm client={client} onDone={onClose} />}
    </Dialog>
  );
}

function HoldForm({ client, onDone }: { client: Client; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMeData();
  const [reason, setReason] = useState(client.hold?.reason ?? '');
  const [until, setUntil] = useState(client.hold?.until ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = client.hold !== null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      await api.post(`/clients/${client.id}/hold`, { reason: reason.trim() || null, until: until || null });
      // A hold touches clients, deals, projects, tasks and the dashboard.
      void qc.invalidateQueries();
      toast({ tone: 'info', message: editing ? 'Hold updated' : `${client.name} is on hold. The team has been told.` });
      onDone();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setErrors(err.fields ?? {});
        setFormError(err.message);
      } else setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form-grid" onSubmit={submit} noValidate>
      {!editing && (
        <p className="muted-sm">
          Use this when {client.name} pauses the work. Their active projects pause, their tasks and follow-ups stop showing as due, and everyone on the team sees it’s on hold.
        </p>
      )}
      <Field label="Reason" htmlFor="hold-reason" optional error={errors.reason}>
        <textarea
          id="hold-reason"
          className="input"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={300}
          placeholder="e.g. Waiting on their new budget"
          data-autofocus
        />
      </Field>
      <Field label="Expected back" htmlFor="hold-until" optional error={errors.until} hint="We’ll show the date; work doesn’t resume by itself.">
        <input id="hold-until" type="date" className="input" value={until} min={todayIn(tzOf(me))} onChange={(e) => setUntil(e.target.value)} />
      </Field>
      {formError && <Notice tone="danger">{formError}</Notice>}
      <div className="form-actions">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" icon="pause" loading={busy}>
          {editing ? 'Save' : 'Put on hold'}
        </Button>
      </div>
    </form>
  );
}

function useResume(client: Client) {
  const qc = useQueryClient();
  const toast = useToast();
  return async () => {
    try {
      await api.post(`/clients/${client.id}/resume`, {});
      void qc.invalidateQueries();
      toast({ tone: 'success', message: `Work with ${client.name} has resumed` });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    }
  };
}
