import { createHash, randomBytes } from 'node:crypto';
import { and, asc, count, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { db, isUniqueViolation, schema } from '../db/client.ts';
import { ApiError, forbidden, notFound } from '../http.ts';
import { logActivity } from './activity.ts';
import { notify } from './notifications.ts';
import { publish } from '../realtime.ts';
import { sendMail, templates } from '../mail/mailer.ts';
import { APP_URL, canEmail, devOutboxEnabled, isProd } from '../env.ts';
import type { InvitationRow, InviteLookup, InviteResult, PendingInvitation } from '../../shared/types.ts';
import type { Role } from '../../shared/permissions.ts';
import type { WorkspaceKind } from '../../shared/crm.ts';

const INVITE_DAYS = 7;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

// ─── Company workspace ──────────────────────────────────────

export const COMPANY_NAME = 'Lumera Creative';

function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace'
  );
}

/** Only owners of the agency workspace; an app's co-founder can't add more. */
export const canCreateWorkspace = (all: { org: { kind: string; isDemo: boolean }; role: string }[]) => all.some((m) => m.role === 'owner' && m.org.kind === 'agency' && !m.org.isDemo);

export async function createWorkspace(userId: string, input: { name: string; timezone: string; isDemo?: boolean; kind?: WorkspaceKind; about?: string | null }) {
  const base = slugify(input.name);
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString('hex')}`;
    try {
      return await db.transaction(async (tx) => {
        const [org] = await tx.insert(schema.organizations).values({ name: input.name, slug, timezone: input.timezone, isDemo: input.isDemo ?? false, kind: input.kind ?? 'agency', about: input.about ?? null }).returning();
        await tx.insert(schema.memberships).values({ orgId: org.id, userId, role: 'owner' });
        await tx.update(schema.profiles).set({ activeOrgId: org.id }).where(eq(schema.profiles.userId, userId));
        await logActivity(tx, { orgId: org.id, actorId: userId, verb: 'created', entityType: 'workspace', entityId: org.id, summary: `created the ${input.name} workspace` });
        return org;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new ApiError(409, 'conflict', 'Couldn’t create a unique workspace address. Try a different name.');
}

// ─── Invitations ─────────────────────────────────────────────────────────

export async function listInvitations(orgId: string): Promise<InvitationRow[]> {
  const rows = await db
    .select({ i: schema.invitations, inviter: schema.user.name })
    .from(schema.invitations)
    .leftJoin(schema.user, eq(schema.user.id, schema.invitations.invitedBy))
    .where(and(eq(schema.invitations.orgId, orgId), isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt)))
    .orderBy(asc(schema.invitations.createdAt));
  const now = Date.now();
  return rows.map(({ i, inviter }) => ({
    id: i.id,
    email: i.email,
    role: i.role as Role,
    invitedBy: inviter,
    createdAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
    expired: i.expiresAt.getTime() < now,
  }));
}

const inviteLink = (token: string) => `${APP_URL}/invite/${token}`;

async function sendInvite(orgId: string, inviterId: string, email: string, role: string, token: string) {
  const [[org], [inviter]] = await Promise.all([
    db.select({ name: schema.organizations.name }).from(schema.organizations).where(eq(schema.organizations.id, orgId)),
    db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, inviterId)),
  ]);
  await sendMail(templates.invite(email, org.name, inviter?.name ?? 'A teammate', role, inviteLink(token)));
}

/**
 * Creates an invitation and emails its link. Without an email provider the
 * link is returned once instead, for the person inviting to share. Only its
 * hash is stored, so a lost link means making a new one.
 */
export async function invite(orgId: string, actorId: string, email: string, role: 'admin' | 'member'): Promise<InviteResult> {
  const [already] = await db
    .select({ id: schema.user.id })
    .from(schema.memberships)
    .innerJoin(schema.user, eq(schema.user.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.orgId, orgId), eq(schema.user.email, email)));
  if (already) throw new ApiError(409, 'already_member', `${email} is already in this workspace.`, { fields: { email: 'Already a member.' } });
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000);
  const id = await db.transaction(async (tx) => {
    // Re-inviting replaces the open invitation (and its link).
    await tx
      .update(schema.invitations)
      .set({ revokedAt: new Date() })
      .where(and(eq(schema.invitations.orgId, orgId), eq(schema.invitations.email, email), isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt)));
    const [row] = await tx.insert(schema.invitations).values({ orgId, email, role, tokenHash: hashToken(token), invitedBy: actorId, expiresAt, linkShown: !canEmail }).returning({ id: schema.invitations.id });
    await logActivity(tx, { orgId, actorId, verb: 'invited', entityType: 'invitation', entityId: row.id, summary: `invited ${email} as ${role}` });
    return row.id;
  });
  try {
    if (canEmail || devOutboxEnabled) await sendInvite(orgId, actorId, email, role, token);
  } catch {
    throw new ApiError(502, 'mail_failed', 'The invitation was saved but the email could not be sent. Try “Resend” in a moment.', { retryable: true });
  }
  publish(orgId, { topics: ['members'], actorId });
  return { id, emailed: canEmail, link: canEmail ? null : inviteLink(token) };
}

export async function resendInvite(orgId: string, actorId: string, id: string) {
  const [row] = await db.select().from(schema.invitations).where(and(eq(schema.invitations.orgId, orgId), eq(schema.invitations.id, id), isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt)));
  if (!row) throw notFound('That invitation');
  return invite(orgId, actorId, row.email, row.role as 'admin' | 'member');
}

export async function revokeInvite(orgId: string, actorId: string, id: string) {
  const res = await db
    .update(schema.invitations)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.invitations.orgId, orgId), eq(schema.invitations.id, id), isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt)))
    .returning({ email: schema.invitations.email });
  if (res.length === 0) throw notFound('That invitation');
  await logActivity(db, { orgId, actorId, verb: 'revoked', entityType: 'invitation', entityId: id, summary: `cancelled the invitation for ${res[0].email}` });
  publish(orgId, { topics: ['members'], actorId });
}

async function inviteByToken(token: string) {
  const [row] = await db
    .select({ i: schema.invitations, orgName: schema.organizations.name, orgKind: schema.organizations.kind, inviter: schema.user.name })
    .from(schema.invitations)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.invitations.orgId))
    .leftJoin(schema.user, eq(schema.user.id, schema.invitations.invitedBy))
    .where(and(eq(schema.invitations.tokenHash, hashToken(token)), isProd ? eq(schema.organizations.isDemo, false) : undefined));
  return row ?? null;
}

export async function lookupInvite(token: string): Promise<InviteLookup> {
  const row = await inviteByToken(token);
  if (!row) throw notFound('That invitation');
  const status = row.i.acceptedAt ? 'accepted' : row.i.revokedAt ? 'revoked' : row.i.expiresAt.getTime() < Date.now() ? 'expired' : 'open';
  return { status, orgName: row.orgName, orgKind: row.orgKind as WorkspaceKind, email: row.i.email, role: row.i.role as Role, invitedBy: row.inviter };
}

async function acceptInvitation(invitation: typeof schema.invitations.$inferSelect, user: { id: string; email: string; name: string }, viaLink: boolean) {
  if (invitation.acceptedAt || invitation.revokedAt) throw new ApiError(410, 'invite_closed', 'This invitation is no longer active. Ask an admin to send a new one.');
  if (invitation.expiresAt.getTime() < Date.now()) throw new ApiError(410, 'invite_expired', 'This invitation has expired. Ask an admin to send a new one.');
  if (invitation.email !== user.email.toLowerCase())
    throw new ApiError(403, 'wrong_account', `This invitation is for ${invitation.email}. Sign in with that email address to accept it.`);
  await db.transaction(async (tx) => {
    const claimed = await tx.update(schema.invitations)
      .set({ acceptedAt: new Date(), acceptedBy: user.id })
      .where(and(eq(schema.invitations.id, invitation.id), isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt), gt(schema.invitations.expiresAt, new Date())))
      .returning({ id: schema.invitations.id });
    if (!claimed.length) throw new ApiError(410, 'invite_closed', 'This invitation is no longer active.');
    // Opening an emailed link proves the person can read that inbox. A link
    // the inviter saw proves nothing, so the address stays unconfirmed.
    if (viaLink && !invitation.linkShown) await tx.update(schema.user).set({ emailVerified: true, updatedAt: new Date() }).where(eq(schema.user.id, user.id));
    await tx.insert(schema.memberships).values({ orgId: invitation.orgId, userId: user.id, role: invitation.role }).onConflictDoNothing();
    await tx.update(schema.profiles).set({ activeOrgId: invitation.orgId }).where(eq(schema.profiles.userId, user.id));
    await logActivity(tx, { orgId: invitation.orgId, actorId: user.id, verb: 'joined', entityType: 'member', entityId: user.id, summary: `joined the workspace as ${invitation.role}` });
  });
  publish(invitation.orgId, { topics: ['members', 'activity'], actorId: user.id });
  if (invitation.invitedBy)
    await notify({ orgId: invitation.orgId, userIds: [invitation.invitedBy], kind: 'invite_accepted', title: `${user.name} joined the workspace`, link: '/app/settings/workspace', dedupeKey: `joined:${invitation.id}` });
  return invitation.orgId;
}

export async function acceptByToken(token: string, user: { id: string; email: string; name: string }) {
  const row = await inviteByToken(token);
  if (!row) throw notFound('That invitation');
  return acceptInvitation(row.i, user, true);
}

/** Accepting from the pending screen needs a confirmed email; otherwise use the emailed link. */
export async function acceptById(id: string, user: { id: string; email: string; name: string; emailVerified: boolean }) {
  const [row] = await db.select().from(schema.invitations).where(eq(schema.invitations.id, id));
  if (!row) throw notFound('That invitation');
  if (!user.emailVerified) throw new ApiError(403, 'use_link', 'Open the invitation link you were sent to join.');
  return acceptInvitation(row, user, false);
}

/**
 * Open invitations for the pending-access screen. Shown only for confirmed
 * emails: accounts are created without confirmation, so an unconfirmed
 * address proves nothing. Those people join through the emailed link.
 */
export async function pendingInvitationsFor(email: string, emailVerified: boolean): Promise<PendingInvitation[]> {
  if (!emailVerified) return [];
  const rows = await db
    .select({ i: schema.invitations, orgName: schema.organizations.name, inviter: schema.user.name })
    .from(schema.invitations)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.invitations.orgId))
    .leftJoin(schema.user, eq(schema.user.id, schema.invitations.invitedBy))
    .where(and(eq(schema.invitations.email, email.toLowerCase()), isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt), gt(schema.invitations.expiresAt, new Date())));
  return rows.map(({ i, orgName, inviter }) => ({ id: i.id, orgName, role: i.role as Role, invitedBy: inviter, expiresAt: i.expiresAt.toISOString() }));
}

// ─── Members ─────────────────────────────────────────────────────────────

async function ownerCount(orgId: string) {
  const [{ n }] = await db.select({ n: count() }).from(schema.memberships).where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.role, 'owner')));
  return Number(n);
}

export async function changeRole(orgId: string, actor: { id: string; role: Role }, targetId: string, role: Role) {
  const [target] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.userId, targetId)));
  if (!target) throw notFound('That member');
  if (target.role === role) return;
  const touchesOwner = target.role === 'owner' || role === 'owner';
  if (touchesOwner && actor.role !== 'owner') throw forbidden('Only an owner can grant or remove the owner role.');
  if (target.role === 'owner' && (await ownerCount(orgId)) <= 1) throw new ApiError(409, 'last_owner', 'A workspace needs at least one owner. Make someone else an owner first.');
  const [u] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, targetId));
  await db.transaction(async (tx) => {
    await tx.update(schema.memberships).set({ role, updatedAt: new Date() }).where(eq(schema.memberships.id, target.id));
    await logActivity(tx, { orgId, actorId: actor.id, verb: 'changed_role', entityType: 'member', entityId: targetId, summary: `made ${u?.name ?? 'a member'} ${role === 'admin' ? 'an admin' : `a ${role}`}` });
  });
  publish(orgId, { topics: ['members', 'workspace', 'activity'], actorId: actor.id });
}

export async function removeMember(orgId: string, actor: { id: string; role: Role }, targetId: string) {
  const [target] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.orgId, orgId), eq(schema.memberships.userId, targetId)));
  if (!target) throw notFound('That member');
  const self = targetId === actor.id;
  if (!self && target.role === 'owner' && actor.role !== 'owner') throw forbidden('Only an owner can remove another owner.');
  if (!self && actor.role === 'member') throw forbidden();
  if (target.role === 'owner' && (await ownerCount(orgId)) <= 1) throw new ApiError(409, 'last_owner', 'A workspace needs at least one owner. Make someone else an owner first.');
  const [u] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, targetId));
  await db.transaction(async (tx) => {
    await tx.delete(schema.memberships).where(eq(schema.memberships.id, target.id));
    // Open work is unassigned so it doesn't sit with someone who can no longer see it.
    const openTasks = tx
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.orgId, orgId), ne(schema.tasks.status, 'done')));
    await tx.delete(schema.taskAssignees).where(and(eq(schema.taskAssignees.userId, targetId), inArray(schema.taskAssignees.taskId, openTasks)));
    await tx.update(schema.profiles).set({ activeOrgId: null }).where(and(eq(schema.profiles.userId, targetId), eq(schema.profiles.activeOrgId, orgId)));
    await tx.delete(schema.lumeConversations).where(and(eq(schema.lumeConversations.orgId, orgId), eq(schema.lumeConversations.userId, targetId)));
    // Saved Slack/MCP credentials go with the membership (the foreign key
    // cascades; this makes it explicit). With no workspace left, every
    // signed-in device is signed out at once.
    await tx.delete(schema.mcpConnections).where(and(eq(schema.mcpConnections.orgId, orgId), eq(schema.mcpConnections.userId, targetId)));
    const [remaining] = await tx.select({ n: count() }).from(schema.memberships).where(eq(schema.memberships.userId, targetId));
    if (Number(remaining.n) === 0) await tx.delete(schema.session).where(eq(schema.session.userId, targetId));
    await logActivity(tx, { orgId, actorId: actor.id, verb: self ? 'left' : 'removed', entityType: 'member', entityId: targetId, summary: self ? 'left the workspace' : `removed ${u?.name ?? 'a member'} from the workspace` });
  });
  publish(orgId, { topics: ['members', 'tasks', 'activity'], actorId: actor.id });
}

