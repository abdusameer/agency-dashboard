// Clients and projects. Projects group tasks, events and profit entries and
// move through the agency's stages from discovery to ongoing marketing.
import { and, asc, count, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { db, isUniqueViolation, schema } from '../db/client.ts';
import { ApiError, notFound } from '../http.ts';
import { logActivity } from './activity.ts';
import { assertMembers } from './members.ts';
import { insertTask, notifyAssigned, type Actor, type TaskInput } from './tasks.ts';
import { publish } from '../realtime.ts';
import { notify } from './notifications.ts';
import { clientCrmStats, insertContact, listContacts, listDeals, listInteractions, upsertPrimaryFromClientForm } from './crm.ts';
import { addDays, todayIn } from '../../shared/dates.ts';
import { STAGE_TEMPLATES, STAGES, type Stage } from '../../shared/templates.ts';
import type { Client, ClientDetail, ClientStatus, Project, ProjectStatus, TaskConflict } from '../../shared/types.ts';
import { wordsFor } from '../../shared/crm.ts';

const P = schema.projects;
const C = schema.clients;

// ─── Clients ─────────────────────────────────────────────────────────────

export async function listClients(orgId: string, includeArchived = false): Promise<Client[]> {
  const conds = [eq(C.orgId, orgId)];
  if (!includeArchived) conds.push(isNull(C.archivedAt));
  const rows = await db.select().from(C).where(and(...conds)).orderBy(asc(sql`lower(${C.name})`));
  const counts = rows.length
    ? await db
        .select({ clientId: P.clientId, n: count() })
        .from(P)
        .where(and(eq(P.orgId, orgId), inArray(P.clientId, rows.map((r) => r.id))))
        .groupBy(P.clientId)
    : [];
  const byClient = new Map(counts.map((c) => [c.clientId, Number(c.n)]));
  const crm = await clientCrmStats(orgId, rows.map((r) => r.id));
  return rows.map((r) => toClient(r, byClient.get(r.id) ?? 0, crm.get(r.id)));
}

export async function getClient(orgId: string, id: string): Promise<Client> {
  const [r] = await db.select().from(C).where(and(eq(C.orgId, orgId), eq(C.id, id)));
  if (!r) throw notFound('That client');
  const [{ n }] = await db.select({ n: count() }).from(P).where(eq(P.clientId, id));
  const crm = await clientCrmStats(orgId, [id]);
  return toClient(r, Number(n), crm.get(id));
}

export async function getClientDetail(orgId: string, id: string): Promise<ClientDetail> {
  const client = await getClient(orgId, id);
  const [contacts, deals, interactions] = await Promise.all([listContacts(orgId, id), listDeals(orgId, { clientId: id }), listInteractions(orgId, { clientId: id, limit: 200 })]);
  return { ...client, contacts, deals, interactions };
}

const toClient = (r: typeof C.$inferSelect, projectCount: number, crm?: { openDeals: number; lastTouchAt: string | null }): Client => ({
  id: r.id,
  name: r.name,
  contactName: r.contactName,
  contactEmail: r.contactEmail,
  website: r.website,
  notes: r.notes,
  status: r.status as ClientStatus,
  archived: r.archivedAt !== null,
  hold: r.onHoldAt ? { since: r.onHoldAt.toISOString(), reason: r.holdReason, until: r.holdUntil, byId: r.holdBy } : null,
  projectCount,
  openDeals: crm?.openDeals ?? 0,
  lastTouchAt: crm?.lastTouchAt ?? null,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const duplicateClient = (kind: Actor['kind']) => {
  const message = `${kind === 'app' ? 'Someone' : 'A client'} with that name already exists.`;
  return new ApiError(409, 'duplicate', message, { fields: { name: message } });
};

export interface ClientInput {
  name: string;
  contactName?: string | null;
  contactEmail?: string | null;
  website?: string | null;
  notes?: string | null;
  status?: ClientStatus;
}

export async function createClient(actor: Actor, input: ClientInput): Promise<Client> {
  try {
    const row = await db.transaction(async (tx) => {
      const [r] = await tx
        .insert(C)
        .values({ orgId: actor.orgId, name: input.name, website: input.website ?? null, notes: input.notes ?? null, status: input.status ?? 'active', createdBy: actor.userId })
        .returning();
      if (input.contactName || input.contactEmail) await insertContact(tx, actor, r.id, { name: (input.contactName || input.contactEmail)!, email: input.contactEmail ?? null, isPrimary: true });
      await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'client', entityId: r.id, summary: `added ${actor.kind === 'app' ? '' : 'client '}${input.name}` });
      return r;
    });
    publish(actor.orgId, { topics: ['clients', 'activity'], actorId: actor.userId });
    return getClient(actor.orgId, row.id);
  } catch (err) {
    if (isUniqueViolation(err, 'client_org_name_uq')) throw duplicateClient(actor.kind);
    throw err;
  }
}

export async function updateClient(actor: Actor, id: string, patch: Partial<ClientInput> & { archived?: boolean }): Promise<Client> {
  const set: Partial<typeof C.$inferInsert> = { updatedAt: new Date() };
  for (const k of ['name', 'website', 'notes', 'status'] as const) if (patch[k] !== undefined) (set as Record<string, unknown>)[k] = patch[k];
  if (patch.archived !== undefined) set.archivedAt = patch.archived ? new Date() : null;
  try {
    const row = await db.transaction(async (tx) => {
      const [r] = await tx.update(C).set(set).where(and(eq(C.orgId, actor.orgId), eq(C.id, id))).returning();
      if (!r) throw notFound('That client');
      await upsertPrimaryFromClientForm(tx, actor, id, patch.contactName, patch.contactEmail);
      await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: patch.archived ? 'archived' : 'updated', entityType: 'client', entityId: id, summary: `${patch.archived ? 'archived' : 'updated'} ${actor.kind === 'app' ? '' : 'client '}${r.name}` });
      return r;
    });
    publish(actor.orgId, { topics: ['clients', 'projects', 'deals', 'activity'], actorId: actor.userId });
    return getClient(actor.orgId, row.id);
  } catch (err) {
    if (isUniqueViolation(err, 'client_org_name_uq')) throw duplicateClient(actor.kind);
    throw err;
  }
}

