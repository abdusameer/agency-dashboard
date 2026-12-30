// The CRM: contacts at each client, deals moving through the sales pipeline,
// and a log of every call, email, text and meeting. Everyone in the workspace
// sees and works the same pipeline; deleting deals is for owners and admins.
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql, type SQL } from 'drizzle-orm';
import { db, isUniqueViolation, schema, type Queryable, type Tx } from '../db/client.ts';
import { ApiError, forbidden, notFound } from '../http.ts';
import { logActivity } from './activity.ts';
import { assertMembers } from './members.ts';
import { publish } from '../realtime.ts';
import { OPEN_STAGES, dealServices, dealSources, defaultService, isClosedStage, stageLabel, wordsFor } from '../../shared/crm.ts';
import type { Actor } from './tasks.ts';
import type { Contact, Deal, DealBilling, DealService, DealSource, DealStage, Interaction, InteractionKind, PipelineSummary } from '../../shared/types.ts';

const C = schema.clients;
const K = schema.contacts;
const D = schema.deals;
const I = schema.interactions;

const invalid = (field: string, message: string) => new ApiError(422, 'invalid', message, { fields: { [field]: message } });

async function assertClientIn(q: Queryable, orgId: string, clientId: string) {
  const [c] = await q.select({ id: C.id, name: C.name, status: C.status }).from(C).where(and(eq(C.orgId, orgId), eq(C.id, clientId)));
  if (!c) throw invalid('clientId', 'Choose a client from this workspace.');
  return c;
}

async function assertContactOf(q: Queryable, orgId: string, clientId: string, contactId: string | null | undefined) {
  if (!contactId) return;
  const [k] = await q.select({ id: K.id }).from(K).where(and(eq(K.orgId, orgId), eq(K.clientId, clientId), eq(K.id, contactId)));
  if (!k) throw invalid('contactId', 'Choose a contact at this client.');
}

// ─── Contacts ────────────────────────────────────────────────────────────

const toContact = (r: typeof K.$inferSelect): Contact => ({
  id: r.id,
  clientId: r.clientId,
  name: r.name,
  email: r.email,
  phone: r.phone,
  role: r.role,
  isPrimary: r.isPrimary,
  createdAt: r.createdAt.toISOString(),
});

export async function listContacts(orgId: string, clientId: string): Promise<Contact[]> {
  const rows = await db
    .select()
    .from(K)
    .where(and(eq(K.orgId, orgId), eq(K.clientId, clientId)))
    .orderBy(desc(K.isPrimary), asc(sql`lower(${K.name})`));
  return rows.map(toContact);
}

/** Mirrors the primary contact onto the client row, which list views, exports and Lume read. */
export async function syncPrimaryContact(q: Queryable, clientId: string) {
  const [p] = await q.select({ name: K.name, email: K.email }).from(K).where(and(eq(K.clientId, clientId), eq(K.isPrimary, true)));
  await q
    .update(C)
    .set({ contactName: p?.name ?? null, contactEmail: p?.email ?? null })
    .where(eq(C.id, clientId));
}

export interface ContactInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  role?: string | null;
  isPrimary?: boolean;
}

/** Inserts a contact inside a transaction. The client's first contact always becomes primary. */
export async function insertContact(tx: Tx, actor: Actor, clientId: string, input: ContactInput) {
  const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(K).where(eq(K.clientId, clientId));
  const primary = n === 0 || input.isPrimary === true;
  if (primary) await tx.update(K).set({ isPrimary: false }).where(and(eq(K.clientId, clientId), eq(K.isPrimary, true)));
  const [row] = await tx
    .insert(K)
    .values({ orgId: actor.orgId, clientId, name: input.name, email: input.email ?? null, phone: input.phone ?? null, role: input.role ?? null, isPrimary: primary, createdBy: actor.userId })
    .returning();
  if (primary) await syncPrimaryContact(tx, clientId);
  return row;
}

export async function createContact(actor: Actor, clientId: string, input: ContactInput): Promise<Contact> {
  const row = await db.transaction(async (tx) => {
    const client = await assertClientIn(tx, actor.orgId, clientId);
    const r = await insertContact(tx, actor, clientId, input);
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'contact', entityId: r.id, summary: `added ${input.name} as a contact at ${client.name}` });
    return r;
  });
  publish(actor.orgId, { topics: ['clients', 'activity'], actorId: actor.userId });
  return toContact(row);
}

