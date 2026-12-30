// A deal's side panel: stage, details, and its call/email log. Opened from
// anywhere with ?deal=<id>, so links from Lume and teammates land here.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../components/Dialog.tsx';
import { Avatar, Button, EmptyState, Menu, Notice, Skeleton } from '../../components/ui.tsx';
import { ConfirmDialog } from '../../components/extras.tsx';
import { useMemberLookup } from '../../components/AddedBy.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { invalidateCrm, useClientDetail, useDeal } from '../../lib/queries.ts';
import { useUI } from '../shell/ui.tsx';
import { can, tzOf, useMeData, useWords } from '../shell/me.tsx';
import { LogForm, LogList } from './InteractionLog.tsx';
import { dealValue, followUpInfo, StagePill } from './crmUi.tsx';
import { dealStages, isClosedStage, serviceLabel, sourceLabel, stageLabel } from '../../../shared/crm.ts';
import { formatInstant, formatISO, todayIn } from '../../../shared/dates.ts';
import type { Deal, DealStage, Interaction } from '../../../shared/types.ts';

export function DealPanel() {
  const ui = useUI();
  const q = useDeal(ui.dealId);
  const w = useWords();
  const d = q.data;
  return (
    <Dialog
      open={Boolean(ui.dealId)}
      onClose={ui.closeDeal}
      variant="panel"
      size="lg"
      eyebrow={d ? <Link to={`/app/clients/${d.clientId}`}>{d.clientName}</Link> : w.Deal}
      title={d?.title ?? (q.isError ? `${w.Deal} not found` : 'Loading…')}
    >
      {q.isPending && ui.dealId && <Skeleton h={160} />}
      {q.isError && (
        <EmptyState icon="pipeline" title={`This ${w.deal} isn’t available`}>
          {errorMessage(q.error)}
        </EmptyState>
      )}
      {d && <DealBody deal={d} />}
    </Dialog>
  );
}

