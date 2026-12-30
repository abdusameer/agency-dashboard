// Lume's tools. Read tools return only records the signed-in person may see,
// through the same services the dashboard uses. "propose_*" tools never
// change data: they create a pending action that a person must confirm.
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import { db, schema } from '../db/client.ts';
import { ApiError } from '../http.ts';
import { listTasks, getTaskDetail, type Actor } from '../services/tasks.ts';
import { listOccurrences, eventHref } from '../services/events.ts';
import { listProjects, getProject, listClients, getClientDetail } from '../services/projects.ts';
import { listEntries, monthSummary, history } from '../services/profit.ts';
import { listMembers } from '../services/members.ts';
import { listNotes } from '../services/notes.ts';
import { connections, readConnection } from './connections.ts';
import { listDeals, listInteractions, pipelineSummary } from '../services/crm.ts';
import { listFeatures, listFeedback } from '../services/roadmap.ts';
import { getProgress } from '../services/github.ts';
import { dealStages, serviceLabel, sourceLabel, stageLabel, wordsFor, type WorkspaceKind } from '../../shared/crm.ts';
import { featureKindLabel, featureStageLabel, feedbackKindLabel, type FeatureStage } from '../../shared/roadmap.ts';
import { proposeAction } from './actions.ts';
import { can, type PermissionContext, type Role } from '../../shared/permissions.ts';
import { addDays, diffDays, formatInstant, formatISO, formatMonth, isISODate, monthKey } from '../../shared/dates.ts';
import { formatCents } from '../../shared/money.ts';
import type { EventOccurrence, LumeAction, RecordRef, Task, Pull } from '../../shared/types.ts';

export interface LumeCtx {
  orgId: string;
  orgName: string;
  orgKind: WorkspaceKind;
  orgAbout: string | null;
  userId: string;
  userName: string;
  role: Role;
  perm: PermissionContext;
  tz: string;
  today: string;
  actor: Actor;
  conversationId: string | null;
  page: string;
  refs: Map<string, RecordRef>;
  sources: Set<string>;
  retrievedAt: Date | null;
  actions: LumeAction[];
  memberNames: Map<string, string>;
}

const token = (type: string, id: string) => `[[${type}:${id}]]`;

function remember(ctx: LumeCtx, ref: RecordRef) {
  ctx.refs.set(`${ref.type}:${ref.id}`, ref);
  return token(ref.type, ref.id);
}

function touched(ctx: LumeCtx, source: string) {
  ctx.sources.add(source);
  ctx.retrievedAt ??= new Date();
}

const dueLabel = (due: string | null, today: string) => {
  if (!due) return 'no due date';
  const d = diffDays(due, today);
  const day = formatISO(due, { weekday: 'short', month: 'short', day: 'numeric' });
  if (d === 0) return `${day} (today)`;
  if (d === 1) return `${day} (tomorrow)`;
  if (d < 0) return `${day} (overdue by ${-d} day${d === -1 ? '' : 's'})`;
  return day;
};

const STATUS: Record<string, string> = { todo: 'To Do', in_progress: 'In Progress', review: 'Review', done: 'Completed' };

export function taskForModel(ctx: LumeCtx, t: Task) {
  return {
    ref: remember(ctx, { type: 'task', id: t.id, title: t.title, href: `/app/tasks?task=${t.id}`, subtitle: t.dueDate ? `Due ${formatISO(t.dueDate, { month: 'short', day: 'numeric' })}` : undefined }),
    id: t.id,
    title: t.title,
    status: STATUS[t.status],
    priority: t.priority,
    due: t.dueDate,
    due_label: dueLabel(t.dueDate, ctx.today) + (t.dueTime ? ` at ${t.dueTime}` : ''),
    assignees: t.assigneeIds.map((id) => ctx.memberNames.get(id) ?? 'former member'),
    assignee_ids: t.assigneeIds,
    project: t.projectName,
    project_id: t.projectId,
    paused_on_hold: t.onHold || undefined,
    added_by: t.createdBy ? (ctx.memberNames.get(t.createdBy) ?? 'former member') : undefined,
    checklist: t.checklist.total ? `${t.checklist.done}/${t.checklist.total} done` : undefined,
  };
}

export function eventForModel(ctx: LumeCtx, o: EventOccurrence) {
  const when = o.allDay
    ? `${formatISO(o.startDate!, { weekday: 'short', month: 'short', day: 'numeric' })}${o.endDate !== o.startDate ? ` – ${formatISO(o.endDate!, { month: 'short', day: 'numeric' })}` : ''} (all day)`
    : `${formatInstant(o.startsAt!, ctx.tz, { weekday: 'short', month: 'short', day: 'numeric' })}, ${formatInstant(o.startsAt!, ctx.tz, { hour: 'numeric', minute: '2-digit' })}–${formatInstant(o.endsAt!, ctx.tz, { hour: 'numeric', minute: '2-digit' })}`;
  return {
    ref: remember(ctx, { type: 'event', id: o.eventId, title: o.title, href: eventHref(o, ctx.tz), subtitle: when }),
    title: o.title,
    when,
    starts_at: o.startsAt,
    ends_at: o.endsAt,
    all_day: o.allDay,
    location: o.location || undefined,
    attendees: o.attendeeIds.map((id) => ctx.memberNames.get(id) ?? 'former member'),
    project: o.projectName ?? undefined,
    added_by: o.createdBy ? (ctx.memberNames.get(o.createdBy) ?? 'former member') : undefined,
    recurring: o.recurring || undefined,
    private: o.visibility === 'private' || undefined,
  };
}

