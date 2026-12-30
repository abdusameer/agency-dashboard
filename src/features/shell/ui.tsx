// App-wide UI state: which record panels and creation dialogs are open.
// Record panels are driven by the URL (?task=…), so links from Lume,
// notifications and teammates open the same view.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import type { Deal, DealStage, EventOccurrence, FeatureKind, FeatureStage, Feedback, Note, ProfitEntry, Project } from '../../../shared/types.ts';

export interface TaskDefaults {
  dueDate?: string | null;
  projectId?: string | null;
  assigneeIds?: string[];
  status?: 'todo' | 'in_progress' | 'review' | 'done';
}
export interface DealDefaults {
  clientId?: string;
  stage?: DealStage;
}
export interface ProjectDefaults {
  name?: string;
  clientId?: string;
  dealId?: string;
}
export interface FeatureDefaults {
  title?: string;
  details?: string;
  kind?: FeatureKind;
  stage?: FeatureStage;
  /** Link this feedback to the item once it's created. */
  fromFeedback?: Feedback;
}
export interface FeedbackDefaults {
  clientId?: string;
  featureId?: string;
}
export interface EventDefaults {
  date?: string;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
  projectId?: string | null;
}

interface UI {
  taskId: string | null;
  openTask: (id: string) => void;
  closeTask: () => void;
  newTask: TaskDefaults | null;
  openNewTask: (d?: TaskDefaults) => void;
  closeNewTask: () => void;
  eventEditor: { occurrence: EventOccurrence | null; defaults: EventDefaults; scope: 'series' | 'occurrence' } | null;
  openNewEvent: (d?: EventDefaults) => void;
  editEvent: (o: EventOccurrence, scope: 'series' | 'occurrence') => void;
  closeEventEditor: () => void;
  eventDetails: EventOccurrence | null;
  showEvent: (o: EventOccurrence | null) => void;
  projectEditor: { project: Project | null; defaults?: ProjectDefaults } | null;
  openProjectEditor: (p?: Project | null, defaults?: ProjectDefaults) => void;
  closeProjectEditor: () => void;
  profitEditor: { entry: ProfitEntry | null; projectId?: string | null } | null;
  openProfitEditor: (entry?: ProfitEntry | null, projectId?: string | null) => void;
  closeProfitEditor: () => void;
  noteEditor: { note: Note | null } | null;
  openNote: (note?: Note | null) => void;
  closeNote: () => void;
  featureEditor: { id: string | null; defaults: FeatureDefaults } | null;
  openFeature: (id: string) => void;
  openNewFeature: (defaults?: FeatureDefaults) => void;
  closeFeature: () => void;
  feedbackEditor: { item: Feedback | null; defaults: FeedbackDefaults } | null;
  openFeedback: (item: Feedback | null, defaults?: FeedbackDefaults) => void;
  closeFeedback: () => void;
  dealId: string | null;
  openDeal: (id: string) => void;
  closeDeal: () => void;
  dealEditor: { deal: Deal | null; defaults: DealDefaults } | null;
  openDealEditor: (deal?: Deal | null, defaults?: DealDefaults) => void;
  closeDealEditor: () => void;
  lume: { open: boolean; prompt: string | null };
  openLume: (prompt?: string) => void;
  closeLume: () => void;
  consumeLumePrompt: () => void;
}

const Ctx = createContext<UI | null>(null);

export function UIProvider({ children }: { children: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const [newTask, setNewTask] = useState<TaskDefaults | null>(null);
  const [eventEditor, setEventEditor] = useState<UI['eventEditor']>(null);
  const [eventDetails, setEventDetails] = useState<EventOccurrence | null>(null);
  const [projectEditor, setProjectEditor] = useState<UI['projectEditor']>(null);
  const [profitEditor, setProfitEditor] = useState<UI['profitEditor']>(null);
  const [noteEditor, setNoteEditor] = useState<UI['noteEditor']>(null);
  const [featureEditor, setFeatureEditor] = useState<UI['featureEditor']>(null);
  const [feedbackEditor, setFeedbackEditor] = useState<UI['feedbackEditor']>(null);
  const [dealEditor, setDealEditor] = useState<UI['dealEditor']>(null);
  const [lume, setLume] = useState<UI['lume']>({ open: false, prompt: null });

  const setParam = useCallback(
    (key: string, value: string | null) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          if (value === null) p.delete(key);
          else p.set(key, value);
          return p;
        },
        { replace: value === null },
      ),
    [setParams],
  );

  const value = useMemo<UI>(
    () => ({
      taskId: params.get('task'),
      openTask: (id) => setParam('task', id),
      closeTask: () => setParam('task', null),
      newTask,
      openNewTask: (d = {}) => setNewTask(d),
      closeNewTask: () => setNewTask(null),
      eventEditor,
      openNewEvent: (d = {}) => setEventEditor({ occurrence: null, defaults: d, scope: 'series' }),
      editEvent: (occurrence, scope) => setEventEditor({ occurrence, defaults: {}, scope }),
      closeEventEditor: () => setEventEditor(null),
      eventDetails,
      showEvent: setEventDetails,
      projectEditor,
      openProjectEditor: (project = null, defaults) => setProjectEditor({ project, defaults }),
      closeProjectEditor: () => setProjectEditor(null),
      profitEditor,
      openProfitEditor: (entry = null, projectId = null) => setProfitEditor({ entry, projectId }),
      closeProfitEditor: () => setProfitEditor(null),
      noteEditor,
      openNote: (note = null) => setNoteEditor({ note }),
      closeNote: () => setNoteEditor(null),
      featureEditor,
      openFeature: (id) => setFeatureEditor({ id, defaults: {} }),
      openNewFeature: (defaults = {}) => setFeatureEditor({ id: null, defaults }),
      closeFeature: () => setFeatureEditor(null),
      feedbackEditor,
      openFeedback: (item, defaults = {}) => setFeedbackEditor({ item, defaults }),
      closeFeedback: () => setFeedbackEditor(null),
      dealId: params.get('deal'),
      openDeal: (id) => setParam('deal', id),
      closeDeal: () => setParam('deal', null),
      dealEditor,
      openDealEditor: (deal = null, defaults = {}) => setDealEditor({ deal, defaults }),
      closeDealEditor: () => setDealEditor(null),
      lume,
      openLume: (prompt) => setLume({ open: true, prompt: prompt ?? null }),
      closeLume: () => setLume((l) => ({ ...l, open: false })),
      consumeLumePrompt: () => setLume((l) => ({ ...l, prompt: null })),
    }),
    [params, setParam, newTask, eventEditor, eventDetails, projectEditor, profitEditor, noteEditor, featureEditor, feedbackEditor, dealEditor, lume],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUI() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useUI must be used inside UIProvider');
  return ctx;
}
