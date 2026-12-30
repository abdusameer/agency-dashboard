// The log of calls, emails, texts, meetings and notes with a client.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, EmptyState, IconButton, Notice } from '../../components/ui.tsx';
import { useMemberLookup } from '../../components/AddedBy.tsx';
import { useToast } from '../../components/Toast.tsx';
import { api, ApiRequestError, errorMessage } from '../../lib/api.ts';
import { invalidateCrm } from '../../lib/queries.ts';
import { firstName } from '../../lib/format.ts';
import { can, tzOf, useMeData, useWords } from '../shell/me.tsx';
import { INTERACTION_KINDS, kindLabel } from '../../../shared/crm.ts';
import { formatISO, formatInstant } from '../../../shared/dates.ts';
import type { Contact, Deal, Interaction, InteractionKind } from '../../../shared/types.ts';

export function LogForm({
  clientId,
  deals = [],
  contacts = [],
  dealId: fixedDeal,
  currentFollowUp,
  onLogged,
}: {
  clientId: string;
  deals?: Pick<Deal, 'id' | 'title' | 'stage'>[];
  contacts?: Contact[];
  /** Log against this deal (from the deal panel); otherwise a deal can be chosen. */
  dealId?: string;
  currentFollowUp?: string | null;
  onLogged?: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const w = useWords();
  const [kind, setKind] = useState<InteractionKind>(w.app ? 'text' : 'call');
  const [summary, setSummary] = useState('');
  const [dealId, setDealId] = useState(fixedDeal ?? '');
  const [contactId, setContactId] = useState('');
  const [followUpOn, setFollowUpOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const openDeals = deals.filter((d) => d.stage !== 'won' && d.stage !== 'lost');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!summary.trim()) return setError(`Say what happened, e.g. “${w.app ? 'Sent them the test link' : 'Left a voicemail about the audit'}”.`);
    setBusy(true);
    setError(null);
    try {
      await api.post('/interactions', {
        clientId,
        dealId: dealId || null,
        contactId: contactId || null,
        kind,
        summary: summary.trim(),
        ...(dealId && followUpOn ? { followUpOn } : {}),
      });
      setSummary('');
      setFollowUpOn('');
      invalidateCrm(qc);
      toast({ tone: 'success', message: `${kindLabel(kind)} logged` });
      onLogged?.();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="log-form" onSubmit={submit} noValidate>
      <div className="log-kinds" role="radiogroup" aria-label="What kind of contact">
        {INTERACTION_KINDS.map((k) => (
          <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} className={`chip-btn ${kind === k.value ? 'is-on' : ''}`} onClick={() => setKind(k.value)}>
            {k.label}
          </button>
        ))}
      </div>
      <label className="sr-only" htmlFor={`log-summary-${clientId}`}>
        What happened
      </label>
      <textarea
        id={`log-summary-${clientId}`}
        className="textarea"
        rows={2}
        maxLength={4000}
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        placeholder={kind === 'note' ? 'Write a note…' : `What happened on the ${kindLabel(kind).toLowerCase()}?`}
      />
      <div className="log-row">
        {!fixedDeal && openDeals.length > 0 && (
          <select className="select select-sm" aria-label={w.Deal} value={dealId} onChange={(e) => setDealId(e.target.value)}>
            <option value="">No {w.deal}</option>
            {openDeals.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        )}
        {contacts.length > 0 && (
          <select className="select select-sm" aria-label="With" value={contactId} onChange={(e) => setContactId(e.target.value)}>
            <option value="">With…</option>
            {contacts.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        )}
        {dealId && (
          <label className="log-follow">
            <span className="muted-sm">Follow up</span>
            <input type="date" className="input input-sm" aria-label="Next follow-up date" value={followUpOn} onChange={(e) => setFollowUpOn(e.target.value)} />
            {currentFollowUp && !followUpOn && <span className="muted-sm">now {formatISO(currentFollowUp, { month: 'short', day: 'numeric' })}</span>}
          </label>
        )}
        <Button type="submit" size="sm" variant="primary" loading={busy} className="log-submit">
          Log it
        </Button>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
    </form>
  );
}

export function LogList({ items, showClient = false, showDeal = true, emptyText }: { items: Interaction[]; showClient?: boolean; showDeal?: boolean; emptyText?: string }) {
  const me = useMeData();
  const tz = tzOf(me);
  const qc = useQueryClient();
  const toast = useToast();
  const lookup = useMemberLookup();
  const remove = async (i: Interaction) => {
    try {
      await api.del(`/interactions/${i.id}`);
      invalidateCrm(qc);
      toast({ tone: 'info', message: 'Log entry deleted' });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    }
  };
  if (items.length === 0)
    return (
      <EmptyState icon="chat" title="Nothing logged yet">
        {emptyText ?? 'Log calls, emails, texts and meetings here so both of you know where things stand.'}
      </EmptyState>
    );
  return (
    <ol className="log-list">
      {items.map((i) => {
        const who = lookup(i.createdBy);
        const mayDelete = i.createdBy === me.user.id || can(me, 'crm.deleteAnyInteraction');
        return (
          <li key={i.id} className={`log-item k-${i.kind}`}>
            <div className="log-head">
              <span className={`log-kind k-${i.kind}`}>{kindLabel(i.kind)}</span>
              <span className="muted-sm">
                {who ? firstName(who.name) : 'Someone'}
                {i.contactName && ` with ${i.contactName}`}
                {showClient && ` · ${i.clientName}`}
                {showDeal && i.dealTitle && ` · ${i.dealTitle}`}
              </span>
              <time className="muted-sm log-time" dateTime={i.occurredAt}>
                {formatInstant(i.occurredAt, tz, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </time>
              {mayDelete && <IconButton icon="trash" size="sm" label="Delete log entry" onClick={() => void remove(i)} />}
            </div>
            <p className="log-summary">{i.summary}</p>
          </li>
        );
      })}
    </ol>
  );
}