export async function updateContact(actor: Actor, id: string, patch: Partial<ContactInput>): Promise<Contact> {
  const row = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(K).where(and(eq(K.orgId, actor.orgId), eq(K.id, id))).for('update');
    if (!current) throw notFound('That contact');
    if (patch.isPrimary === false && current.isPrimary) throw invalid('isPrimary', 'Make someone else the primary contact instead.');
    if (patch.isPrimary === true && !current.isPrimary) await tx.update(K).set({ isPrimary: false }).where(and(eq(K.clientId, current.clientId), eq(K.isPrimary, true)));
    const set: Partial<typeof K.$inferInsert> = { updatedAt: new Date() };
    for (const k of ['name', 'email', 'phone', 'role', 'isPrimary'] as const) if (patch[k] !== undefined) (set as Record<string, unknown>)[k] = patch[k];
    const [r] = await tx.update(K).set(set).where(eq(K.id, id)).returning();
    await syncPrimaryContact(tx, current.clientId);
    return r;
  });
  publish(actor.orgId, { topics: ['clients', 'deals'], actorId: actor.userId });
  return toContact(row);
}

export async function deleteContact(actor: Actor, id: string) {
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(K).where(and(eq(K.orgId, actor.orgId), eq(K.id, id))).for('update');
    if (!current) throw notFound('That contact');
    await tx.delete(K).where(eq(K.id, id));
    if (current.isPrimary) {
      const [next] = await tx.select({ id: K.id }).from(K).where(eq(K.clientId, current.clientId)).orderBy(asc(K.createdAt)).limit(1);
      if (next) await tx.update(K).set({ isPrimary: true }).where(eq(K.id, next.id));
      await syncPrimaryContact(tx, current.clientId);
    }
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'deleted', entityType: 'contact', entityId: id, summary: `removed contact ${current.name}` });
  });
  publish(actor.orgId, { topics: ['clients', 'deals', 'activity'], actorId: actor.userId });
}

/** Keeps the client form's "contact name / email" fields working: they edit the primary contact. */
export async function upsertPrimaryFromClientForm(tx: Tx, actor: Actor, clientId: string, name: string | null | undefined, email: string | null | undefined) {
  if (name === undefined && email === undefined) return;
  const [p] = await tx.select().from(K).where(and(eq(K.clientId, clientId), eq(K.isPrimary, true)));
  if (p && name === null) {
    // Clearing the contact name removes the primary contact; the next one (if any) takes over.
    await tx.delete(K).where(eq(K.id, p.id));
    const [next] = await tx.select({ id: K.id }).from(K).where(eq(K.clientId, clientId)).orderBy(asc(K.createdAt)).limit(1);
    if (next) await tx.update(K).set({ isPrimary: true }).where(eq(K.id, next.id));
  } else if (p) {
    await tx
      .update(K)
      .set({ ...(name ? { name } : {}), ...(email !== undefined ? { email } : {}), updatedAt: new Date() })
      .where(eq(K.id, p.id));
  } else if (name || email) {
    await insertContact(tx, actor, clientId, { name: (name || email)!, email: email ?? null, isPrimary: true });
  }
  await syncPrimaryContact(tx, clientId);
}

// ─── Deals ───────────────────────────────────────────────────────────────

const dealSelect = {
  d: D,
  clientName: C.name,
  contactName: K.name,
  lastContactAt: sql<Date | null>`(select max(${I.occurredAt}) from ${I} where ${I.dealId} = ${D.id} and ${I.kind} <> 'note')`.mapWith((v) => (v ? new Date(v) : null)),
  clientOnHold: sql<boolean>`${C.onHoldAt} is not null`.mapWith(Boolean),
};

const toDeal = ({
  d,
  clientName,
  contactName,
  lastContactAt,
  clientOnHold,
}: {
  d: typeof D.$inferSelect;
  clientName: string | null;
  contactName: string | null;
  lastContactAt: Date | null;
  clientOnHold: boolean;
}): Deal => ({
  id: d.id,
  clientId: d.clientId,
  clientName: clientName ?? '',
  contactId: d.contactId,
  contactName,
  title: d.title,
  service: d.service as DealService,
  stage: d.stage as DealStage,
  valueCents: d.valueCents,
  billing: d.billing as DealBilling,
  source: d.source as DealSource,
  ownerId: d.ownerId,
  nextStep: d.nextStep,
  followUpOn: d.followUpOn,
  lostReason: d.lostReason,
  closedAt: d.closedAt?.toISOString() ?? null,
  projectId: d.projectId,
  lastContactAt: lastContactAt?.toISOString() ?? null,
  clientOnHold: !!clientOnHold,
  version: d.version,
  createdBy: d.createdBy,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
});

