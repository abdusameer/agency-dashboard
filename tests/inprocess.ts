// Shared harness for the in-process test suites: a throwaway database, the
// API called directly (no network port), a cookie-keeping "browser", the
// development outbox, and staff joined through real invitations.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const ORIGIN = 'http://localhost:5173';

let passed = 0;
let failed = 0;
export function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? '\x1b[32m✓' : '\x1b[31m✗'}\x1b[0m ${name}${ok ? '' : `  → ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}
export const section = (name: string) => console.log(`\n${name}`);

/**
 * Sets up the environment and first-owner invitation, then loads the app. Call
 * once, before anything imports server code. serverEnv applies to the app only,
 * not to the owner setup script.
 */
export async function boot(owner: string, extraEnv: Record<string, string> = {}, serverEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lumera-test-'));
  const env = { NODE_ENV: 'development', DATABASE_URL: '', DATA_DIR: dir, TRUST_PROXY: '1', APP_URL: ORIGIN, LOG_LEVEL: 'error', ...extraEnv };
  Object.assign(process.env, env);
  const setup = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/scripts/invite-owner.ts', owner], { cwd: ROOT, env: { ...process.env }, encoding: 'utf8' });
  if (setup.status !== 0) throw new Error(setup.stderr);
  Object.assign(process.env, serverEnv);
  const { app } = await import('../server/app.ts');
  const { db, schema, closeDb } = await import('../server/db/client.ts');

  let ipSeq = 10;
  class Browser {
    jar = new Map<string, string>();
    ip = `198.51.100.${ipSeq++}`;
    async raw(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
      const res = await app.request(p, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Lumera-Client': '1', 'X-Forwarded-For': this.ip, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const c of res.headers.getSetCookie()) {
        const [kv] = c.split(';');
        const i = kv.indexOf('=');
        if (kv.slice(i + 1) === '' || /max-age=0/i.test(c)) this.jar.delete(kv.slice(0, i));
        else this.jar.set(kv.slice(0, i), kv.slice(i + 1));
      }
      return res;
    }
    async req(method: string, p: string, body?: unknown, headers?: Record<string, string>) {
      const res = await this.raw(method, p, body, headers);
      const text = await res.text();
      let data: any = text;
      try { data = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, data, headers: res.headers };
    }
    get = (p: string) => this.req('GET', p);
    post = (p: string, b?: unknown, h?: Record<string, string>) => this.req('POST', p, b ?? {}, h);
    patch = (p: string, b: unknown) => this.req('PATCH', p, b);
    del = (p: string) => this.req('DELETE', p);
    /** One Lume turn; returns the parsed stream events. */
    async lume(message: string, extra: Record<string, unknown> = {}) {
      const res = await this.raw('POST', '/api/lume/chat', { message, timezone: 'America/Los_Angeles', ...extra });
      const text = await res.text();
      const events = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
      return { status: res.status, events, done: events.find((e) => e.type === 'done')?.message, text };
    }
  }

  const outbox = async () => (await db.select().from(schema.devOutbox)).map((m) => ({ to: m.toAddress, subject: m.subject, link: m.link ?? '' }));
  async function mailTo(to: string, subject: string) {
    const m = (await outbox()).reverse().find((x) => x.to === to && x.subject.includes(subject));
    if (!m) throw new Error(`No email to ${to} about "${subject}"`);
    return m;
  }
  const tokenFor = async (to: string) => (await mailTo(to, 'invited')).link.split('/invite/')[1];
  async function join(name: string, email: string, password: string) {
    const b = new Browser();
    const r = await b.post('/api/auth/sign-up/email', { name, email, password, inviteToken: await tokenFor(email), timezone: 'America/Los_Angeles' });
    if (r.status !== 200) throw new Error(`join failed for ${email}: ${JSON.stringify(r.data)}`);
    return b;
  }
  async function finish() {
    await closeDb();
    rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
  return { app, db, schema, Browser, outbox, mailTo, tokenFor, join, finish, dir };
}
