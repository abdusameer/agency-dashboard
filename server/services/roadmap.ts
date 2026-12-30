// The roadmap (features, improvements and bugs) and the feedback behind it,
// for app workspaces. Edits carry the version they started from, so the two
// founders never silently overwrite each other.
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { db, isUniqueViolation, schema } from '../db/client.ts';
import { ApiError, forbidden, notFound } from '../http.ts';
import { publish } from '../realtime.ts';
import { featureStageLabel, type FeatureStage } from '../../shared/roadmap.ts';
import type { Feature, FeatureDetail, Feedback } from '../../shared/types.ts';
import { logActivity } from './activity.ts';
import { assertMembers } from './members.ts';
import type { Actor } from './tasks.ts';

const F = schema.features;
const B = schema.feedback;
const C = schema.clients;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const short = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
};
const changed = (what: string) => new ApiError(409, 'conflict', `Someone changed this ${what} while you were editing it. Reload to see their change.`);

// ─── Roadmap ─────────────────────────────────────────────────────────────

const featureSelect = {
  f: F,
  // Names written out: Drizzle drops the table name in a one-table select, and
  // a bare "id" in here would mean the feedback's own.
  feedbackCount: sql<number>`(select count(*) from "feedback" b where b."feature_id" = "features"."id" and b."org_id" = "features"."org_id")`.mapWith(Number),
};
const toFeature = ({ f, feedbackCount }: { f: typeof F.$inferSelect; feedbackCount: number }): Feature => ({
  id: f.id,
  title: f.title,
  details: f.details,
  kind: f.kind as Feature['kind'],
  stage: f.stage as FeatureStage,
  priority: f.priority as Feature['priority'],
  ownerId: f.ownerId,
  targetDate: f.targetDate,
  shippedAt: f.shippedAt?.toISOString() ?? null,
  feedbackCount,
  version: f.version,
  createdBy: f.createdBy,
  createdAt: f.createdAt.toISOString(),
  updatedAt: f.updatedAt.toISOString(),
});

/** High priority first, then soonest target date, then most recently changed. */
export async function listFeatures(orgId: string, opts: { stages?: FeatureStage[]; ids?: string[]; limit?: number } = {}): Promise<Feature[]> {
  const conds: SQL[] = [eq(F.orgId, orgId)];
  if (opts.stages?.length) conds.push(inArray(F.stage, opts.stages));
  if (opts.ids) conds.push(inArray(F.id, opts.ids));
  const rows = await db
    .select(featureSelect)
    .from(F)
    .where(and(...conds))
    .orderBy(sql`case ${F.priority} when 'high' then 0 when 'medium' then 1 else 2 end`, sql`${F.targetDate} asc nulls last`, desc(F.updatedAt))
    .limit(Math.min(opts.limit ?? 500, 1000));
  return rows.map(toFeature);
}

async function oneFeature(orgId: string, id: string): Promise<Feature> {
  const [f] = await listFeatures(orgId, { ids: [id] });
  if (!f) throw notFound('That roadmap item');
  return f;
}

export async function getFeature(orgId: string, id: string): Promise<FeatureDetail> {
  const f = await oneFeature(orgId, id);
  return { ...f, feedback: await listFeedback(orgId, { featureId: id }) };
}

export interface FeatureInput {
  title: string;
  details: string;
  kind: Feature['kind'];
  stage: FeatureStage;
  priority: Feature['priority'];
  ownerId?: string | null;
  targetDate?: string | null;
  idempotencyKey?: string;
}

