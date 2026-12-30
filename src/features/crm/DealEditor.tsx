// Create or edit a deal. A deal can start with an existing client or a new
// lead (client + first contact) typed in the same form.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Field, Notice } from '../../components/ui.tsx';
import { useToast } from '../../components/Toast.tsx';
import { api, ApiRequestError, errorMessage } from '../../lib/api.ts';
import { newKey } from '../../lib/format.ts';
import { invalidateCrm, useClientDetail, useClients, useMembers } from '../../lib/queries.ts';
import { useUI, type DealDefaults } from '../shell/ui.tsx';
import { useMeData, useWords } from '../shell/me.tsx';
import { dealServices, dealSources, dealStages, defaultService } from '../../../shared/crm.ts';
import { centsToInput, parseMoneyToCents } from '../../../shared/money.ts';
import type { Deal, DealBilling, DealService, DealSource, DealStage } from '../../../shared/types.ts';

export function DealEditor() {
  const ui = useUI();
  const ed = ui.dealEditor;
  const w = useWords();
  return (
    <Dialog open={Boolean(ed)} onClose={ui.closeDealEditor} title={`${ed?.deal ? 'Edit' : 'New'} ${w.deal}`} size="md">
      {ed && <DealForm key={ed.deal?.id ?? 'new'} deal={ed.deal} defaults={ed.defaults} />}
    </Dialog>
  );
}