function DealBody({ deal: d }: { deal: Deal & { interactions: Interaction[] } }) {
  const w = useWords();
  const stages = dealStages(w.kind);
  const me = useMeData();
  const ui = useUI();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const lookup = useMemberLookup();
  const tz = tzOf(me);
  const today = todayIn(tz);
  const client = useClientDetail(d.clientId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const owner = lookup(d.ownerId);
  const fu = followUpInfo(d.followUpOn, today, isClosedStage(d.stage) || d.clientOnHold);
  const hold = client.data?.hold ?? null;

  const setStage = async (stage: DealStage) => {
    if (stage === d.stage) return;
    try {
      await api.patch(`/deals/${d.id}`, { version: d.version, changes: { stage } });
      invalidateCrm(qc);
      toast({ tone: stage === 'won' ? 'success' : 'info', message: stage === 'won' && !w.app ? `Won ${d.title}` : `Moved to ${stageLabel(stage, w.kind)}` });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
      invalidateCrm(qc);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/deals/${d.id}`);
      invalidateCrm(qc);
      ui.closeDeal();
      toast({ tone: 'info', message: `Deleted ${d.title}` });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  return (
    <div className="deal-panel">
      {d.clientOnHold && (
        <Notice tone="warning">
          <strong>{d.clientName} is on hold.</strong> {hold?.reason ? `“${hold.reason}”. ` : ''}No follow-ups until work resumes{hold?.until ? `, expected ${formatISO(hold.until, { month: 'short', day: 'numeric' })}` : ''}.
        </Notice>
      )}
      <div className="deal-panel-top">
        <StagePill stage={d.stage} />
        {!(w.app && d.valueCents === null) && <span className="deal-value mono-num">{dealValue(d)}</span>}
        <div className="row-gap deal-panel-actions">
          <Button size="sm" variant="secondary" icon="edit" onClick={() => ui.openDealEditor(d)}>
            Edit
          </Button>
          <Menu
            label={`${w.Deal} actions`}
            items={[
              ...(d.stage === 'won' && !w.app ? [{ label: 'Start a project', icon: 'projects' as const, onSelect: () => ui.openProjectEditor(null, { name: d.title, clientId: d.clientId }) }] : []),
              { label: `Open ${w.client}`, icon: 'clients' as const, onSelect: () => navigate(`/app/clients/${d.clientId}`) },
              ...(can(me, 'deals.delete') ? [{ label: `Delete ${w.deal}`, icon: 'trash' as const, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
            ]}
          />
        </div>
      </div>

      <ol className="deal-steps" aria-label="Stage">
        {stages.map((s) => (
          <li key={s.value}>
            <button type="button" className={`deal-step st-${s.value} ${d.stage === s.value ? 'is-now' : ''}`} aria-current={d.stage === s.value ? 'step' : undefined} title={s.summary} onClick={() => void setStage(s.value)}>
              {s.label}
            </button>
          </li>
        ))}
      </ol>
      <p className="muted-sm">{stages.find((s) => s.value === d.stage)?.summary}</p>

      {d.stage === 'won' && !w.app && (
        <div className="deal-won">
          <Icon name="checkFilled" size={18} />
          <span>
            Signed{d.closedAt ? ` ${formatInstant(d.closedAt, tz, { month: 'short', day: 'numeric' })}` : ''}.{' '}
            {d.projectId ? 'The project for this work is set up.' : 'Set up the work as a project with starter tasks.'}
          </span>
          {d.projectId ? (
            <Link className="btn btn-secondary btn-sm" to={`/app/projects/${d.projectId}`} onClick={() => ui.closeDeal()}>
              Open project
            </Link>
          ) : (
            <Button size="sm" variant="primary" icon="projects" onClick={() => ui.openProjectEditor(null, { name: d.title, clientId: d.clientId, dealId: d.id })}>
              Start project
            </Button>
          )}
        </div>
      )}

      <dl className="details deal-details">
        <dt>{w.app ? 'They’re a' : 'Service'}</dt>
        <dd>{serviceLabel(d.service)}</dd>
        <dt>Owner</dt>
        <dd>
          {owner ? (
            <span className="row-gap">
              <Avatar member={owner} size={20} /> {owner.name}
            </span>
          ) : (
            'Unassigned'
          )}
        </dd>
        <dt>Contact</dt>
        <dd>{d.contactName ?? '—'}</dd>
        <dt>Came from</dt>
        <dd>{sourceLabel(d.source)}</dd>
        <dt>Next step</dt>
        <dd>{d.nextStep ?? <span className="muted-sm">Not set</span>}</dd>
        {!isClosedStage(d.stage) && (
          <>
            <dt>Follow-up</dt>
            <dd>
              <span className={`due due-${fu.tone === 'later' ? 'none' : fu.tone}`}>{fu.text}</span>
            </dd>
          </>
        )}
        {d.stage === 'lost' && (
          <>
            <dt>{w.app ? 'Why not now' : 'Why lost'}</dt>
            <dd>{d.lostReason ?? <span className="muted-sm">Not recorded</span>}</dd>
          </>
        )}
      </dl>

      <section className="deal-log" aria-labelledby="deal-log-title">
        <h3 className="card-title" id="deal-log-title">
          <Icon name="chat" size={17} /> Log
        </h3>
        <LogForm clientId={d.clientId} dealId={d.id} contacts={client.data?.contacts ?? []} currentFollowUp={isClosedStage(d.stage) ? null : d.followUpOn} />
        <LogList items={d.interactions} showDeal={false} emptyText="Log each call, email or text with this lead so the follow-up never slips." />
      </section>

      <ConfirmDialog open={confirmDelete} title={`Delete ${d.title}?`} confirmLabel={`Delete ${w.deal}`} busy={busy} onClose={() => setConfirmDelete(false)} onConfirm={() => void remove()}>
        {w.app ? 'It’s removed for everyone. Log entries stay with the person. To keep the record, move it to “Not now” instead.' : 'The deal is removed for everyone. Its log entries stay on the client. To keep the record, mark it lost instead.'}
      </ConfirmDialog>
    </div>
  );
}