export async function createFeature(actor: Actor, input: FeatureInput): Promise<Feature> {
  const { idempotencyKey, ...fields } = input;
  let id: string;
  try {
    id = await db.transaction(async (tx) => {
      if (input.ownerId) await assertMembers(tx, actor.orgId, [input.ownerId], 'ownerId');
      const [r] = await tx
        .insert(F)
        .values({ ...fields, orgId: actor.orgId, shippedAt: input.stage === 'shipped' ? new Date() : null, idempotencyKey: idempotencyKey ?? null, createdBy: actor.userId, updatedBy: actor.userId })
        .returning({ id: F.id });
      await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'feature', entityId: r.id, summary: `added ${short(input.title)} to the roadmap` });
      return r.id;
    });
  } catch (err) {
    // A retried request (same idempotency key) returns the item it already created.
    if (!idempotencyKey || !isUniqueViolation(err, 'feature_idempotency_uq')) throw err;
    const [existing] = await db.select({ id: F.id }).from(F).where(and(eq(F.orgId, actor.orgId), eq(F.idempotencyKey, idempotencyKey)));
    if (!existing) throw err;
    return oneFeature(actor.orgId, existing.id);
  }
  publish(actor.orgId, { topics: ['roadmap', 'activity'], actorId: actor.userId });
  return oneFeature(actor.orgId, id);
}

export async function updateFeature(actor: Actor, id: string, version: number, changes: Partial<Omit<FeatureInput, 'idempotencyKey'>>): Promise<Feature> {
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(F).where(and(eq(F.orgId, actor.orgId), eq(F.id, id))).for('update');
    if (!cur) throw notFound('That roadmap item');
    if (cur.version !== version) throw changed('roadmap item');
    if (changes.ownerId) await assertMembers(tx, actor.orgId, [changes.ownerId], 'ownerId');
    const moved = changes.stage !== undefined && changes.stage !== cur.stage;
    await tx
      .update(F)
      .set({ ...changes, ...(moved ? { shippedAt: changes.stage === 'shipped' ? new Date() : null } : {}), version: cur.version + 1, updatedBy: actor.userId, updatedAt: new Date() })
      .where(eq(F.id, id));
    const title = short(changes.title ?? cur.title);
    const summary = !moved ? `updated ${title} on the roadmap` : changes.stage === 'shipped' ? `shipped ${title}` : `moved ${title} to ${featureStageLabel(changes.stage!)}`;
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'updated', entityType: 'feature', entityId: id, summary });
  });
  publish(actor.orgId, { topics: ['roadmap', 'activity'], actorId: actor.userId });
  return oneFeature(actor.orgId, id);
}

/** The person who added it, or an owner or admin. Its feedback stays, unlinked. */
export async function deleteFeature(actor: Actor, id: string) {
  const f = await oneFeature(actor.orgId, id);
  if (f.createdBy !== actor.userId && !actor.canDeleteAny) throw forbidden('Only the person who added this, or an owner or admin, can delete it.');
  await db.transaction(async (tx) => {
    await tx.delete(F).where(and(eq(F.orgId, actor.orgId), eq(F.id, id)));
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'deleted', entityType: 'feature', entityId: id, summary: `removed ${short(f.title)} from the roadmap` });
  });
  publish(actor.orgId, { topics: ['roadmap', 'activity'], actorId: actor.userId });
}

// ─── Feedback ────────────────────────────────────────────────────────────

export async function listFeedback(orgId: string, opts: { status?: Feedback['status']; featureId?: string; clientId?: string; ids?: string[]; limit?: number } = {}): Promise<Feedback[]> {
  const conds: SQL[] = [eq(B.orgId, orgId)];
  if (opts.status) conds.push(eq(B.status, opts.status));
  if (opts.featureId) conds.push(eq(B.featureId, opts.featureId));
  if (opts.clientId) conds.push(eq(B.clientId, opts.clientId));
  if (opts.ids) conds.push(inArray(B.id, opts.ids));
  const rows = await db
    .select({ b: B, clientName: C.name, featureTitle: F.title })
    .from(B)
    .leftJoin(C, and(eq(C.id, B.clientId), eq(C.orgId, orgId)))
    .leftJoin(F, and(eq(F.id, B.featureId), eq(F.orgId, orgId)))
    .where(and(...conds))
    .orderBy(desc(B.createdAt))
    .limit(Math.min(opts.limit ?? 300, 1000));
  return rows.map(({ b, clientName, featureTitle }) => ({
    id: b.id,
    body: b.body,
    kind: b.kind as Feedback['kind'],
    status: b.status as Feedback['status'],
    clientId: b.clientId,
    clientName,
    featureId: b.featureId,
    featureTitle,
    version: b.version,
    createdBy: b.createdBy,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  }));
}