export interface DealQuery {
  stage?: string;
  clientId?: string;
  ownerId?: string;
  /** Only open deals (new → proposal). */
  open?: boolean;
  /** Open deals with a follow-up on or before this date. */
  followUpBy?: string;
  ids?: string[];
  limit?: number;
}

export async function listDeals(orgId: string, opts: DealQuery = {}): Promise<Deal[]> {
  const conds: SQL[] = [eq(D.orgId, orgId)];
  const stages = opts.stage?.split(',').filter(Boolean);
  if (stages?.length) conds.push(inArray(D.stage, stages));
  if (opts.open || opts.followUpBy) conds.push(inArray(D.stage, OPEN_STAGES));
  // Nobody chases a business that has put the work on hold.
  if (opts.followUpBy) conds.push(lte(D.followUpOn, opts.followUpBy), isNull(C.onHoldAt));
  if (opts.clientId) conds.push(eq(D.clientId, opts.clientId));
  if (opts.ownerId) conds.push(eq(D.ownerId, opts.ownerId));
  if (opts.ids) conds.push(inArray(D.id, opts.ids.length ? opts.ids : ['00000000-0000-0000-0000-000000000000']));
  const rows = await db
    .select(dealSelect)
    .from(D)
    .innerJoin(C, eq(C.id, D.clientId))
    .leftJoin(K, eq(K.id, D.contactId))
    .where(and(...conds))
    .orderBy(sql`${D.followUpOn} asc nulls last`, desc(D.updatedAt))
    .limit(Math.min(opts.limit ?? 500, 1000));
  return rows.map(toDeal);
}

export async function getDeal(orgId: string, id: string): Promise<Deal> {
  const [d] = await listDeals(orgId, { ids: [id] });
  if (!d) throw notFound('That deal');
  return d;
}

export interface DealInput {
  title: string;
  clientId?: string;
  contactId?: string | null;
  /** Defaults to the first choice for this kind of workspace. */
  service?: DealService;
  stage: DealStage;
  valueCents?: number | null;
  billing: DealBilling;
  source: DealSource;
  ownerId?: string | null;
  nextStep?: string | null;
  followUpOn?: string | null;
  lostReason?: string | null;
  newClientName?: string;
  newContactName?: string | null;
  newContactEmail?: string | null;
  newContactPhone?: string | null;
  idempotencyKey?: string;
}

/** The agency and app workspaces each have their own services and sources. */
function assertVocabulary(actor: Actor, input: { service?: DealService; source?: DealSource }) {
  if (input.service && !dealServices(actor.kind).some((s) => s.value === input.service)) throw invalid('service', 'Choose one of the listed options.');
  if (input.source && !dealSources(actor.kind).some((s) => s.value === input.source)) throw invalid('source', 'Choose one of the listed sources.');
}

/** Winning a deal makes the client an active client. */
async function markClientActive(tx: Tx, clientId: string) {
  await tx
    .update(C)
    .set({ status: 'active', updatedAt: new Date() })
    .where(and(eq(C.id, clientId), ne(C.status, 'active')));
}