export async function deleteClient(actor: Actor, id: string) {
  const [row] = await db.select().from(C).where(and(eq(C.orgId, actor.orgId), eq(C.id, id)));
  if (!row) throw notFound('That client');
  const [{ n }] = await db.select({ n: count() }).from(P).where(eq(P.clientId, id));
  if (Number(n) > 0) throw new ApiError(409, 'in_use', `${row.name} has ${n} project${Number(n) === 1 ? '' : 's'}. Archive the client instead so their history stays intact.`);
  const [{ d }] = await db.select({ d: count() }).from(schema.deals).where(eq(schema.deals.clientId, id));
  if (Number(d) > 0) throw new ApiError(409, 'in_use', `${row.name} has ${d} ${Number(d) === 1 ? wordsFor(actor.kind).deal : wordsFor(actor.kind).deals}. Archive the ${wordsFor(actor.kind).client} instead so the history stays intact.`);
  await db.transaction(async (tx) => {
    await tx.delete(C).where(eq(C.id, id));
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'deleted', entityType: 'client', entityId: id, summary: `deleted ${actor.kind === 'app' ? '' : 'client '}${row.name}` });
  });
  publish(actor.orgId, { topics: ['clients', 'activity'], actorId: actor.userId });
}

// ─── On hold ─────────────────────────────────────────────────────────────

/**
 * The business paused the work. Their planned and active projects pause with
 * it (remembering their status), and the whole team is told. Calling it again
 * while on hold updates the reason or date.
 */
