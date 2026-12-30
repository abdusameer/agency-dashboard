import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { bearer } from 'better-auth/plugins';
import { and, eq } from 'drizzle-orm';
import { API_URL, APP_ORIGIN, AUTH_SECRET, COOKIE_SECURE, isProd } from '../env.ts';

/** Set by server/index.ts from the socket (or trusted proxy); never taken from the client. */
export const CLIENT_IP_HEADER = 'x-lumera-client-ip';
import { db, schema } from '../db/client.ts';
import { sendMail, templates } from '../mail/mailer.ts';
import { ApiError } from '../http.ts';
import { acceptByToken, lookupInvite } from '../services/workspace.ts';
import { isValidTimeZone } from '../../shared/dates.ts';
import { passwordProblem } from '../../shared/schemas.ts';
import { log } from '../log.ts';

async function requireInvitation(token: unknown, email: string) {
  if (typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)) {
    const invitation = await lookupInvite(token).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    });
    if (invitation?.status === 'open' && invitation.email === email.trim().toLowerCase()) return;
  }
  throw new APIError('FORBIDDEN', { message: 'Open a current invitation sent to this email address.', code: 'INVITATION_REQUIRED' });
}

export const auth = betterAuth({
  appName: 'Lumera Creative',
  // The full public address of the auth routes. When the base address has a
  // path (Supabase: …/functions/v1), Better Auth ignores basePath, so the
  // /api/auth part is spelled out here.
  baseURL: `${API_URL}/api/auth`,
  basePath: '/api/auth',
  secret: AUTH_SECRET,
  trustedOrigins: [APP_ORIGIN],
  // Sessions are cookies when the web app and API share an origin, and
  // bearer tokens (Authorization header) when the web app is hosted
  // separately, e.g. GitHub Pages calling the API on Supabase.
  plugins: [bearer()],
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: { user: schema.user, session: schema.session, account: schema.account, verification: schema.verification, rateLimit: schema.rateLimit },
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    autoSignIn: true,
    revokeSessionsOnPasswordReset: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    sendResetPassword: async ({ user, url }) => {
      await sendMail(templates.reset(user.email, url));
    },
  },
  // Addresses aren't confirmed at sign-up. Opening an invitation link confirms one.
  emailVerification: {
    sendOnSignUp: false,
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60 * 24,
    sendVerificationEmail: async ({ user, url }) => {
      await sendMail(templates.verify(user.email, user.name, url));
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 14,
    updateAge: 60 * 60 * 24,
  },
  rateLimit: {
    enabled: true,
    storage: 'database',
    window: 60,
    max: 120,
    customRules: {
      '/sign-in/email': { window: 60, max: 6 },
      '/sign-up/email': { window: 60 * 10, max: 5 },
      '/request-password-reset': { window: 60 * 10, max: 4 },
      '/reset-password': { window: 60 * 10, max: 8 },
      '/send-verification-email': { window: 60 * 5, max: 3 },
      '/change-password': { window: 60 * 10, max: 6 },
    },
  },
  advanced: {
    useSecureCookies: COOKIE_SECURE,
    cookiePrefix: 'lumera',
    defaultCookieAttributes: { sameSite: 'lax', httpOnly: true, secure: COOKIE_SECURE },
    ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
  },
  telemetry: { enabled: false },
  logger: {
    level: 'warn',
    log: (level, message) => log[level](`auth.${level}`, { message: String(message).slice(0, 300) }),
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      let candidate: string | undefined;
      let email: string | undefined;
      if (ctx.path === '/sign-up/email') {
        candidate = String(body.password ?? '');
        email = String(body.email ?? '');
        await requireInvitation(body.inviteToken, email);
        const name = String(body.name ?? '').trim();
        if (!name || name.length > 80) throw new APIError('BAD_REQUEST', { message: 'Enter your name (up to 80 characters).', code: 'INVALID_NAME' });
      } else if (ctx.path === '/reset-password' || ctx.path === '/change-password') {
        candidate = String(body.newPassword ?? '');
      }
      if (candidate !== undefined) {
        const problem = passwordProblem(candidate, { email });
        if (problem) throw new APIError('BAD_REQUEST', { message: problem, code: 'WEAK_PASSWORD' });
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/sign-up/email') return;
      const created = ctx.context.newSession?.user;
      if (!created) return;
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      const timezone = typeof body.timezone === 'string' && isValidTimeZone(body.timezone) ? body.timezone : 'UTC';
      try {
        await acceptByToken(String(body.inviteToken), created);
      } catch (err) {
        if (err instanceof ApiError) throw new APIError('FORBIDDEN', { message: err.message, code: 'INVITATION_REQUIRED' });
        throw err;
      }
      await db.update(schema.profiles).set({ timezone, onboardedAt: new Date(), updatedAt: new Date() }).where(eq(schema.profiles.userId, created.id));
    }),
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session, ctx) => {
          const [member] = await db.select({ id: schema.memberships.id }).from(schema.memberships)
            .innerJoin(schema.organizations, eq(schema.organizations.id, schema.memberships.orgId))
            .where(and(eq(schema.memberships.userId, session.userId), isProd ? eq(schema.organizations.isDemo, false) : undefined))
            .limit(1);
          if (member) return;
          const [user] = await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, session.userId));
          await requireInvitation(ctx?.headers?.get('x-lumera-invitation') ?? ctx?.body?.inviteToken, user.email);
        },
      },
    },
    user: {
      create: {
        after: async (user) => {
          await db.insert(schema.profiles).values({ userId: user.id }).onConflictDoNothing();
          await db.insert(schema.notificationPreferences).values({ userId: user.id }).onConflictDoNothing();
          log.info('auth.user_created', { userId: user.id });
        },
      },
    },
  },
});

export type AuthSession = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;