export async function createDeal(actor: Actor, input: DealInput): Promise<{ deal: Deal; duplicate: boolean }> {
  assertVocabulary(actor, input);
  const w = wordsFor(actor.kind);
  if (input.idempotencyKey) {
    const [existing] = await db.select({ id: D.id }).from(D).where(and(eq(D.orgId, actor.orgId), eq(D.idempotencyKey, input.idempotencyKey)));
    if (existing) return { deal: await getDeal(actor.orgId, existing.id), duplicate: true };
  }
  const id = await db
    .transaction(async (tx) => {
      let clientId = input.clientId;
      let clientName: string;
      let contactId = input.contactId ?? null;
      if (input.newClientName) {
        const [c] = await tx.insert(C).values({ orgId: actor.orgId, name: input.newClientName, status: 'lead', createdBy: actor.userId }).returning({ id: C.id, name: C.name });
        clientId = c.id;
        clientName = c.name;
        await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'client', entityId: c.id, summary: actor.kind === 'app' ? `added ${c.name}` : `added lead ${c.name}` });
      } else {
        clientName = (await assertClientIn(tx, actor.orgId, clientId!)).name;
        await assertContactOf(tx, actor.orgId, clientId!, contactId);
      }
      if (input.newContactName || input.newContactEmail || input.newContactPhone) {
        const k = await insertContact(tx, actor, clientId!, { name: (input.newContactName || input.newContactEmail || input.newContactPhone)!, email: input.newContactEmail ?? null, phone: input.newContactPhone ?? null });
        contactId = k.id;
      }
      if (input.ownerId) await assertMembers(tx, actor.orgId, [input.ownerId], 'ownerId');
      const closed = isClosedStage(input.stage);
      const [d] = await tx
        .insert(D)
        .values({
          orgId: actor.orgId,
          clientId: clientId!,
          contactId,
          title: input.title,
          service: input.service ?? defaultService(actor.kind),
          stage: input.stage,
          valueCents: input.valueCents ?? null,
          billing: input.billing,
          source: input.source,
          ownerId: input.ownerId === undefined ? actor.userId : input.ownerId,
          nextStep: input.nextStep ?? null,
          followUpOn: input.followUpOn ?? null,
          lostReason: input.stage === 'lost' ? (input.lostReason ?? null) : null,
          closedAt: closed ? new Date() : null,
          idempotencyKey: input.idempotencyKey ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        })
        .returning({ id: D.id });
      if (input.stage === 'won') await markClientActive(tx, clientId!);
      await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'deal', entityId: d.id, summary: `added ${w.deal} ${input.title} for ${clientName}` });
      return d.id;
    })
    .catch((err) => {
      if (isUniqueViolation(err, 'client_org_name_uq')) throw invalid('newClientName', `${actor.kind === 'app' ? 'Someone' : 'A client'} with that name already exists. Choose ${actor.kind === 'app' ? 'them' : 'it'} from the list instead.`);
      if (input.idempotencyKey && isUniqueViolation(err, 'deal_idempotency_uq')) return null;
      throw err;
    });
  if (id === null) {
    const [existing] = await db.select({ id: D.id }).from(D).where(and(eq(D.orgId, actor.orgId), eq(D.idempotencyKey, input.idempotencyKey!)));
    return { deal: await getDeal(actor.orgId, existing.id), duplicate: true };
  }
  publish(actor.orgId, { topics: ['deals', 'clients', 'activity'], actorId: actor.userId });
  return { deal: await getDeal(actor.orgId, id), duplicate: false };
}

export type DealChanges = Partial<Pick<DealInput, 'title' | 'contactId' | 'service' | 'stage' | 'valueCents' | 'billing' | 'source' | 'ownerId' | 'nextStep' | 'followUpOn' | 'lostReason'>>;

export async function updateDeal(actor: Actor, id: string, version: number, changes: DealChanges): Promise<Deal> {
  assertVocabulary(actor, changes);
  const w = wordsFor(actor.kind);
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ d: D, clientName: C.name })
      .from(D)
      .innerJoin(C, eq(C.id, D.clientId))
      .where(and(eq(D.orgId, actor.orgId), eq(D.id, id)))
      .for('update', { of: D });
    if (!current) throw notFound('That deal');
    const cur = current.d;
    if (cur.version !== version) throw new ApiError(409, 'conflict', `A teammate changed this ${w.deal} while you were editing. Reload to see their change.`);
    if (changes.contactId !== undefined) await assertContactOf(tx, actor.orgId, cur.clientId, changes.contactId);
    if (changes.ownerId) await assertMembers(tx, actor.orgId, [changes.ownerId], 'ownerId');
    const set: Partial<typeof D.$inferInsert> = { version: cur.version + 1, updatedBy: actor.userId, updatedAt: new Date() };
    for (const [k, v] of Object.entries(changes)) if (v !== undefined) (set as Record<string, unknown>)[k] = v;
    const nextStage = (changes.stage ?? cur.stage) as DealStage;
    const stageChanged = changes.stage !== undefined && changes.stage !== cur.stage;
    if (stageChanged) set.closedAt = isClosedStage(nextStage) ? new Date() : null;
    if (nextStage !== 'lost') set.lostReason = null;
    await tx.update(D).set(set).where(eq(D.id, id));
    if (stageChanged && nextStage === 'won') await markClientActive(tx, cur.clientId);
    const title = changes.title ?? cur.title;
    const summary = !stageChanged
      ? `updated ${w.deal} ${title}`
      : nextStage === 'won'
        ? actor.kind === 'app'
          ? `moved ${title} to ${stageLabel('won', actor.kind)}`
          : `won ${title} with ${current.clientName}`
        : nextStage === 'lost' && actor.kind !== 'app'
          ? `marked ${title} lost`
          : `moved ${title} to ${stageLabel(nextStage, actor.kind)}`;
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'updated', entityType: 'deal', entityId: id, summary });
  });
  publish(actor.orgId, { topics: ['deals', 'clients', 'activity'], actorId: actor.userId });
  return getDeal(actor.orgId, id);
}