export async function holdClient(actor: Actor, id: string, input: { reason: string | null; until: string | null }): Promise<Client> {
  const result = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(C).where(and(eq(C.orgId, actor.orgId), eq(C.id, id))).for('update');
    if (!r) throw notFound('That client');
    if (r.archivedAt) throw new ApiError(409, 'archived', `${r.name} is archived. Restore the client first.`);
    const already = r.onHoldAt !== null;
    const since = r.onHoldAt ?? new Date();
    await tx
      .update(C)
      .set({ onHoldAt: since, holdReason: input.reason, holdUntil: input.until, holdBy: already ? r.holdBy : actor.userId, updatedAt: new Date() })
      .where(eq(C.id, id));
    const paused = await tx
      .update(P)
      .set({ heldFromStatus: P.status, status: 'on_hold', updatedAt: new Date() })
      .where(and(eq(P.orgId, actor.orgId), eq(P.clientId, id), inArray(P.status, ['planned', 'active'])))
      .returning({ id: P.id });
    const why = input.reason ? `: ${input.reason}` : '';
    await logActivity(tx, {
      orgId: actor.orgId,
      actorId: actor.userId,
      verb: already ? 'updated' : 'held',
      entityType: 'client',
      entityId: id,
      summary: already ? `updated the hold on ${r.name}${why}` : `put ${r.name} on hold${why}`,
    });
    return { name: r.name, since, already, paused: paused.length };
  });
  if (!result.already) {
    const until = input.until ? ` Expected back ${input.until}.` : '';
    const projects = result.paused ? ` ${result.paused} project${result.paused === 1 ? '' : 's'} paused.` : '';
    await notifyTeam(actor, {
      title: `${result.name} is on hold`,
      body: `${input.reason ? `${input.reason}.` : 'They paused the work with us.'}${until}${projects}`.trim(),
      link: `/app/clients/${id}`,
      dedupeKey: `hold:${id}:${result.since.getTime()}`,
    });
  }
  publish(actor.orgId, { topics: ['clients', 'projects', 'deals', 'tasks', 'events', 'activity'], actorId: actor.userId });
  return getClient(actor.orgId, id);
}

/** Work resumes: projects the hold paused go back to the status they had. */
export async function resumeClient(actor: Actor, id: string): Promise<Client> {
  const result = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(C).where(and(eq(C.orgId, actor.orgId), eq(C.id, id))).for('update');
    if (!r) throw notFound('That client');
    if (!r.onHoldAt) return null;
    await tx.update(C).set({ onHoldAt: null, holdReason: null, holdUntil: null, holdBy: null, updatedAt: new Date() }).where(eq(C.id, id));
    const restored = await tx
      .update(P)
      .set({ status: sql`${P.heldFromStatus}`, heldFromStatus: null, updatedAt: new Date() })
      .where(and(eq(P.orgId, actor.orgId), eq(P.clientId, id), sql`${P.heldFromStatus} is not null`))
      .returning({ id: P.id });
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'resumed', entityType: 'client', entityId: id, summary: `took ${r.name} off hold` });
    return { name: r.name, restored: restored.length };
  });
  if (result) {
    await notifyTeam(actor, {
      title: `${result.name} is back on`,
      body: result.restored ? `${result.restored} project${result.restored === 1 ? '' : 's'} resumed.` : 'Work with them has resumed.',
      link: `/app/clients/${id}`,
      dedupeKey: `resume:${id}:${Date.now()}`,
    });
    publish(actor.orgId, { topics: ['clients', 'projects', 'deals', 'tasks', 'events', 'activity'], actorId: actor.userId });
  }
  return getClient(actor.orgId, id);
}

async function notifyTeam(actor: Actor, n: { title: string; body: string; link: string; dedupeKey: string }) {
  const members = await db.select({ userId: schema.memberships.userId }).from(schema.memberships).where(eq(schema.memberships.orgId, actor.orgId));
  await notify({ orgId: actor.orgId, userIds: members.map((m) => m.userId), kind: 'client_hold', actorId: actor.userId, ...n });
}