function DealForm({ deal, defaults }: { deal: Deal | null; defaults: DealDefaults }) {
  const ui = useUI();
  const me = useMeData();
  const w = useWords();
  const qc = useQueryClient();
  const toast = useToast();
  const clients = (useClients().data ?? []).filter((c) => !c.archived || c.id === deal?.clientId);
  const members = useMembers().data ?? [];
  const [clientChoice, setClientChoice] = useState(deal?.clientId ?? defaults.clientId ?? '');
  const existingClient = clientChoice && clientChoice !== '__new' ? clientChoice : '';
  const contacts = useClientDetail(existingClient, Boolean(existingClient));
  const contactList = existingClient ? (contacts.data?.contacts ?? []) : [];
  const [f, setF] = useState({
    title: deal?.title ?? '',
    newClientName: '',
    newContactName: '',
    newContactEmail: '',
    newContactPhone: '',
    contactId: deal?.contactId ?? '',
    service: deal?.service ?? (defaultService(w.kind) as DealService),
    stage: deal?.stage ?? defaults.stage ?? ('new' as DealStage),
    value: deal?.valueCents != null ? centsToInput(deal.valueCents) : '',
    billing: deal?.billing ?? ('one_time' as DealBilling),
    source: deal?.source ?? ('other' as DealSource),
    ownerId: deal ? (deal.ownerId ?? '') : me.user.id,
    nextStep: deal?.nextStep ?? '',
    followUpOn: deal?.followUpOn ?? '',
    lostReason: deal?.lostReason ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(newKey);
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!f.title.trim()) errs.title = w.app ? 'Say what this is about, for example “Beta tester”.' : 'Name the deal, for example “New website”.';
    if (!deal && !clientChoice) errs.clientId = `Choose a ${w.client}, or add someone new.`;
    if (clientChoice === '__new' && !f.newClientName.trim()) errs.newClientName = w.app ? 'Enter their name.' : 'Enter the business name.';
    const valueCents = f.value.trim() ? parseMoneyToCents(f.value) : null;
    if (f.value.trim() && valueCents === null) errs.value = 'Enter an amount like 1500 or 99.50.';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setFormError(null);
    const common = {
      title: f.title.trim(),
      service: f.service,
      stage: f.stage,
      valueCents,
      billing: f.billing,
      source: f.source,
      ownerId: f.ownerId || null,
      nextStep: f.nextStep.trim() || null,
      followUpOn: f.followUpOn || null,
      lostReason: f.stage === 'lost' ? f.lostReason.trim() || null : null,
    };
    try {
      if (deal) {
        await api.patch(`/deals/${deal.id}`, { version: deal.version, changes: { ...common, contactId: f.contactId || null } });
        toast({ tone: 'success', message: `${w.Deal} saved` });
      } else {
        const body =
          clientChoice === '__new'
            ? { ...common, newClientName: f.newClientName.trim(), newContactName: f.newContactName, newContactEmail: f.newContactEmail, newContactPhone: f.newContactPhone }
            : { ...common, clientId: clientChoice, contactId: f.contactId || null };
        const res = await api.post<{ deal: Deal }>('/deals', { ...body, idempotencyKey: key });
        toast({ tone: 'success', message: `Added ${res.deal.title}`, action: { label: 'Open', onClick: () => ui.openDeal(res.deal.id) } });
      }
      invalidateCrm(qc);
      ui.closeDealEditor();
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
      <Field label={w.app ? 'What’s this about?' : 'Deal'} htmlFor="dl-title" error={errors.title} hint={w.app ? 'e.g. “Beta tester”, “Gym partnership” or “Seed round”.' : 'What they’d be buying, e.g. “Website redesign” or “Receptionist plan”.'}>
        <input id="dl-title" className="input" value={f.title} onChange={up('title')} maxLength={160} data-autofocus />
      </Field>

      {deal ? (
        <Field label={w.Client} htmlFor="dl-client-ro">
          <input id="dl-client-ro" className="input" value={deal.clientName} readOnly />
        </Field>
      ) : (
        <Field label={w.Client} htmlFor="dl-client" error={errors.clientId}>
          <select id="dl-client" className="select" value={clientChoice} onChange={(e) => setClientChoice(e.target.value)}>
            <option value="">Choose a {w.client}…</option>
            <option value="__new">{w.app ? '+ Someone new' : '+ New lead'}</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.status === 'lead' ? ' (lead)' : ''}
              </option>
            ))}
          </select>
        </Field>
      )}

      {clientChoice === '__new' && !deal && (
        <fieldset className="subform">
          <legend className="sr-only">{w.app ? 'Someone new' : 'New lead'}</legend>
          <Field label={w.app ? 'Name' : 'Business name'} htmlFor="dl-newclient" hint={w.app ? 'A person, or a gym or business.' : undefined} error={errors.newClientName}>
            <input id="dl-newclient" className="input" value={f.newClientName} onChange={up('newClientName')} maxLength={120} />
          </Field>
          <div className="form-row">
            <Field label={w.app ? 'Contact person' : 'Contact name'} htmlFor="dl-cname" optional>
              <input id="dl-cname" className="input" value={f.newContactName} onChange={up('newContactName')} maxLength={120} />
            </Field>
            <Field label="Phone" htmlFor="dl-cphone" optional error={errors.newContactPhone}>
              <input id="dl-cphone" type="tel" className="input" value={f.newContactPhone} onChange={up('newContactPhone')} maxLength={40} />
            </Field>
          </div>
          <Field label="Email" htmlFor="dl-cemail" optional error={errors.newContactEmail}>
            <input id="dl-cemail" type="email" className="input" value={f.newContactEmail} onChange={up('newContactEmail')} />
          </Field>
        </fieldset>
      )}

      {existingClient && contactList.length > 0 && (
        <Field label="Contact" htmlFor="dl-contact" optional error={errors.contactId}>
          <select id="dl-contact" className="select" value={f.contactId} onChange={up('contactId')}>
            <option value="">No one in particular</option>
            {contactList.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
                {k.role ? ` · ${k.role}` : ''}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="form-row">
        <Field label={w.app ? 'They’re a' : 'Service'} htmlFor="dl-service">
          <select id="dl-service" className="select" value={f.service} onChange={up('service')}>
            {dealServices(w.kind).map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Stage" htmlFor="dl-stage">
          <select id="dl-stage" className="select" value={f.stage} onChange={up('stage')}>
            {dealStages(w.kind).map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="form-row">
        <Field label="Value" htmlFor="dl-value" optional error={errors.value ?? errors.valueCents} hint={w.app ? 'If money is involved, in dollars.' : 'Your quote, in dollars.'}>
          <input id="dl-value" className="input mono-num" inputMode="decimal" value={f.value} onChange={up('value')} placeholder="0" />
        </Field>
        <Field label="Billed" htmlFor="dl-billing">
          <select id="dl-billing" className="select" value={f.billing} onChange={up('billing')}>
            <option value="one_time">One time</option>
            <option value="monthly">Monthly</option>
          </select>
        </Field>
      </div>

      <div className="form-row">
        <Field label="Owner" htmlFor="dl-owner" optional error={errors.ownerId}>
          <select id="dl-owner" className="select" value={f.ownerId} onChange={up('ownerId')}>
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Came from" htmlFor="dl-source">
          <select id="dl-source" className="select" value={f.source} onChange={up('source')}>
            {dealSources(w.kind).map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="form-row">
        <Field label="Next step" htmlFor="dl-next" optional>
          <input id="dl-next" className="input" value={f.nextStep} onChange={up('nextStep')} maxLength={300} placeholder={w.app ? 'e.g. Send the test link' : 'e.g. Send the audit'} />
        </Field>
        <Field label="Follow up on" htmlFor="dl-follow" optional error={errors.followUpOn}>
          <input id="dl-follow" type="date" className="input" value={f.followUpOn} onChange={up('followUpOn')} />
        </Field>
      </div>

      {f.stage === 'lost' && (
        <Field label={w.app ? 'Why not now' : 'Why it was lost'} htmlFor="dl-lost" optional>
          <input id="dl-lost" className="input" value={f.lostReason} onChange={up('lostReason')} maxLength={500} placeholder={w.app ? 'e.g. Only trains outdoors' : 'e.g. Went with a cheaper option'} />
        </Field>
      )}

      {formError && <Notice tone="danger">{formError}</Notice>}
      <div className="form-actions">
        <Button variant="ghost" onClick={ui.closeDealEditor}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          {deal ? `Save ${w.deal}` : `Add ${w.deal}`}
        </Button>
      </div>
    </form>
  );
}