export async function deleteDeal(actor: Actor, id: string) {
  const [row] = await db.select().from(D).where(and(eq(D.orgId, actor.orgId), eq(D.id, id)));
  if (!row) throw notFound('That deal');
  await db.transaction(async (tx) => {
    await tx.delete(D).where(eq(D.id, id));
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'deleted', entityType: 'deal', entityId: id, summary: `deleted ${wordsFor(actor.kind).deal} ${row.title}` });
  });
  publish(actor.orgId, { topics: ['deals', 'clients', 'activity'], actorId: actor.userId });
}

/** Totals for the pipeline header and the dashboard. `monthStart` and `today` are in the viewer's time zone. */
export async function pipelineSummary(orgId: string, today: string, monthStart: string, tz: string): Promise<PipelineSummary> {
  const open = sql`${D.stage} in ('new', 'contacted', 'audit', 'proposal')`;
  const wonThisMonth = sql`${D.stage} = 'won' and (${D.closedAt} at time zone ${tz})::date >= ${monthStart}::date`;
  const [r] = await db
    .select({
      openCount: sql<number>`count(*) filter (where ${open})`.mapWith(Number),
      openOneTime: sql<number>`coalesce(sum(${D.valueCents}) filter (where ${open} and ${D.billing} = 'one_time'), 0)`.mapWith(Number),
      openMonthly: sql<number>`coalesce(sum(${D.valueCents}) filter (where ${open} and ${D.billing} = 'monthly'), 0)`.mapWith(Number),
      wonCount: sql<number>`count(*) filter (where ${wonThisMonth})`.mapWith(Number),
      wonOneTime: sql<number>`coalesce(sum(${D.valueCents}) filter (where ${wonThisMonth} and ${D.billing} = 'one_time'), 0)`.mapWith(Number),
      wonMonthly: sql<number>`coalesce(sum(${D.valueCents}) filter (where ${wonThisMonth} and ${D.billing} = 'monthly'), 0)`.mapWith(Number),
      due: sql<number>`count(*) filter (where ${open} and ${D.followUpOn} <= ${today} and ${C.onHoldAt} is null)`.mapWith(Number),
    })
    .from(D)
    .innerJoin(C, eq(C.id, D.clientId))
    .where(eq(D.orgId, orgId));
  return {
    openCount: r.openCount,
    openOneTimeCents: r.openOneTime,
    openMonthlyCents: r.openMonthly,
    wonThisMonthCount: r.wonCount,
    wonThisMonthOneTimeCents: r.wonOneTime,
    wonThisMonthMonthlyCents: r.wonMonthly,
    followUpsDue: r.due,
  };
}

// ─── Interactions ────────────────────────────────────────────────────────

const toInteraction = (r: { i: typeof I.$inferSelect; clientName: string | null; dealTitle: string | null; contactName: string | null }): Interaction => ({
  id: r.i.id,
  clientId: r.i.clientId,
  clientName: r.clientName ?? '',
  dealId: r.i.dealId,
  dealTitle: r.dealTitle,
  contactId: r.i.contactId,
  contactName: r.contactName,
  kind: r.i.kind as InteractionKind,
  summary: r.i.summary,
  occurredAt: r.i.occurredAt.toISOString(),
  createdBy: r.i.createdBy,
  createdAt: r.i.createdAt.toISOString(),
});