// ─── Projects ────────────────────────────────────────────────────────────

export async function listProjects(orgId: string, tz: string, opts: { status?: string; clientId?: string; ids?: string[] } = {}): Promise<Project[]> {
  const conds = [eq(P.orgId, orgId)];
  const statuses = opts.status?.split(',').filter(Boolean);
  if (statuses?.length) conds.push(inArray(P.status, statuses));
  if (opts.clientId) conds.push(eq(P.clientId, opts.clientId));
  if (opts.ids) conds.push(inArray(P.id, opts.ids.length ? opts.ids : ['00000000-0000-0000-0000-000000000000']));
  const rows = await db
    .select({ p: P, clientName: C.name, clientOnHold: sql<boolean>`${C.onHoldAt} is not null`.mapWith(Boolean) })
    .from(P)
    .leftJoin(C, eq(C.id, P.clientId))
    .where(and(...conds))
    .orderBy(sql`case ${P.status} when 'active' then 0 when 'planned' then 1 when 'on_hold' then 2 when 'completed' then 3 else 4 end`, sql`${P.dueDate} asc nulls last`, desc(P.updatedAt));
  if (rows.length === 0) return [];
  const today = todayIn(tz);
  const stats = await db
    .select({
      projectId: schema.tasks.projectId,
      total: count(),
      done: sql<number>`count(*) filter (where ${schema.tasks.status} = 'done')`.mapWith(Number),
      overdue: sql<number>`count(*) filter (where ${schema.tasks.status} <> 'done' and ${schema.tasks.dueDate} < ${today})`.mapWith(Number),
    })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.orgId, orgId), isNull(schema.tasks.deletedAt), inArray(schema.tasks.projectId, rows.map((r) => r.p.id))))
    .groupBy(schema.tasks.projectId);
  const byProject = new Map(stats.map((s) => [s.projectId, { total: Number(s.total), done: s.done, overdue: s.overdue }]));
  return rows.map(({ p, clientName, clientOnHold }) => toProject(p, clientName, !!clientOnHold, byProject.get(p.id) ?? { total: 0, done: 0, overdue: 0 }));
}

