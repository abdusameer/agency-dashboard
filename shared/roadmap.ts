// The roadmap and feedback vocabulary for an app workspace, shared by the
// server, the interface and Lume.

export type FeatureStage = 'idea' | 'planned' | 'building' | 'testing' | 'shipped';
export type FeatureKind = 'feature' | 'improvement' | 'bug';
export type FeaturePriority = 'low' | 'medium' | 'high';
export type FeedbackKind = 'idea' | 'problem' | 'praise' | 'question';
export type FeedbackStatus = 'new' | 'noted' | 'done';

export const FEATURE_STAGES: { value: FeatureStage; label: string; summary: string }[] = [
  { value: 'idea', label: 'Idea', summary: 'Worth thinking about. Not promised yet.' },
  { value: 'planned', label: 'Planned', summary: 'You’ve both agreed to build it.' },
  { value: 'building', label: 'Building', summary: 'Someone is working on it now.' },
  { value: 'testing', label: 'Testing', summary: 'Built. Try it with real people before release.' },
  { value: 'shipped', label: 'Shipped', summary: 'Out in the app.' },
];
export const featureStageLabel = (s: FeatureStage) => FEATURE_STAGES.find((x) => x.value === s)?.label ?? s;

export const FEATURE_KINDS: { value: FeatureKind; label: string }[] = [
  { value: 'feature', label: 'Feature' },
  { value: 'improvement', label: 'Improvement' },
  { value: 'bug', label: 'Bug' },
];
export const featureKindLabel = (k: FeatureKind) => FEATURE_KINDS.find((x) => x.value === k)?.label ?? k;

export const FEEDBACK_KINDS: { value: FeedbackKind; label: string }[] = [
  { value: 'idea', label: 'Idea' },
  { value: 'problem', label: 'Problem' },
  { value: 'praise', label: 'Praise' },
  { value: 'question', label: 'Question' },
];
export const feedbackKindLabel = (k: FeedbackKind) => FEEDBACK_KINDS.find((x) => x.value === k)?.label ?? k;

export const FEEDBACK_STATUSES: { value: FeedbackStatus; label: string }[] = [
  { value: 'new', label: 'New' },
  { value: 'noted', label: 'Noted' },
  { value: 'done', label: 'Acted on' },
];