export async function listInteractions(orgId: string, opts: { clientId?: string; dealId?: string; ids?: string[]; limit?: number } = {}): Promise<Interaction[]> {
  const conds: SQL[] = [eq(I.orgId, orgId)];
  if (opts.clientId) conds.push(eq(I.clientId, opts.clientId));
  if (opts.dealId) conds.push(eq(I.dealId, opts.dealId));
  if (opts.ids) conds.push(inArray(I.id, opts.ids.length ? opts.ids : ['00000000-0000-0000-0000-000000000000']));
  const rows = await db
    .select({ i: I, clientName: C.name, dealTitle: D.title, contactName: K.name })
    .from(I)
    .innerJoin(C, eq(C.id, I.clientId))
    .leftJoin(D, eq(D.id, I.dealId))
    .leftJoin(K, eq(K.id, I.contactId))
    .where(and(...conds))
    .orderBy(desc(I.occurredAt), desc(I.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
  return rows.map(toInteraction);
}

export interface InteractionInput {
  clientId: string;
  dealId?: string | null;
  contactId?: string | null;
  kind: InteractionKind;
  summary: string;
  occurredAt?: string;
  followUpOn?: string | null;
}

export async function createInteraction(actor: Actor, input: InteractionInput): Promise<Interaction> {
  const id = await db.transaction(async (tx) => {
    const client = await assertClientIn(tx, actor.orgId, input.clientId);
    await assertContactOf(tx, actor.orgId, input.clientId, input.contactId);
    if (input.dealId) {
      const [d] = await tx.select({ id: D.id, version: D.version }).from(D).where(and(eq(D.orgId, actor.orgId), eq(D.clientId, input.clientId), eq(D.id, input.dealId)));
      if (!d) throw invalid('dealId', `Choose a ${wordsFor(actor.kind).deal} with this ${wordsFor(actor.kind).client}.`);
      if (input.followUpOn !== undefined)
        await tx.update(D).set({ followUpOn: input.followUpOn, version: d.version + 1, updatedBy: actor.userId, updatedAt: new Date() }).where(eq(D.id, d.id));
    } else if (input.followUpOn) throw invalid('followUpOn', `Pick a ${wordsFor(actor.kind).deal} to set its next follow-up.`);
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    if (occurredAt.getTime() > Date.now() + 5 * 60_000) throw invalid('occurredAt', 'Log things that already happened. Use the calendar for what’s coming up.');
    const [r] = await tx
      .insert(I)
      .values({ orgId: actor.orgId, clientId: input.clientId, dealId: input.dealId ?? null, contactId: input.contactId ?? null, kind: input.kind, summary: input.summary, occurredAt, createdBy: actor.userId })
      .returning({ id: I.id });
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'interaction', entityId: r.id, summary: `logged a ${input.kind} with ${client.name}` });
    return r.id;
  });
  publish(actor.orgId, { topics: ['deals', 'clients', 'activity'], actorId: actor.userId });
  const [row] = await listInteractions(actor.orgId, { ids: [id] });
  return row;
}

export async function deleteInteraction(actor: Actor, id: string, canDeleteAny: boolean) {
  const [row] = await db.select().from(I).where(and(eq(I.orgId, actor.orgId), eq(I.id, id)));
  if (!row) throw notFound('That log entry');
  if (row.createdBy !== actor.userId && !canDeleteAny) throw forbidden('Only the person who logged this, or an owner or admin, can delete it.');
  await db.delete(I).where(eq(I.id, id));
  publish(actor.orgId, { topics: ['deals', 'clients'], actorId: actor.userId });
}

// ─── Per-client figures for the client list ─────────────────────────────

export async function clientCrmStats(orgId: string, clientIds: string[]) {
  if (clientIds.length === 0) return new Map<string, { openDeals: number; lastTouchAt: string | null }>();
  const [deals, touches] = await Promise.all([
    db
      .select({ clientId: D.clientId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(D)
      .where(and(eq(D.orgId, orgId), inArray(D.clientId, clientIds), inArray(D.stage, OPEN_STAGES)))
      .groupBy(D.clientId),
    db
      .select({ clientId: I.clientId, at: sql<Date>`max(${I.occurredAt})` })
      .from(I)
      .where(and(eq(I.orgId, orgId), inArray(I.clientId, clientIds)))
      .groupBy(I.clientId),
  ]);
  const out = new Map<string, { openDeals: number; lastTouchAt: string | null }>();
  for (const id of clientIds) out.set(id, { openDeals: 0, lastTouchAt: null });
  for (const d of deals) out.get(d.clientId)!.openDeals = d.n;
  for (const t of touches) out.get(t.clientId)!.lastTouchAt = t.at ? new Date(t.at).toISOString() : null;
  return out;
}