const toProject = (p: typeof P.$inferSelect, clientName: string | null, clientOnHold: boolean, taskCounts: Project['taskCounts']): Project => ({
  id: p.id,
  name: p.name,
  description: p.description,
  clientId: p.clientId,
  clientName,
  stage: p.stage as Stage,
  status: p.status as ProjectStatus,
  leadId: p.leadId,
  startDate: p.startDate,
  dueDate: p.dueDate,
  color: p.color,
  clientOnHold,
  pausedByHold: p.heldFromStatus !== null,
  // Paused work isn't late.
  taskCounts: p.status === 'on_hold' ? { ...taskCounts, overdue: 0 } : taskCounts,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

export async function getProject(orgId: string, tz: string, id: string): Promise<Project> {
  const [p] = await listProjects(orgId, tz, { ids: [id] });
  if (!p) throw notFound('That project');
  return p;
}

export interface ProjectInput {
  name: string;
  description?: string | null;
  clientId?: string | null;
  stage: Stage;
  status: ProjectStatus;
  leadId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  color: string;
  templates: Stage[];
  newClientName?: string;
  dealId?: string;
  idempotencyKey?: string;
}

async function assertClient(orgId: string, clientId: string | null | undefined, q = db) {
  if (!clientId) return;
  const [c] = await q.select({ id: C.id }).from(C).where(and(eq(C.orgId, orgId), eq(C.id, clientId)));
  if (!c) throw new ApiError(422, 'invalid', 'That client isn’t in this workspace.', { fields: { clientId: 'Choose a client from this workspace.' } });
}

export async function createProject(actor: Actor, tz: string, input: ProjectInput): Promise<{ project: Project; tasksCreated: number }> {
  if (input.idempotencyKey) {
    const [existing] = await db.select({ id: P.id }).from(P).where(and(eq(P.orgId, actor.orgId), eq(P.idempotencyKey, input.idempotencyKey)));
    if (existing) return { project: await getProject(actor.orgId, tz, existing.id), tasksCreated: 0 };
  }
  const result = await db
    .transaction(async (tx) => {
      let clientId = input.clientId ?? null;
      if (input.newClientName) {
        const [c] = await tx.insert(C).values({ orgId: actor.orgId, name: input.newClientName, createdBy: actor.userId }).returning({ id: C.id });
        clientId = c.id;
        await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'client', entityId: c.id, summary: `added client ${input.newClientName}` });
      } else await assertClient(actor.orgId, clientId, tx as never);
      // A project started from a won deal belongs to that deal's client.
      let dealTitle: string | null = null;
      if (input.dealId) {
        const [deal] = await tx.select().from(schema.deals).where(and(eq(schema.deals.orgId, actor.orgId), eq(schema.deals.id, input.dealId))).for('update');
        if (!deal) throw new ApiError(422, 'invalid', 'That deal isn’t in this workspace.', { fields: { dealId: 'Pick a deal from this workspace.' } });
        if (deal.stage !== 'won') throw new ApiError(409, 'deal_not_won', 'Mark the deal as won before starting its project.');
        if (deal.projectId) throw new ApiError(409, 'deal_has_project', 'This deal already has a project. Open it from the deal.');
        if (clientId && clientId !== deal.clientId) throw new ApiError(422, 'invalid', 'The project must be for the deal’s client.', { fields: { clientId: 'Use the deal’s client.' } });
        clientId = deal.clientId;
        dealTitle = deal.title;
      }
      if (input.leadId) await assertMembers(tx, actor.orgId, [input.leadId], 'leadId');
      const [p] = await tx
        .insert(P)
        .values({
          orgId: actor.orgId,
          name: input.name,
          description: input.description ?? null,
          clientId,
          stage: input.stage,
          status: input.status,
          leadId: input.leadId ?? null,
          startDate: input.startDate ?? null,
          dueDate: input.dueDate ?? null,
          color: input.color,
          idempotencyKey: input.idempotencyKey ?? null,
          createdBy: actor.userId,
        })
        .returning({ id: P.id });
      await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'project', entityId: p.id, summary: `created project ${input.name}` });
      if (input.dealId) {
        await tx.update(schema.deals).set({ projectId: p.id, version: sql`${schema.deals.version} + 1`, updatedBy: actor.userId, updatedAt: new Date() }).where(eq(schema.deals.id, input.dealId));
        await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'updated', entityType: 'deal', entityId: input.dealId, summary: `started project ${input.name} for ${dealTitle}` });
      }
      let tasksCreated = 0;
      const assigned: { id: string; title: string; users: string[] }[] = [];
      const ordered = STAGES.map((s) => s.value).filter((s) => input.templates.includes(s));
      for (const stage of ordered) {
        for (const t of STAGE_TEMPLATES[stage]) {
          const task: TaskInput = {
            title: t.title,
            priority: t.priority,
            projectId: p.id,
            dueDate: input.startDate ? addDays(input.startDate, t.offsetDays) : null,
            assigneeIds: input.leadId ? [input.leadId] : [],
            checklist: t.checklist,
          };
          const created = await insertTask(tx, actor, task, 'template');
          assigned.push({ id: created.id, title: t.title, users: created.assignees });
          tasksCreated++;
        }
      }
      return { id: p.id, tasksCreated, assigned };
    })
    .catch((err) => {
      if (isUniqueViolation(err, 'client_org_name_uq')) throw duplicateClient(actor.kind);
      throw err;
    });
  publish(actor.orgId, { topics: ['projects', 'clients', 'tasks', 'activity', ...(input.dealId ? (['deals'] as const) : [])], actorId: actor.userId });
  if (result.assigned.length && input.leadId && input.leadId !== actor.userId)
    await notifyAssigned(actor, result.assigned[0].id, `${result.tasksCreated} starter tasks for ${input.name}`, [input.leadId]);
  return { project: await getProject(actor.orgId, tz, result.id), tasksCreated: result.tasksCreated };
}

