// Small pieces shared by the roadmap, feedback, person and Today pages.
import { useQueryClient } from '@tanstack/react-query';
import { AddedBy } from '../../components/AddedBy.tsx';
import { Menu } from '../../components/ui.tsx';
import { useToast } from '../../components/Toast.tsx';
import { Icon } from '../../lib/icons.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { invalidateRoadmap, useProgress } from '../../lib/queries.ts';
import { useMeData } from '../shell/me.tsx';
import { relativeTime } from '../../lib/format.ts';
import { useUI } from '../shell/ui.tsx';
import { FEEDBACK_STATUSES, featureKindLabel, featureStageLabel, feedbackKindLabel } from '../../../shared/roadmap.ts';
import { formatISO } from '../../../shared/dates.ts';
import type { Pull, Feature, FeatureKind, FeatureStage, Feedback, FeedbackKind, FeedbackStatus } from '../../../shared/types.ts';

const KIND_TONE: Record<FeatureKind, string> = { feature: 'tag-violet', improvement: '', bug: 'tag-danger' };
export const FeatureKindTag = ({ kind }: { kind: FeatureKind }) => <span className={`tag tag-xs ${KIND_TONE[kind]}`}>{featureKindLabel(kind)}</span>;

const FEEDBACK_TONE: Record<FeedbackKind, string> = { idea: 'tag-violet', problem: 'tag-danger', praise: 'tag-success', question: '' };
export const FeedbackKindTag = ({ kind }: { kind: FeedbackKind }) => <span className={`tag tag-xs ${FEEDBACK_TONE[kind]}`}>{feedbackKindLabel(kind)}</span>;

export const FeatureStagePill = ({ stage }: { stage: FeatureStage }) => <span className={`stage-pill st-${stage}`}>{featureStageLabel(stage)}</span>;

/** Target date wording: late only while it isn't shipped. */
export function targetInfo(f: Pick<Feature, 'targetDate' | 'stage'>, today: string) {
  if (!f.targetDate || f.stage === 'shipped') return null;
  const text = formatISO(f.targetDate, { month: 'short', day: 'numeric' });
  return f.targetDate < today ? { text: `Was due ${text}`, tone: 'overdue' } : { text: `Target ${text}`, tone: f.targetDate === today ? 'today' : 'none' };
}

/** Pull requests by roadmap item, once a repository is connected. */
export function usePullsByFeature() {
  const me = useMeData();
  const data = useProgress(Boolean(me.workspace!.githubRepo)).data?.data;
  const map = new Map<string, Pull[]>();
  for (const p of data ? [...data.open, ...data.merged] : []) if (p.featureId) map.set(p.featureId, [...(map.get(p.featureId) ?? []), p]);
  return map;
}
export const PULL_STATE: Record<Pull['state'], { label: string; tone: string }> = {
  open: { label: 'Open', tone: 'tag-violet' },
  draft: { label: 'Draft', tone: '' },
  merged: { label: 'Merged', tone: 'tag-success' },
};
/** The one worth showing on a card: what's still open, else the latest merge. */
export function PullBadge({ pulls }: { pulls: Pull[] | undefined }) {
  const p = pulls?.find((x) => x.state !== 'merged') ?? pulls?.[0];
  if (!p) return null;
  return (
    <span className={`tag tag-xs ${PULL_STATE[p.state].tone}`} title={`Pull request ${p.number}: ${p.title}`}>
      {PULL_STATE[p.state].label} #{p.number}
    </span>
  );
}

export function FeedbackCard({ item: b, showPerson = true }: { item: Feedback; showPerson?: boolean }) {
  const ui = useUI();
  const qc = useQueryClient();
  const toast = useToast();
  const setStatus = async (status: FeedbackStatus) => {
    try {
      await api.patch(`/feedback/${b.id}`, { version: b.version, changes: { status } });
    } catch (err) {
      toast({ tone: 'error', message: errorMessage(err) });
    } finally {
      invalidateRoadmap(qc);
    }
  };
  const label = b.body.length > 60 ? `${b.body.slice(0, 57)}…` : b.body;
  return (
    <article className={`note-card feedback-card is-${b.status}`}>
      <button type="button" className="note-card-open" onClick={() => ui.openFeedback(b)} aria-label={`Open feedback: ${label}`} />
      <div className="feedback-card-head">
        <FeedbackKindTag kind={b.kind} />
        <span className="muted-sm">{FEEDBACK_STATUSES.find((s) => s.value === b.status)?.label}</span>
        <span className="feedback-card-menu">
          <Menu
            label={`Actions for feedback: ${label}`}
            items={[
              ...FEEDBACK_STATUSES.filter((s) => s.value !== b.status).map((s) => ({ label: `Mark ${s.label.toLowerCase()}`, icon: 'check' as const, onSelect: () => void setStatus(s.value) })),
              ...(b.featureId
                ? [{ label: 'Open roadmap item', icon: 'roadmap' as const, onSelect: () => ui.openFeature(b.featureId!) }]
                : [
                    {
                      label: 'Add to roadmap',
                      icon: 'roadmap' as const,
                      onSelect: () => ui.openNewFeature({ title: b.body.split('\n')[0].slice(0, 160), details: b.body, kind: b.kind === 'problem' ? 'bug' : 'feature', fromFeedback: b }),
                    },
                  ]),
            ]}
          />
        </span>
      </div>
      <p className="note-card-body feedback-card-body">{b.body}</p>
      {b.featureTitle && (
        <p className="feedback-card-link">
          <Icon name="roadmap" size={14} /> {b.featureTitle}
        </p>
      )}
      <footer className="note-card-foot">
        {showPerson && b.clientName ? <span className="feedback-card-who">{b.clientName}</span> : <AddedBy userId={b.createdBy} at={b.createdAt} />}
        <span className="muted-sm">{relativeTime(b.createdAt)}</span>
      </footer>
    </article>
  );
}
