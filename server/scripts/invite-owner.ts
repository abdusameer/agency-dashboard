// Run from a trusted server shell when setting up a new Lumera installation.
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { closeDb, db, schema } from '../db/client.ts';
import { APP_URL } from '../env.ts';
import { sendMail, templates } from '../mail/mailer.ts';
import { COMPANY_NAME } from '../services/workspace.ts';
import { emailSchema } from '../../shared/schemas.ts';

try {
  const email = emailSchema.parse(process.argv[2]);
  const token = randomBytes(32).toString('base64url');
  await db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE organizations, invitations IN SHARE ROW EXCLUSIVE MODE`);
    const [existing] = await tx.select().from(schema.organizations).where(and(eq(schema.organizations.isDemo, false), eq(schema.organizations.kind, 'agency'))).limit(1);
    const org = existing ?? (await tx.insert(schema.organizations).values({ name: COMPANY_NAME, slug: 'lumera-creative' }).returning())[0];
    const [member] = await tx.select({ id: schema.memberships.id }).from(schema.memberships).where(eq(schema.memberships.orgId, org.id)).limit(1);
    if (member) throw new Error('The workspace already has staff. Invite teammates from Settings → Members.');
    await tx.update(schema.invitations).set({ revokedAt: new Date() }).where(and(eq(schema.invitations.orgId, org.id), eq(schema.invitations.role, 'owner'), isNull(schema.invitations.revokedAt), isNull(schema.invitations.acceptedAt)));
    await tx.insert(schema.invitations).values({
      orgId: org.id, email, role: 'owner', tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });
  });
  await sendMail(templates.invite(email, COMPANY_NAME, COMPANY_NAME, 'owner', `${APP_URL}/invite/${token}`));
  console.log('First owner invitation sent.');
} finally {
  await closeDb();
}
process.exit(0);