type ProjectChanges = Partial<Omit<ProjectInput, 'templates' | 'newClientName' | 'dealId' | 'idempotencyKey'>>;

export async function updateProject(actor: Actor, tz: string, id: string, changes: ProjectChanges, base: Record<string, unknown>): Promise<Project> {
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(P).where(and(eq(P.orgId, actor.orgId), eq(P.id, id))).for('update');
    if (!current) throw notFound('That project');
    const conflicts: TaskConflict[] = [];
    for (const [f, v] of Object.entries(changes)) {
      if (!(f in base)) continue;
      const theirs = (current as Record<string, unknown>)[f] ?? null;
      if (theirs !== (base[f] ?? null) && theirs !== (v ?? null)) conflicts.push({ field: f, yours: v, theirs });
    }
    if (conflicts.length) throw new ApiError(409, 'conflict', 'A teammate changed this project while you were editing.', { details: { conflicts } });
    if (changes.clientId !== undefined) await assertClient(actor.orgId, changes.clientId, tx as never);
    if (changes.leadId) await assertMembers(tx, actor.orgId, [changes.leadId], 'leadId');
    const start = changes.startDate !== undefined ? changes.startDate : current.startDate;
    const due = changes.dueDate !== undefined ? changes.dueDate : current.dueDate;
    if (start && due && due < start) throw new ApiError(422, 'invalid', 'The due date must be on or after the start date.', { fields: { dueDate: 'Must be on or after the start date.' } });
    // A person setting the status decides it from here on; a later client resume leaves it alone.
    const heldFromStatus = changes.status !== undefined && changes.status !== current.status ? null : current.heldFromStatus;
    await tx
      .update(P)
      .set({ ...changes, heldFromStatus, updatedAt: new Date() })
      .where(eq(P.id, id));
    const summary =
      changes.stage && changes.stage !== current.stage
        ? `moved ${current.name} to ${STAGES.find((s) => s.value === changes.stage)?.label}`
        : changes.status && changes.status !== current.status
          ? `marked ${current.name} ${changes.status.replace('_', ' ')}`
          : `updated project ${changes.name ?? current.name}`;
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'updated', entityType: 'project', entityId: id, summary });
  });
  publish(actor.orgId, { topics: ['projects', 'activity', 'tasks'], actorId: actor.userId });
  return getProject(actor.orgId, tz, id);
}

export async function deleteProject(actor: Actor, id: string) {
  const [row] = await db.select().from(P).where(and(eq(P.orgId, actor.orgId), eq(P.id, id)));
  if (!row) throw notFound('That project');
  await db.transaction(async (tx) => {
    await tx.delete(P).where(eq(P.id, id));
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'deleted', entityType: 'project', entityId: id, summary: `deleted project ${row.name}` });
  });
  publish(actor.orgId, { topics: ['projects', 'tasks', 'events', 'profit', 'activity'], actorId: actor.userId });
}

/** Active projects with deadlines in [from, to]. */
export async function projectDeadlines(orgId: string, from: string, to: string) {
  return db
    .select({ id: P.id, name: P.name, dueDate: P.dueDate })
    .from(P)
    .where(and(eq(P.orgId, orgId), inArray(P.status, ['planned', 'active']), sql`${P.dueDate} between ${from} and ${to}`))
    .orderBy(asc(P.dueDate));
}

export async function overdueProjects(orgId: string, today: string) {
  return db
    .select({ id: P.id, name: P.name, dueDate: P.dueDate })
    .from(P)
    .where(and(eq(P.orgId, orgId), inArray(P.status, ['active', 'planned']), lt(P.dueDate, today)));
}