async function oneFeedback(orgId: string, id: string): Promise<Feedback> {
  const [b] = await listFeedback(orgId, { ids: [id] });
  if (!b) throw notFound('That feedback');
  return b;
}

export interface FeedbackInput {
  body: string;
  kind: Feedback['kind'];
  status: Feedback['status'];
  clientId?: string | null;
  featureId?: string | null;
  idempotencyKey?: string;
}

/** Links may only point at records in the same workspace. */
async function assertLinks(tx: Tx, orgId: string, input: { clientId?: string | null; featureId?: string | null }) {
  if (input.clientId) {
    const [c] = await tx.select({ id: C.id }).from(C).where(and(eq(C.orgId, orgId), eq(C.id, input.clientId)));
    if (!c) throw new ApiError(422, 'invalid', 'Choose someone in this workspace.', { fields: { clientId: 'That person isn’t in this workspace.' } });
  }
  if (input.featureId) {
    const [f] = await tx.select({ id: F.id }).from(F).where(and(eq(F.orgId, orgId), eq(F.id, input.featureId)));
    if (!f) throw new ApiError(422, 'invalid', 'Choose an item on this roadmap.', { fields: { featureId: 'That item isn’t on this roadmap.' } });
  }
}

export async function createFeedback(actor: Actor, input: FeedbackInput): Promise<Feedback> {
  const { idempotencyKey, ...fields } = input;
  let id: string;
  try {
    id = await db.transaction(async (tx) => {
      await assertLinks(tx, actor.orgId, input);
      const [r] = await tx.insert(B).values({ ...fields, orgId: actor.orgId, idempotencyKey: idempotencyKey ?? null, createdBy: actor.userId, updatedBy: actor.userId }).returning({ id: B.id });
      await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'created', entityType: 'feedback', entityId: r.id, summary: `added feedback: ${short(input.body)}` });
      return r.id;
    });
  } catch (err) {
    if (!idempotencyKey || !isUniqueViolation(err, 'feedback_idempotency_uq')) throw err;
    const [existing] = await db.select({ id: B.id }).from(B).where(and(eq(B.orgId, actor.orgId), eq(B.idempotencyKey, idempotencyKey)));
    if (!existing) throw err;
    return oneFeedback(actor.orgId, existing.id);
  }
  publish(actor.orgId, { topics: ['roadmap', 'activity'], actorId: actor.userId });
  return oneFeedback(actor.orgId, id);
}

export async function updateFeedback(actor: Actor, id: string, version: number, changes: Partial<Omit<FeedbackInput, 'idempotencyKey'>>): Promise<Feedback> {
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(B).where(and(eq(B.orgId, actor.orgId), eq(B.id, id))).for('update');
    if (!cur) throw notFound('That feedback');
    if (cur.version !== version) throw changed('feedback');
    await assertLinks(tx, actor.orgId, changes);
    await tx.update(B).set({ ...changes, version: cur.version + 1, updatedBy: actor.userId, updatedAt: new Date() }).where(eq(B.id, id));
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'updated', entityType: 'feedback', entityId: id, summary: `updated feedback: ${short(changes.body ?? cur.body)}` });
  });
  publish(actor.orgId, { topics: ['roadmap', 'activity'], actorId: actor.userId });
  return oneFeedback(actor.orgId, id);
}

export async function deleteFeedback(actor: Actor, id: string) {
  const b = await oneFeedback(actor.orgId, id);
  if (b.createdBy !== actor.userId && !actor.canDeleteAny) throw forbidden('Only the person who added this, or an owner or admin, can delete it.');
  await db.transaction(async (tx) => {
    await tx.delete(B).where(and(eq(B.orgId, actor.orgId), eq(B.id, id)));
    await logActivity(tx, { orgId: actor.orgId, actorId: actor.userId, verb: 'deleted', entityType: 'feedback', entityId: id, summary: `deleted feedback: ${short(b.body)}` });
  });
  publish(actor.orgId, { topics: ['roadmap', 'activity'], actorId: actor.userId });
}
