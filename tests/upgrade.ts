// Database upgrade on a copy of pre-CRM records.
//
// Builds a database exactly as it was before the CRM (migrations up to
// 0003), fills it with older-style client records, copies it, and upgrades
// the copy with the app's real startup migrator. Checks that every existing
// client contact becomes one primary contact (exactly once), that clients
// without a contact get none, that nothing else changes, that running the
// upgrade again adds nothing, and that the original stays untouched.
//
//   npm run test:upgrade
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { MIGRATIONS } from '../server/db/migrations.generated.ts';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? '\x1b[32m✓' : '\x1b[31m✗'}\x1b[0m ${name}${ok ? '' : `  → ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}

const root = mkdtempSync(path.join(tmpdir(), 'lumera-upgrade-'));
const original = path.join(root, 'original');
const copy = path.join(root, 'copy');
mkdirSync(original, { recursive: true });

// Each older client: [name, contact_name, contact_email]
const OLD: [string, string | null, string | null][] = [
  ['Harbor Dental', 'Dana Ruiz', 'dana@harbordental.test'],
  ['Brightside Plumbing', null, 'office@brightside.test'],
  ['Oakline Fitness', 'Marcus Webb', null],
  ['Pinecrest Bakery', '  Ann Lee  ', 'Ann.Lee@Pinecrest.test'],
  ['Coastal Heating & Air', '', null],
  ['Fieldstone Realty', '   ', 'hello@fieldstone.test'],
  ['Quiet Client', null, null],
];

try {
  console.log('Building a pre-CRM database (migrations 0000–0003)');
  const before = MIGRATIONS.findIndex((m) => m.tag.startsWith('0004'));
  const old = new PGlite(path.join(original, 'pg'));
  await old.exec('CREATE SCHEMA IF NOT EXISTS "drizzle"; CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
  for (const m of MIGRATIONS.slice(0, before)) {
    for (const statement of m.sql) if (statement.trim()) await old.exec(statement);
    await old.query('INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)', [m.hash, m.folderMillis]);
  }
  await old.exec(`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ('u-sam', 'Sam', 'sam@lumera.test', true, now(), now())`);
  const org = (await old.query<{ id: string }>(`INSERT INTO organizations (name, slug) VALUES ('Lumera Creative', 'lumera-creative') RETURNING id`)).rows[0].id;
  await old.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, 'u-sam', 'owner')`, [org]);
  for (const [name, contactName, contactEmail] of OLD)
    await old.query(`INSERT INTO clients (org_id, name, contact_name, contact_email, created_by, created_at) VALUES ($1, $2, $3, $4, 'u-sam', now() - interval '90 days')`, [org, name, contactName, contactEmail]);
  const harbor = (await old.query<{ id: string }>(`SELECT id FROM clients WHERE name = 'Harbor Dental'`)).rows[0].id;
  await old.query(`INSERT INTO projects (org_id, name, client_id, created_by) VALUES ($1, 'Harbor site refresh', $2, 'u-sam')`, [org, harbor]);
  const snapshot = (await old.query(`SELECT id::text, name, contact_name, contact_email, status, created_at::text FROM clients ORDER BY name`)).rows;
  await old.close();
  check('older database has 7 clients and 1 project, no contacts table', snapshot.length === 7);

  console.log('Upgrading a copy with the app’s startup migrator');
  cpSync(original, copy, { recursive: true });
  Object.assign(process.env, { NODE_ENV: 'development', DATABASE_URL: '', DATA_DIR: copy });
  const { db, closeDb } = await import('../server/db/client.ts');
  const { sql } = await import('drizzle-orm');
  const q = async <T,>(text: string) => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;

  const applied = await q<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations');
  check(`all ${MIGRATIONS.length} migrations recorded after upgrade`, applied[0].n === MIGRATIONS.length, applied);
  const after = await q<Record<string, unknown>>('SELECT id::text, name, contact_name, contact_email, status, created_at::text FROM clients ORDER BY name');
  check('client rows are unchanged', JSON.stringify(after) === JSON.stringify(snapshot), { after, snapshot });
  const contacts = await q<{ client: string; name: string; email: string | null; is_primary: boolean; created_by: string }>(
    'SELECT c.name AS client, k.name, k.email, k.is_primary, k.created_by FROM contacts k JOIN clients c ON c.id = k.client_id ORDER BY c.name',
  );
  const expect: Record<string, { name: string; email: string | null }> = {
    'Harbor Dental': { name: 'Dana Ruiz', email: 'dana@harbordental.test' },
    'Brightside Plumbing': { name: 'office@brightside.test', email: 'office@brightside.test' },
    'Oakline Fitness': { name: 'Marcus Webb', email: null },
    'Pinecrest Bakery': { name: 'Ann Lee', email: 'Ann.Lee@Pinecrest.test' },
    'Fieldstone Realty': { name: 'hello@fieldstone.test', email: 'hello@fieldstone.test' },
  };
  check('exactly one contact for each client that had one (5)', contacts.length === 5 && new Set(contacts.map((c) => c.client)).size === 5, contacts);
  for (const [client, want] of Object.entries(expect)) {
    const got = contacts.find((c) => c.client === client);
    check(`${client}: ${want.name}${want.email && want.email !== want.name ? ` <${want.email}>` : ''}, primary`, Boolean(got) && got!.name === want.name && got!.email === want.email && got!.is_primary && got!.created_by === 'u-sam', got);
  }
  check('clients without a contact get none (Coastal, Quiet Client)', !contacts.some((c) => ['Coastal Heating & Air', 'Quiet Client'].includes(c.client)));
  const projects = await q<{ name: string; client_id: string }>('SELECT name, client_id FROM projects');
  check('existing project still linked to its client', projects.length === 1 && projects[0].client_id === harbor, projects);
  const empty = await q<{ deals: number; interactions: number }>('SELECT (SELECT count(*)::int FROM deals) AS deals, (SELECT count(*)::int FROM interactions) AS interactions');
  check('no deals or log entries are invented', empty[0].deals === 0 && empty[0].interactions === 0, empty);
  const rls = await q<{ relname: string; relrowsecurity: boolean }>("SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('contacts','deals','interactions','mcp_connections')");
  check('row-level security is on for the new tables', rls.length === 4 && rls.every((r) => r.relrowsecurity), rls);
  const orgs = await q<{ kind: string; about: string | null }>('SELECT kind, about FROM organizations');
  check('the existing workspace stays an agency workspace', orgs.length > 0 && orgs.every((o) => o.kind === 'agency' && o.about === null), orgs);
  const roadmap = await q<{ relname: string; relrowsecurity: boolean }>("SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('features','feedback')");
  check('row-level security is on for the roadmap tables', roadmap.length === 2 && roadmap.every((r) => r.relrowsecurity), roadmap);
  await closeDb();

  console.log('Running the upgrade again');
  const again = new PGlite(path.join(copy, 'pg'));
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  await migrate(drizzle(again), { migrationsFolder: path.resolve(import.meta.dirname, '../server/db/migrations') });
  const n = (await again.query<{ n: number }>('SELECT count(*)::int AS n FROM contacts')).rows[0].n;
  check('a second run adds no contacts', n === 5, n);
  await again.close();

  const untouched = new PGlite(path.join(original, 'pg'));
  const t = (await untouched.query<{ t: string | null }>("SELECT to_regclass('public.contacts')::text AS t")).rows[0].t;
  check('the original database is untouched', t === null, t);
  await untouched.close();
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