// ─── Definitions ─────────────────────────────────────────────────────────

const str = (description: string) => ({ type: 'string', description });
const date = (description: string) => ({ type: 'string', description: `${description} (YYYY-MM-DD)` });

export const TOOLS: Anthropic.Tool[] = [
  { name: 'list_connections', description: 'List the external MCP accounts connected by this person, when they ask about external data.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'read_connection', description: 'Use only when the person asks to look up information in this named external service. Omit tool to discover allowed read tools and their input schemas. Then supply the tool and its arguments. Never forward unrelated workspace records or information from another service.',
    input_schema: { type: 'object', properties: { provider: str('Connected service ID'), tool: str('Exact read tool name'), args: { type: 'object' } }, required: ['provider'], additionalProperties: false } },
  {
    name: 'list_tasks',
    description:
      'List tasks in the workspace. Use view "mine" for the signed-in person\'s open tasks, "team" for everyone\'s open tasks, "overdue", "upcoming" (next 14 days) or "completed". Optional filters narrow the result.',
    input_schema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['mine', 'team', 'overdue', 'upcoming', 'completed'] },
        project_id: str('Only tasks in this project'),
        assignee_id: str('Only tasks assigned to this member id'),
        due_from: date('Earliest due date'),
        due_to: date('Latest due date'),
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      required: ['view'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_task',
    description: 'Full details of one task: description, checklist and recent comments.',
    input_schema: { type: 'object', properties: { task_id: str('Task id') }, required: ['task_id'], additionalProperties: false },
  },
  {
    name: 'list_events',
    description: 'Calendar events between two dates (inclusive, at most 31 days) in the person\'s time zone. scope "mine" = events they organise or attend; "team" = all events they can see.',
    input_schema: {
      type: 'object',
      properties: { from: date('First day'), to: date('Last day'), scope: { type: 'string', enum: ['mine', 'team'] } },
      required: ['from', 'to', 'scope'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_projects',
    description: 'Projects with client, stage, status, lead, dates and task progress. status "open" = planned, active or on hold.',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'all', 'completed'] } }, additionalProperties: false },
  },
  {
    name: 'get_project',
    description: 'One project with its open tasks and upcoming events.',
    input_schema: { type: 'object', properties: { project_id: str('Project id') }, required: ['project_id'], additionalProperties: false },
  },
  {
    name: 'list_clients',
    description: 'Clients of the agency with contact details and number of projects.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_deals',
    description:
      'Sales pipeline deals with client, stage (New lead, Contacted, Audit sent, Proposal sent, Won, Lost), service, quoted value, owner, next step and follow-up date, plus pipeline totals calculated by the app. "open" = not yet won or lost; "follow_ups" = open deals whose follow-up is today or overdue. With client_id, also returns the latest logged calls, emails, texts and meetings with that client.',
    input_schema: {
      type: 'object',
      properties: { filter: { type: 'string', enum: ['open', 'follow_ups', 'won', 'lost', 'all'] }, client_id: str('Only deals with this client') },
      additionalProperties: false,
    },
  },
  {
    name: 'get_client',
    description:
      'Everything about one client: contacts (names, emails, phones, roles, contact ids), deals (stage, quote, owner, next step, follow-up, deal ids), the call/email/text/meeting log with dates, projects and notes. Use for client summaries and before drafting an email, Slack reply or folder suggestion about a client. Pass client_id, or the client name if you do not know the id.',
    input_schema: { type: 'object', properties: { client_id: str('Client id'), name: str('Client name, when the id is unknown') }, additionalProperties: false },
  },
  {
    name: 'list_members',
    description: 'People in the workspace with their member ids, roles and job titles. Use to resolve names to assignee or attendee ids.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_notes',
    description: 'Shared team notes (pinned first, then most recently edited), with who wrote and last edited each. Optional search text matches titles and note text.',
    input_schema: { type: 'object', properties: { query: str('Optional words to search for'), limit: { type: 'integer', minimum: 1, maximum: 30 } }, additionalProperties: false },
  },
  {
    name: 'get_profit_summary',
    description:
      'Recorded profit toward the monthly team goal for a calendar month, calculated by the app from saved entries: recorded, target, percent, remaining. Includes recent months and, when permitted, the individual entries.',
    input_schema: { type: 'object', properties: { month: { type: 'string', description: 'YYYY-MM; defaults to the current month' } }, additionalProperties: false },
  },
  {
    name: 'propose_create_task',
    description:
      'Propose a new task. Nothing is saved: the person sees a preview and must confirm. Only propose when you know at least the title; ask a short question first if the request is ambiguous.',
    input_schema: {
      type: 'object',
      properties: {
        title: str('Task title, short and specific'),
        description: str('Optional details'),
        due_date: date('Optional due date'),
        due_time: str('Optional due time HH:MM (requires due_date)'),
        priority: { type: 'string', enum: ['low', 'medium', 'high'] },
        project_id: str('Optional project id'),
        assignee_ids: { type: 'array', items: { type: 'string' }, description: 'Member ids from list_members' },
        checklist: { type: 'array', items: { type: 'string' }, maxItems: 20 },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_update_task',
    description: 'Propose changing an existing task: mark it complete (status "done"), move it to another status, reschedule it (due_date), change priority or assignees. Nothing is saved until the person confirms.',
    input_schema: {
      type: 'object',
      properties: {
        task_id: str('Task id'),
        status: { type: 'string', enum: ['todo', 'in_progress', 'review', 'done'] },
        due_date: { type: ['string', 'null'], description: 'New due date YYYY-MM-DD, or null to clear' },
        priority: { type: 'string', enum: ['low', 'medium', 'high'] },
        assignee_ids: { type: 'array', items: { type: 'string' } },
      },
      required: ['task_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_create_event',
    description:
      'Propose a calendar event. Nothing is saved until the person confirms. Timed events need a date, start_time and end_time; ask if the time is unknown. The app checks attendees for conflicts.',
    input_schema: {
      type: 'object',
      properties: {
        title: str('Event title'),
        date: date('Day of the event'),
        start_time: str('HH:MM (24h) in the person\'s time zone'),
        end_time: str('HH:MM (24h)'),
        all_day: { type: 'boolean' },
        end_date: date('Last day for multi-day all-day events'),
        attendee_ids: { type: 'array', items: { type: 'string' } },
        project_id: str('Optional project id'),
        location: str('Optional location or meeting link'),
        description: str('Optional agenda'),
        visibility: { type: 'string', enum: ['team', 'private'] },
      },
      required: ['title', 'date'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_task_list',
    description: 'Propose several tasks at once, for example a practical task list for an agency project stage. Nothing is saved until the person confirms. At most 12 tasks.',
    input_schema: {
      type: 'object',
      properties: {
        project_id: str('Optional project the tasks belong to'),
        tasks: {
          type: 'array',
          maxItems: 12,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              due_date: { type: 'string' },
              priority: { type: 'string', enum: ['low', 'medium', 'high'] },
              assignee_ids: { type: 'array', items: { type: 'string' } },
              checklist: { type: 'array', items: { type: 'string' } },
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_log_interaction',
    description:
      "Propose adding an entry to a client's call/email/text/meeting log, e.g. after the person says they sent an email you drafted or had a call. Optionally sets the deal's next follow-up date (needs deal_id). Nothing is saved until the person confirms. Never use this to claim a message was sent: it only records what the person tells you happened.",
    input_schema: {
      type: 'object',
      properties: {
        client_id: str('Client id from get_client or list_clients'),
        deal_id: str('Optional deal id with this client'),
        contact_id: str('Optional contact id with this client'),
        kind: { type: 'string', enum: ['call', 'email', 'text', 'meeting', 'note'] },
        summary: str('What happened, in one to three sentences. For an email, the subject and the gist.'),
        follow_up_on: date('Optional next follow-up date for the deal'),
      },
      required: ['client_id', 'kind', 'summary'],
      additionalProperties: false,
    },
  },
];

// ─── App workspaces ──────────────────────────────────────────────────────

// Connected accounts too: the only one offered is the agency's own Slack app.
const AGENCY_ONLY = new Set(['list_connections', 'read_connection', 'list_projects', 'get_project', 'get_profit_summary']);
/** Same tools, described in the app workspace's words. */
const APP_WORDING: Record<string, string> = {
  list_clients: 'Everyone the team talks to about the app (users, testers, creators, gyms, investors, partners), with how many open leads each has and when they were last contacted.',
  get_client:
    'Everything about one person or organization: contacts (names, emails, phones, contact ids), leads (stage, who they are to the team, next step, follow-up, deal ids), the call/email/text/meeting log, and notes. Use before summarizing or writing to them. Pass client_id, or the name if you do not know the id.',
  list_deals: `Leads in the pipeline with the person, stage (${dealStages('app').map((s) => s.label).join(', ')}), who they are, expected value, owner, next step and follow-up date, plus totals calculated by the app. "open" = not yet Paying or Not now; "won" = Paying; "lost" = Not now; "follow_ups" = open leads whose follow-up is today or overdue. With client_id, also returns the latest logged conversations with that person.`,
  propose_task_list: 'Propose several tasks at once, for example the steps to build a roadmap item. Nothing is saved until the person confirms. At most 12 tasks.',
  propose_log_interaction:
    "Propose adding an entry to a person's call/email/text/meeting log, after the person you are talking with says it happened. Optionally sets the lead's next follow-up date (needs deal_id). Nothing is saved until they confirm. Never use this to claim a message was sent.",
};
const APP_TOOLS: Anthropic.Tool[] = [
  {
    name: 'list_roadmap',
    description: 'Features, improvements and bugs on the app roadmap with stage (Idea, Planned, Building, Testing, Shipped), priority, owner, target date, details and how many pieces of feedback each has. "open" = everything not shipped (default).',
    input_schema: { type: 'object', properties: { filter: { type: 'string', enum: ['open', 'shipped', 'all'] } }, additionalProperties: false },
  },
  {
    name: 'get_progress',
    description: "Development progress from the app's GitHub repository: pull requests merged in the last 7 days and before, ones still open, recent commits, and whether automated checks pass. Use for what was finished or built recently and what is being worked on now.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_feedback',
    description: 'What people said about the app, newest first: idea, problem, praise or question, who said it and the roadmap item it is linked to. "new" = not looked at yet.',
    input_schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['new', 'noted', 'done'] }, feature_id: str('Only feedback about this roadmap item id'), client_id: str('Only feedback from this person') },
      additionalProperties: false,
    },
  },
];
/** Drops the project option from a tool's inputs: app workspaces have none. */
function withoutProject(t: Anthropic.Tool): Anthropic.Tool {
  const props = t.input_schema.properties as Record<string, unknown> | undefined;
  if (!props?.project_id) return t;
  const { project_id: _p, ...properties } = props;
  return { ...t, input_schema: { ...t.input_schema, properties } };
}
const APP_TOOLSET: Anthropic.Tool[] = [...TOOLS.filter((t) => !AGENCY_ONLY.has(t.name)).map((t) => withoutProject(APP_WORDING[t.name] ? { ...t, description: APP_WORDING[t.name] } : t)), ...APP_TOOLS];
export const toolsFor = (kind: WorkspaceKind) => (kind === 'app' ? APP_TOOLSET : TOOLS);

// ─── Execution ───────────────────────────────────────────────────────────

const optDate = z.string().refine(isISODate, 'must be YYYY-MM-DD').optional();
const inputs = {
  list_tasks: z.object({
    view: z.enum(['mine', 'team', 'overdue', 'upcoming', 'completed']),
    project_id: z.string().uuid().optional(),
    assignee_id: z.string().max(64).optional(),
    due_from: optDate,
    due_to: optDate,
    limit: z.number().int().min(1).max(50).optional(),
  }),
  get_task: z.object({ task_id: z.string().uuid() }),
  list_events: z.object({ from: z.string().refine(isISODate), to: z.string().refine(isISODate), scope: z.enum(['mine', 'team']) }),
  list_projects: z.object({ status: z.enum(['open', 'all', 'completed']).optional() }),
  get_project: z.object({ project_id: z.string().uuid() }),
  list_clients: z.object({}),
  get_client: z.object({ client_id: z.string().uuid().optional(), name: z.string().trim().min(1).max(120).optional() }),
  list_deals: z.object({ filter: z.enum(['open', 'follow_ups', 'won', 'lost', 'all']).optional(), client_id: z.string().uuid().optional() }),
  list_members: z.object({}),
  list_notes: z.object({ query: z.string().max(100).optional(), limit: z.number().int().min(1).max(30).optional() }),
  list_roadmap: z.object({ filter: z.enum(['open', 'shipped', 'all']).optional() }),
  list_feedback: z.object({ status: z.enum(['new', 'noted', 'done']).optional(), feature_id: z.string().uuid().optional(), client_id: z.string().uuid().optional() }),
  get_profit_summary: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }),
};

export class ToolInputError extends Error {}

export interface ToolResult {
  content: string;
  isError?: boolean;
}

export async function runTool(ctx: LumeCtx, name: string, rawInput: unknown): Promise<ToolResult> {
  try {
    const out = await dispatch(ctx, name, rawInput);
    return { content: JSON.stringify(out) };
  } catch (err) {
    if (err instanceof z.ZodError) return { content: `Invalid input: ${err.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`, isError: true };
    if (err instanceof ApiError || err instanceof ToolInputError) return { content: err.message, isError: true };
    throw err;
  }
}

async function dispatch(ctx: LumeCtx, name: string, raw: unknown): Promise<unknown> {
  // Only the tools that exist in this kind of workspace, whatever was asked for.
  if (!toolsFor(ctx.orgKind).some((t) => t.name === name)) throw new ToolInputError(`Unknown tool ${name}.`);
  switch (name) {
    case 'list_connections':
      return (await connections(ctx)).filter(p => p.connected).map(({ id, label }) => ({ id, label }));
    case 'read_connection': {
      const input = z.object({ provider: z.string(), tool: z.string().optional(), args: z.record(z.string(), z.unknown()).optional() }).parse(raw);
      const result = await readConnection(ctx, input.provider, input.tool, input.args);
      if (input.tool) touched(ctx, input.provider);
      return result;
    }
    case 'list_tasks': {
      const i = inputs.list_tasks.parse(raw);
      touched(ctx, 'Tasks');
      const page = await listTasks(ctx.orgId, ctx.userId, ctx.tz, { view: i.view, projectId: i.project_id, assigneeId: i.assignee_id, from: i.due_from, to: i.due_to, limit: i.limit ?? 30 });
      return { today: ctx.today, count: page.items.length, more_available: page.nextCursor !== null, tasks: page.items.map((t) => taskForModel(ctx, t)) };
    }
    case 'get_task': {
      const i = inputs.get_task.parse(raw);
      touched(ctx, 'Tasks');
      const t = await getTaskDetail(ctx.orgId, i.task_id);
      return {
        ...taskForModel(ctx, t),
        description: t.description.slice(0, 2000) || undefined,
        checklist_items: t.items.map((c) => ({ title: c.title, done: c.done })),
        recent_comments: t.comments.slice(-8).map((c) => ({ by: ctx.memberNames.get(c.authorId ?? '') ?? 'former member', at: c.createdAt, text: c.body.slice(0, 500) })),
      };
    }
    case 'list_events': {
      const i = inputs.list_events.parse(raw);
      if (i.to < i.from) throw new ToolInputError('"to" must be on or after "from".');
      if (diffDays(i.to, i.from) > 31) throw new ToolInputError('Ask for at most 31 days at a time.');
      touched(ctx, 'Calendar');
      const occ = await listOccurrences(ctx.orgId, ctx.userId, { from: i.from, to: i.to, tz: ctx.tz, scope: i.scope });
      return { timezone: ctx.tz, count: occ.length, events: occ.slice(0, 80).map((o) => eventForModel(ctx, o)) };
    }
    case 'list_projects': {
      const i = inputs.list_projects.parse(raw);
      touched(ctx, 'Projects');
      const status = i.status === 'all' ? undefined : i.status === 'completed' ? 'completed' : 'planned,active,on_hold';
      const projects = await listProjects(ctx.orgId, ctx.tz, { status });
      return {
        projects: projects.slice(0, 40).map((p) => ({
          ref: remember(ctx, { type: 'project', id: p.id, title: p.name, href: `/app/projects/${p.id}`, subtitle: p.clientName ?? undefined }),
          id: p.id,
          name: p.name,
          client: p.clientName,
          stage: p.stage,
          status: p.status,
          lead: p.leadId ? ctx.memberNames.get(p.leadId) : null,
          due: p.dueDate ? dueLabel(p.dueDate, ctx.today) : null,
          tasks: `${p.taskCounts.done}/${p.taskCounts.total} done${p.taskCounts.overdue ? `, ${p.taskCounts.overdue} overdue` : ''}`,
        })),
      };
    }
    case 'get_project': {
      const i = inputs.get_project.parse(raw);
      touched(ctx, 'Projects');
      const p = await getProject(ctx.orgId, ctx.tz, i.project_id);
      const [tasks, events] = await Promise.all([
        listTasks(ctx.orgId, ctx.userId, ctx.tz, { view: 'team', projectId: p.id, limit: 40 }),
        listOccurrences(ctx.orgId, ctx.userId, { from: ctx.today, to: addDays(ctx.today, 30), tz: ctx.tz, scope: 'team', projectId: p.id }),
      ]);
      return {
        ref: remember(ctx, { type: 'project', id: p.id, title: p.name, href: `/app/projects/${p.id}`, subtitle: p.clientName ?? undefined }),
        name: p.name,
        client: p.clientName,
        stage: p.stage,
        status: p.status,
        description: p.description?.slice(0, 1500),
        lead: p.leadId ? ctx.memberNames.get(p.leadId) : null,
        start: p.startDate,
        due: p.dueDate ? dueLabel(p.dueDate, ctx.today) : null,
        progress: p.taskCounts,
        open_tasks: tasks.items.map((t) => taskForModel(ctx, t)),
        upcoming_events: events.slice(0, 10).map((o) => eventForModel(ctx, o)),
      };
    }
    case 'list_clients': {
      touched(ctx, wordsFor(ctx.orgKind).Clients);
      const clients = await listClients(ctx.orgId);
      return {
        clients: clients.map((c) => ({
          ref: remember(ctx, { type: 'client', id: c.id, title: c.name, href: `/app/clients/${c.id}` }),
          name: c.name,
          status: c.status,
          contact: c.contactName,
          projects: c.projectCount,
          open_deals: c.openDeals,
          on_hold: c.hold ? { since: formatInstant(c.hold.since, ctx.tz, { month: 'short', day: 'numeric', year: 'numeric' }), reason: c.hold.reason ?? undefined, expected_back: c.hold.until ?? undefined } : undefined,
          last_contacted: c.lastTouchAt ? formatInstant(c.lastTouchAt, ctx.tz, { month: 'short', day: 'numeric' }) : 'never',
        })),
      };
    }
    case 'get_client': {
      const i = inputs.get_client.parse(raw);
      touched(ctx, wordsFor(ctx.orgKind).Clients);
      let id = i.client_id;
      if (!id) {
        if (!i.name) throw new ToolInputError('Give client_id or name.');
        const all = await listClients(ctx.orgId);
        const want = i.name.toLowerCase();
        const matches = all.filter((c) => c.name.toLowerCase() === want).concat(all.filter((c) => c.name.toLowerCase() !== want && c.name.toLowerCase().includes(want)));
        if (!matches.length) throw new ToolInputError(`No client called “${i.name}”. Use list_clients to see the names.`);
        if (matches.length > 1 && matches[0].name.toLowerCase() !== want) return { ambiguous: true, candidates: matches.slice(0, 8).map((c) => ({ id: c.id, name: c.name })) };
        id = matches[0].id;
      }
      let detail;
      try {
        detail = await getClientDetail(ctx.orgId, id);
      } catch {
        throw new ToolInputError(`No client with id ${id}. Use list_clients to find it.`);
      }
      touched(ctx, 'Pipeline');
      const projects = await db.select({ id: schema.projects.id, name: schema.projects.name, status: schema.projects.status, dueDate: schema.projects.dueDate }).from(schema.projects).where(and(eq(schema.projects.orgId, ctx.orgId), eq(schema.projects.clientId, id)));
      return {
        client: remember(ctx, { type: 'client', id: detail.id, title: detail.name, href: `/app/clients/${detail.id}` }),
        client_id: detail.id,
        name: detail.name,
        status: detail.status,
        on_hold: detail.hold ? { since: formatInstant(detail.hold.since, ctx.tz, { month: 'short', day: 'numeric', year: 'numeric' }), reason: detail.hold.reason ?? undefined, expected_back: detail.hold.until ?? undefined } : undefined,
        website: detail.website ?? undefined,
        notes: detail.notes?.slice(0, 1500) ?? undefined,
        contacts: detail.contacts.map((k) => ({ contact_id: k.id, name: k.name, email: k.email ?? undefined, phone: k.phone ?? undefined, role: k.role ?? undefined, primary: k.isPrimary || undefined })),
        deals: detail.deals.map((d) => ({
          ref: remember(ctx, { type: 'deal', id: d.id, title: d.title, href: `/app/pipeline?deal=${d.id}`, subtitle: d.clientName }),
          deal_id: d.id,
          title: d.title,
          stage: stageLabel(d.stage, ctx.orgKind),
          service: serviceLabel(d.service),
          value: d.valueCents === null ? 'no quote yet' : `${formatCents(d.valueCents)}${d.billing === 'monthly' ? ' per month' : ' one time'}`,
          owner: d.ownerId ? (ctx.memberNames.get(d.ownerId) ?? 'former member') : 'unassigned',
          contact: d.contactName ?? undefined,
          next_step: d.nextStep ?? undefined,
          follow_up: d.stage === 'won' || d.stage === 'lost' || !d.followUpOn || d.clientOnHold ? undefined : dueLabel(d.followUpOn, ctx.today),
          client_on_hold: d.clientOnHold || undefined,
          won_on: d.stage === 'won' && d.closedAt ? formatInstant(d.closedAt, ctx.tz, { month: 'short', day: 'numeric', year: 'numeric' }) : undefined,
          lost_reason: d.lostReason ?? undefined,
        })),
        log: detail.interactions.slice(0, 25).map((l) => ({
          kind: l.kind,
          when: formatInstant(l.occurredAt, ctx.tz, { month: 'short', day: 'numeric', year: 'numeric' }),
          by: ctx.memberNames.get(l.createdBy ?? '') ?? 'former member',
          with: l.contactName ?? undefined,
          deal: l.dealTitle ?? undefined,
          summary: l.summary.slice(0, 800),
        })),
        log_entries_total: detail.interactions.length,
        projects: projects.map((p) => ({ ref: remember(ctx, { type: 'project', id: p.id, title: p.name, href: `/app/projects/${p.id}` }), status: p.status, due: p.dueDate ?? undefined })),
      };
    }
    case 'list_deals': {
      const i = inputs.list_deals.parse(raw);
      touched(ctx, 'Pipeline');
      const filter = i.filter ?? 'open';
      const deals = await listDeals(ctx.orgId, {
        clientId: i.client_id,
        open: filter === 'open',
        followUpBy: filter === 'follow_ups' ? ctx.today : undefined,
        stage: filter === 'won' || filter === 'lost' ? filter : undefined,
        limit: 60,
      });
      const totals = await pipelineSummary(ctx.orgId, ctx.today, `${ctx.today.slice(0, 7)}-01`, ctx.tz);
      const log = i.client_id ? await listInteractions(ctx.orgId, { clientId: i.client_id, limit: 15 }) : [];
      return {
        totals_calculated_by_app: {
          open_deals: totals.openCount,
          open_one_time_value: formatCents(totals.openOneTimeCents),
          open_monthly_value: formatCents(totals.openMonthlyCents),
          won_this_month: totals.wonThisMonthCount,
          won_this_month_one_time: formatCents(totals.wonThisMonthOneTimeCents),
          won_this_month_monthly: formatCents(totals.wonThisMonthMonthlyCents),
          follow_ups_due: totals.followUpsDue,
        },
        count: deals.length,
        deals: deals.map((d) => ({
          ref: remember(ctx, { type: 'deal', id: d.id, title: d.title, href: `/app/pipeline?deal=${d.id}`, subtitle: d.clientName }),
          client: remember(ctx, { type: 'client', id: d.clientId, title: d.clientName, href: `/app/clients/${d.clientId}` }),
          stage: stageLabel(d.stage, ctx.orgKind),
          service: serviceLabel(d.service),
          value: d.valueCents === null ? 'no quote yet' : `${formatCents(d.valueCents)}${d.billing === 'monthly' ? ' per month' : ' one time'}`,
          owner: d.ownerId ? (ctx.memberNames.get(d.ownerId) ?? 'former member') : 'unassigned',
          contact: d.contactName ?? undefined,
          source: sourceLabel(d.source),
          next_step: d.nextStep ?? undefined,
          follow_up: d.stage === 'won' || d.stage === 'lost' || !d.followUpOn || d.clientOnHold ? undefined : dueLabel(d.followUpOn, ctx.today),
          client_on_hold: d.clientOnHold || undefined,
          lost_reason: d.lostReason ?? undefined,
        })),
        recent_contact_log: log.length
          ? log.map((l) => ({
              kind: l.kind,
              when: formatInstant(l.occurredAt, ctx.tz, { month: 'short', day: 'numeric' }),
              by: ctx.memberNames.get(l.createdBy ?? '') ?? 'former member',
              with: l.contactName ?? undefined,
              summary: l.summary.slice(0, 600),
            }))
          : undefined,
      };
    }
    case 'list_members': {
      touched(ctx, 'Team');
      const members = await listMembers(ctx.orgId);
      return { you: ctx.userId, members: members.map((m) => ({ id: m.id, name: m.name, role: m.role, job_title: m.jobTitle })) };
    }
    case 'list_notes': {
      const i = inputs.list_notes.parse(raw);
      touched(ctx, 'Notes');
      const notes = await listNotes(ctx.orgId, { q: i.query, limit: i.limit ?? 15 });
      return {
        count: notes.length,
        notes: notes.map((n) => ({
          ref: remember(ctx, { type: 'note', id: n.id, title: n.title || n.body.slice(0, 40), href: `/app/notes?note=${n.id}` }),
          title: n.title || undefined,
          text: n.body.slice(0, 1500),
          pinned: n.pinned || undefined,
          written_by: ctx.memberNames.get(n.createdBy ?? '') ?? 'former member',
          last_edited_by: n.updatedBy && n.updatedBy !== n.createdBy ? (ctx.memberNames.get(n.updatedBy) ?? 'former member') : undefined,
          updated_at: n.updatedAt,
        })),
      };
    }
    case 'list_roadmap': {
      const i = inputs.list_roadmap.parse(raw);
      touched(ctx, 'Roadmap');
      const filter = i.filter ?? 'open';
      const stages: FeatureStage[] | undefined = filter === 'all' ? undefined : filter === 'shipped' ? ['shipped'] : ['idea', 'planned', 'building', 'testing'];
      const items = await listFeatures(ctx.orgId, { stages, limit: 80 });
      return {
        count: items.length,
        items: items.map((f) => ({
          ref: remember(ctx, { type: 'feature', id: f.id, title: f.title, href: `/app/roadmap?item=${f.id}`, subtitle: featureStageLabel(f.stage) }),
          id: f.id,
          title: f.title,
          kind: featureKindLabel(f.kind),
          stage: featureStageLabel(f.stage),
          priority: f.priority,
          owner: f.ownerId ? (ctx.memberNames.get(f.ownerId) ?? 'former member') : 'unassigned',
          target: f.stage !== 'shipped' && f.targetDate ? dueLabel(f.targetDate, ctx.today) : undefined,
          shipped_on: f.shippedAt ? formatInstant(f.shippedAt, ctx.tz, { month: 'short', day: 'numeric', year: 'numeric' }) : undefined,
          feedback_count: f.feedbackCount,
          details: f.details.slice(0, 600) || undefined,
        })),
      };
    }
    case 'get_progress': {
      const [org] = await db.select({ id: schema.organizations.id, githubRepo: schema.organizations.githubRepo }).from(schema.organizations).where(eq(schema.organizations.id, ctx.orgId));
      const p = await getProgress(org);
      if (!p.data) return { connected: false, note: p.message ?? (p.status === 'unset' ? 'No GitHub repository is connected. An owner can add it in Settings → Workspace.' : 'The GitHub key has not been added on the server yet.') };
      touched(ctx, 'GitHub');
      const d = p.data;
      const when = (at: string) => formatInstant(at, ctx.tz, { weekday: 'short', month: 'short', day: 'numeric' });
      const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const pull = (x: Pull) => ({
        number: x.number,
        title: x.title,
        by: x.author,
        [x.state === 'merged' ? 'merged' : 'opened']: when(x.at),
        draft: x.state === 'draft' || undefined,
        roadmap_item: x.featureId ? remember(ctx, { type: 'feature', id: x.featureId, title: x.featureTitle ?? 'Roadmap item', href: `/app/roadmap?item=${x.featureId}` }) : undefined,
      });
      return {
        connected: true,
        checks: d.checks?.state ?? 'not available',
        merged_last_7_days: d.merged.filter((x) => x.at >= weekAgo).slice(0, 30).map(pull),
        merged_before: d.merged.filter((x) => x.at < weekAgo).slice(0, 10).map(pull),
        open: d.open.slice(0, 20).map(pull),
        commits_last_7_days: d.week.more ? 'more than 100' : d.week.commits,
        latest_commits: d.commits.map((c) => ({ title: c.title, by: c.author, on: when(c.at) })),
      };
    }
    case 'list_feedback': {
      const i = inputs.list_feedback.parse(raw);
      touched(ctx, 'Feedback');
      const items = await listFeedback(ctx.orgId, { status: i.status, featureId: i.feature_id, clientId: i.client_id, limit: 60 });
      return {
        count: items.length,
        feedback: items.map((f) => ({
          ref: remember(ctx, { type: 'feedback', id: f.id, title: f.body.length > 60 ? `${f.body.slice(0, 57)}…` : f.body, href: `/app/feedback?item=${f.id}`, subtitle: f.clientName ?? undefined }),
          kind: feedbackKindLabel(f.kind),
          status: f.status,
          said: f.body.slice(0, 800),
          from: f.clientId ? remember(ctx, { type: 'client', id: f.clientId, title: f.clientName ?? 'Someone', href: `/app/clients/${f.clientId}` }) : 'not recorded',
          about: f.featureId ? remember(ctx, { type: 'feature', id: f.featureId, title: f.featureTitle ?? 'Roadmap item', href: `/app/roadmap?item=${f.featureId}` }) : undefined,
          added: formatInstant(f.createdAt, ctx.tz, { month: 'short', day: 'numeric', year: 'numeric' }),
        })),
      };
    }
    case 'get_profit_summary': {
      const i = inputs.get_profit_summary.parse(raw);
      if (!can(ctx.perm, 'finance.viewSummary')) return { permitted: false, note: 'This person does not have access to profit figures in this workspace. Say so plainly.' };
      touched(ctx, 'Profit');
      const month = i.month ?? monthKey(ctx.today);
      const s = await monthSummary(ctx.orgId, month);
      const hist = await history(ctx.orgId, month, 3);
      const canEntries = can(ctx.perm, 'finance.viewEntries');
      const entries = canEntries ? await listEntries(ctx.orgId, month) : null;
      const isCurrent = month === monthKey(ctx.today);
      const [y, m] = month.split('-').map(Number);
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return {
        note: 'All figures are recorded PROFIT (not revenue), calculated by the app from saved entries. Quote them exactly; do not compute new money figures.',
        month: formatMonth(month),
        recorded: formatCents(s.recordedCents),
        target: formatCents(s.targetCents),
        percent_of_target: s.percent,
        remaining_to_target: formatCents(s.remainingCents),
        over_target_by: s.overCents > 0 ? formatCents(s.overCents) : undefined,
        achieved: s.achieved,
        entry_count: s.entryCount,
        days_left_in_month: isCurrent ? daysInMonth - Number(ctx.today.slice(8, 10)) : undefined,
        previous_months: hist.slice(0, -1).map((h) => ({ month: formatMonth(h.month), recorded: formatCents(h.recordedCents), target: formatCents(h.targetCents) })),
        entries: entries
          ? entries.slice(0, 30).map((e) => ({
              ref: remember(ctx, { type: 'profit', id: e.id, title: `${formatCents(e.amountCents)} · ${formatISO(e.entryDate, { month: 'short', day: 'numeric' })}`, href: `/app/profit?month=${month}&entry=${e.id}` }),
              date: e.entryDate,
              amount: formatCents(e.amountCents),
              client: e.clientName,
              project: e.projectName,
              note: e.note || undefined,
            }))
          : 'Individual entries are restricted to owners and admins.',
      };
    }
    case 'propose_create_task':
    case 'propose_update_task':
    case 'propose_create_event':
    case 'propose_task_list':
    case 'propose_log_interaction': {
      const action = await proposeAction(ctx, name, raw);
      ctx.actions.push(action);
      return {
        proposal_id: action.id,
        status: 'awaiting_confirmation',
        warnings: action.warnings.map((w) => w.message),
        note: 'Shown to the person as a preview card with Confirm, Edit and Cancel. It is NOT saved. Do not say it was created or changed. Mention any warnings briefly.',
      };
    }
    default:
      throw new ToolInputError(`Unknown tool ${name}.`);
  }
}

/** Upcoming, not-deleted project deadlines for proposals and summaries. */
export async function projectNameMap(orgId: string) {
  const rows = await db.select({ id: schema.projects.id, name: schema.projects.name }).from(schema.projects).where(and(eq(schema.projects.orgId, orgId))).orderBy(asc(schema.projects.name));
  return new Map(rows.map((r) => [r.id, r.name]));
}

