// Small pieces shared by the pipeline, deal panel and client pages.
import { formatCents } from '../../../shared/money.ts';
import { dateInZone, diffDays, formatISO } from '../../../shared/dates.ts';
import { stageLabel } from '../../../shared/crm.ts';
import type { Deal, DealStage, WorkspaceKind } from '../../../shared/types.ts';
import { useWords } from '../shell/me.tsx';

/** "$1,500", "$99/mo", or "No value yet". */
export function dealValue(d: Pick<Deal, 'valueCents' | 'billing'>, empty = 'No value yet') {
  if (d.valueCents === null) return empty;
  return `${formatCents(d.valueCents)}${d.billing === 'monthly' ? '/mo' : ''}`;
}

/** Follow-up wording and tone: overdue (before today), today, or upcoming. */
export function followUpInfo(followUpOn: string | null, today: string, closed: boolean): { text: string; tone: 'overdue' | 'today' | 'later' | 'none' } {
  if (!followUpOn || closed) return { text: closed ? '' : 'No follow-up set', tone: 'none' };
  if (followUpOn < today) {
    const late = diffDays(today, followUpOn);
    return { text: `Follow-up ${late} day${late === 1 ? '' : 's'} late`, tone: 'overdue' };
  }
  if (followUpOn === today) return { text: 'Follow up today', tone: 'today' };
  return { text: `Follow up ${formatISO(followUpOn, { weekday: 'short', month: 'short', day: 'numeric' })}`, tone: 'later' };
}

export function StagePill({ stage }: { stage: DealStage }) {
  return <span className={`stage-pill st-${stage}`}>{stageLabel(stage, useWords().kind)}</span>;
}

/**
 * Days since anyone logged a call, email, text or meeting on the deal (or
 * since it was created, if nothing has been logged yet).
 */
export function daysQuiet(d: Pick<Deal, 'lastContactAt' | 'createdAt'>, today: string, tz: string): number {
  const last = d.lastContactAt ?? d.createdAt;
  return Math.max(0, diffDays(today, dateInZone(new Date(last), tz)));
}

/** Quiet for this many days or more counts as going quiet. */
export const QUIET_DAYS = 7;

/** How quiet a deal is, for colour: fine, cooling (amber) or cold (red). */
export const quietTone = (days: number): 'fine' | 'cooling' | 'cold' => (days >= 9 ? 'cold' : days >= QUIET_DAYS ? 'cooling' : 'fine');

/**
 * Rough chance an open deal closes, by stage. Used only for the "weighted"
 * figure, which is labelled as an estimate wherever it shows.
 */
export const STAGE_WEIGHT: Partial<Record<DealStage, number>> = { new: 0.1, contacted: 0.2, audit: 0.4, proposal: 0.6 };

/** One-time value of open deals, weighted by stage. */
export function weightedCents(deals: Pick<Deal, 'stage' | 'billing' | 'valueCents'>[]): number {
  return Math.round(deals.reduce((n, d) => n + (d.billing === 'one_time' ? (d.valueCents ?? 0) * (STAGE_WEIGHT[d.stage] ?? 0) : 0), 0));
}

/** What "Draft with Lume" asks for on a deal that needs a follow-up. */
export function followUpPrompt(d: Pick<Deal, 'title' | 'clientName' | 'contactName' | 'stage' | 'nextStep'>, kind: WorkspaceKind = 'agency'): string {
  const who = d.contactName ? `${d.contactName} at ${d.clientName}` : d.clientName;
  if (kind === 'app') return `Draft a short, friendly follow-up message to ${who} (“${d.title}”, stage: ${stageLabel(d.stage, kind)}).${d.nextStep ? ` Our planned next step: ${d.nextStep}.` : ''} Look up what we’ve talked about and any feedback they gave first, keep it under 100 words, and don’t send anything.`;
  return `Draft a short, friendly follow-up email to ${who} about the "${d.title}" deal (stage: ${stageLabel(d.stage)}).${d.nextStep ? ` Our planned next step: ${d.nextStep}.` : ''} Look up the deal's history first, keep it under 120 words, and don't send anything.`;
}
