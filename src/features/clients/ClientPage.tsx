// One client, everything about them: contacts, deals, projects and the log
// of every call, email, text and meeting.
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Checkbox, EmptyState, Field, Menu, Notice, Skeleton } from '../../components/ui.tsx';
import { ConfirmDialog } from '../../components/extras.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, ApiRequestError, errorMessage } from '../../lib/api.ts';
import { invalidateCrm, useClientDetail, useFeedback, useProjects } from '../../lib/queries.ts';
import { useUI } from '../shell/ui.tsx';
import { tzOf, useMeData, useWords } from '../shell/me.tsx';
import { FeedbackCard } from '../roadmap/roadmapUi.tsx';
import { ClientForm, STATUS_LABEL } from './ClientsPage.tsx';
import { HoldBadge, HoldBanner, HoldDialog } from './hold.tsx';
import { LogForm, LogList } from '../crm/InteractionLog.tsx';
import { dealValue, followUpInfo, StagePill } from '../crm/crmUi.tsx';
import { isClosedStage, serviceLabel } from '../../../shared/crm.ts';
import { todayIn } from '../../../shared/dates.ts';
import type { Contact } from '../../../shared/types.ts';
import { setPageTitle } from '../../lib/workspace.ts';

export function ClientPage() {
  const { id = '' } = useParams();
  const me = useMeData();
  const ui = useUI();
  const today = todayIn(tzOf(me));
  const q = useClientDetail(id);
  const w = useWords();
  const projects = (useProjects(undefined, !w.app).data ?? []).filter((p) => p.clientId === id);
  const said = (useFeedback(w.app).data ?? []).filter((b) => b.clientId === id);
  const [editing, setEditing] = useState(false);
  const [contact, setContact] = useState<Contact | null | 'new'>(null);
  const [holding, setHolding] = useState(false);

  useEffect(() => {
    if (q.data) setPageTitle(q.data.name);
  }, [q.data]);

  if (q.isPending)
    return (
      <div className="page">
        <Skeleton h={40} w="50%" />
        <Skeleton h={160} />
      </div>
    );
  if (q.isError)
    return (
      <div className="page">
        <EmptyState icon="clients" title={`${w.Client} not found`} action={<Link to="/app/clients" className="btn btn-secondary btn-md">All {w.clients}</Link>}>
          {errorMessage(q.error)}
        </EmptyState>
      </div>
    );
  const c = q.data;
  const openDeals = c.deals.filter((d) => !isClosedStage(d.stage));
  const closedDeals = c.deals.filter((d) => isClosedStage(d.stage));
  const site = c.website ? (/^https?:\/\//.test(c.website) ? c.website : `https://${c.website}`) : null;

  return (
    <div className="page">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to="/app/clients">{w.Clients}</Link>
        <Icon name="right" size={14} />
        <span aria-current="page">{c.name}</span>
      </nav>
      <header className="page-header">
        <div className="page-header-text">
          <p className="mono-label">{c.archived ? 'Archived' : c.hold ? 'On hold' : STATUS_LABEL[c.status]}</p>
          <h1 className="page-title">{c.name}</h1>
          {site && (
            <p className="page-subtitle">
              <a href={site} target="_blank" rel="noreferrer noopener">
                {c.website!.replace(/^https?:\/\//, '')}
              </a>
            </p>
          )}
        </div>
        <div className="page-actions">
          {!w.app && !c.hold && !c.archived && (
            <Button variant="ghost" icon="pause" onClick={() => setHolding(true)}>
              Put on hold
            </Button>
          )}
          <Button variant="secondary" icon="edit" onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button variant="primary" icon="plus" onClick={() => ui.openDealEditor(null, { clientId: c.id })}>
            New {w.deal}
          </Button>
        </div>
      </header>

      {c.hold && <HoldBanner client={c} />}

      <div className="project-layout">
        <div className="stack-lg">
          <section className="card" aria-labelledby="cl-deals">
            <div className="card-header">
              <h2 className="card-title" id="cl-deals">
                <Icon name={w.app ? 'pipeline' : 'dollar'} size={18} /> {w.Deals}
                <span className="muted-sm">{openDeals.length} open</span>
              </h2>
            </div>
            <div className="card-body list-flush">
              {c.deals.length === 0 ? (
                <EmptyState icon={w.app ? 'pipeline' : 'dollar'} title={`No ${w.deals} yet`} action={<Button size="sm" variant="secondary" icon="plus" onClick={() => ui.openDealEditor(null, { clientId: c.id })}>Add a {w.deal}</Button>}>
                  {w.app ? `Track where ${c.name} is, from interested to paying.` : `Track what you’ve offered ${c.name} and where it stands.`}
                </EmptyState>
              ) : (
                <ul className="deal-rows">
                  {[...openDeals, ...closedDeals].map((d) => {
                    const fu = followUpInfo(d.followUpOn, today, isClosedStage(d.stage) || d.clientOnHold);
                    return (
                      <li key={d.id}>
                        <button type="button" className="deal-row" onClick={() => ui.openDeal(d.id)}>
                          <span className="deal-row-main">
                            <span className="deal-row-title">{d.title}</span>
                            <span className="muted-sm">
                              {serviceLabel(d.service)}
                              {fu.text && (
                                <>
                                  {' · '}
                                  <span className={`due due-${fu.tone === 'later' ? 'none' : fu.tone}`}>{fu.text}</span>
                                </>
                              )}
                            </span>
                          </span>
                          <span className="mono-num">{dealValue(d, w.app ? '' : '—')}</span>
                          <StagePill stage={d.stage} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          {w.app && (
            <section className="card" aria-labelledby="cl-said">
              <div className="card-header">
                <h2 className="card-title" id="cl-said">
                  <Icon name="feedback" size={18} /> What they said
                  <span className="muted-sm">{said.length}</span>
                </h2>
                <Button size="sm" variant="ghost" icon="plus" onClick={() => ui.openFeedback(null, { clientId: c.id })}>
                  Feedback
                </Button>
              </div>
              <div className="card-body">
                {said.length === 0 ? (
                  <p className="muted-sm">No feedback from {c.name} yet.</p>
                ) : (
                  <ul className="note-grid is-compact">
                    {said.map((b) => (
                      <li key={b.id}>
                        <FeedbackCard item={b} showPerson={false} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          <section className="card" aria-labelledby="cl-log">
            <div className="card-header">
              <h2 className="card-title" id="cl-log">
                <Icon name="chat" size={18} /> Log
              </h2>
            </div>
            <div className="card-body stack">
              <LogForm clientId={c.id} deals={c.deals} contacts={c.contacts} />
              <LogList items={c.interactions} />
            </div>
          </section>
        </div>

        <aside className="stack-lg">
          <section className="card" aria-labelledby="cl-contacts">
            <div className="card-header">
              <h2 className="card-title" id="cl-contacts">
                <Icon name="people" size={18} /> Contacts
              </h2>
              <Button size="sm" variant="ghost" icon="plus" onClick={() => setContact('new')}>
                Add
              </Button>
            </div>
            <div className="card-body">
              {c.contacts.length === 0 ? (
                <p className="muted-sm">No contacts yet. Add the person you talk to.</p>
              ) : (
                <ul className="contact-list">
                  {c.contacts.map((k) => (
                    <li key={k.id} className="contact-item">
                      <div className="contact-main">
                        <span className="contact-name">
                          {k.name}
                          {k.isPrimary && <span className="tag tag-xs tag-violet">Primary</span>}
                        </span>
                        {k.role && <span className="muted-sm">{k.role}</span>}
                        {k.email && (
                          <a className="muted-sm" href={`mailto:${k.email}`}>
                            {k.email}
                          </a>
                        )}
                        {k.phone && (
                          <a className="muted-sm" href={`tel:${k.phone.replace(/[^\d+]/g, '')}`}>
                            {k.phone}
                          </a>
                        )}
                      </div>
                      <Menu label={`Actions for ${k.name}`} items={[{ label: 'Edit', icon: 'edit', onSelect: () => setContact(k) }]} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {!w.app && <section className="card" aria-labelledby="cl-projects">
            <div className="card-header">
              <h2 className="card-title" id="cl-projects">
                <Icon name="projects" size={18} /> Projects
              </h2>
              <Button size="sm" variant="ghost" icon="plus" onClick={() => ui.openProjectEditor(null, { clientId: c.id })}>
                Project
              </Button>
            </div>
            <div className="card-body">
              {projects.length === 0 ? (
                <p className="muted-sm">No projects yet. Start one when a deal is won.</p>
              ) : (
                <ul className="mini-list">
                  {projects.map((p) => (
                    <li key={p.id}>
                      <Link className="mini-item mini-2" to={`/app/projects/${p.id}`}>
                        <span className="mini-title">
                          {p.name} {p.status === 'on_hold' && <HoldBadge title="Project paused" />}
                        </span>
                        <span className="muted-sm">
                          {p.taskCounts.done}/{p.taskCounts.total} tasks
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>}

          {c.notes && (
            <section className="card" aria-labelledby="cl-notes">
              <div className="card-header">
                <h2 className="card-title" id="cl-notes">
                  <Icon name="note" size={18} /> Notes
                </h2>
              </div>
              <p className="project-desc">{c.notes}</p>
            </section>
          )}
        </aside>
      </div>

      {!w.app && <HoldDialog client={c} open={holding} onClose={() => setHolding(false)} />}
      <Dialog open={editing} onClose={() => setEditing(false)} title={`Edit ${w.client}`} size="md">
        {editing && <ClientForm client={c} onDone={() => setEditing(false)} />}
      </Dialog>
      <Dialog open={contact !== null} onClose={() => setContact(null)} title={contact === 'new' ? 'New contact' : 'Contact'} size="sm">
        {contact !== null && <ContactForm clientId={c.id} contact={contact === 'new' ? null : contact} isFirst={c.contacts.length === 0} onDone={() => setContact(null)} />}
      </Dialog>
    </div>
  );
}

function ContactForm({ clientId, contact, isFirst, onDone }: { clientId: string; contact: Contact | null; isFirst: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ name: contact?.name ?? '', email: contact?.email ?? '', phone: contact?.phone ?? '', role: contact?.role ?? '' });
  const [primary, setPrimary] = useState(contact?.isPrimary ?? isFirst);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.name.trim()) return setErrors({ name: 'Enter their name.' });
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const body = { ...f, ...(contact?.isPrimary ? {} : { isPrimary: primary }) };
      if (contact) await api.patch(`/contacts/${contact.id}`, body);
      else await api.post(`/clients/${clientId}/contacts`, body);
      invalidateCrm(qc);
      toast({ tone: 'success', message: contact ? 'Contact saved' : `Added ${f.name.trim()}` });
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
  const remove = async () => {
    try {
      await api.del(`/contacts/${contact!.id}`);
      invalidateCrm(qc);
      toast({ tone: 'info', message: `Removed ${contact!.name}` });
      onDone();
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    }
  };

  return (
    <form className="form-grid" onSubmit={submit} noValidate>
      <div className="form-row">
        <Field label="Name" htmlFor="ct-name" error={errors.name}>
          <input id="ct-name" className="input" value={f.name} onChange={up('name')} maxLength={120} data-autofocus />
        </Field>
        <Field label="Role" htmlFor="ct-role" optional>
          <input id="ct-role" className="input" value={f.role} onChange={up('role')} maxLength={80} placeholder="e.g. Owner" />
        </Field>
      </div>
      <div className="form-row">
        <Field label="Email" htmlFor="ct-email" optional error={errors.email}>
          <input id="ct-email" type="email" className="input" value={f.email} onChange={up('email')} />
        </Field>
        <Field label="Phone" htmlFor="ct-phone" optional error={errors.phone}>
          <input id="ct-phone" type="tel" className="input" value={f.phone} onChange={up('phone')} maxLength={40} />
        </Field>
      </div>
      {contact?.isPrimary ? (
        <p className="fine-print">This is the primary contact. To change that, make someone else primary.</p>
      ) : (
        <Checkbox checked={primary} onChange={setPrimary} label="Primary contact" />
      )}
      {formError && <Notice tone="danger">{formError}</Notice>}
      <div className="form-actions">
        {contact && (
          <Button variant="ghost" icon="trash" className="form-actions-start" onClick={() => setConfirmDelete(true)}>
            Remove
          </Button>
        )}
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          {contact ? 'Save contact' : 'Add contact'}
        </Button>
      </div>
      <ConfirmDialog open={confirmDelete} title={`Remove ${contact?.name}?`} confirmLabel="Remove contact" onClose={() => setConfirmDelete(false)} onConfirm={() => void remove()}>
        Their past log entries stay, without the name attached.
      </ConfirmDialog>
    </form>
  );
}
