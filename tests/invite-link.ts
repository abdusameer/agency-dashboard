// Invitations without an email provider (the link is shown to the person
// inviting) and with one (it is emailed, never shown). Above all: a link that
// was shown must not prove who owns the address, or an admin of one workspace
// could sign up as someone else and open their invitation to another.
// Nothing is really sent: the provider is a stand-in.
//
//   npm run test:invites
import { spawnSync } from 'node:child_process';
import { check, section, boot, ROOT } from './inprocess.ts';

const emailing = process.argv[2] === 'emailing';
const base = { LUME_DEMO_MODE: 'on', ANTHROPIC_API_KEY: '', RESEND_API_KEY: '', SMTP_URL: '', MAIL_FROM: '' };
const t = await boot('sam@lumera.test', base, emailing ? { RESEND_API_KEY: 're_test', MAIL_FROM: 'Lumera <hi@lumera.test>' } : {});
const { eq } = await import('drizzle-orm');
const tokenIn = (link: string) => link.split('/invite/')[1];
const signUp = async (email: string, link: string) => {
  const b = new t.Browser();
  const r = await b.post('/api/auth/sign-up/email', { name: 'New Person', email, password: 'cobalt-ridge-sparrow-47', inviteToken: tokenIn(link), timezone: 'America/Los_Angeles' });
  return { b, status: r.status, data: r.data };
};

try {
  const sam = await t.join('Sam', 'sam@lumera.test', 'harbor-violet-kettle-82');
  if (!emailing) {
    section('Without an email provider');
    check('the app is told email is off', (await sam.get('/api/config')).data.email === false);
    let r = await sam.post('/api/invitations', { email: 'afrid@lumera.test', role: 'admin' });
    const first = r.data.link as string;
    check('inviting returns the link and says nothing was emailed', r.status === 201 && r.data.emailed === false && /^http:\/\/localhost:5173\/invite\/[\w-]{43}$/.test(first), r.data);
    r = await sam.get('/api/invitations');
    check('the link is never listed again', r.data.length === 1 && !JSON.stringify(r.data).includes(tokenIn(first)), r.data);
    const [row] = await t.db.select().from(t.schema.invitations).where(eq(t.schema.invitations.email, 'afrid@lumera.test'));
    check('it is stored only as a hash, marked as shown', row.linkShown && !JSON.stringify(row).includes(tokenIn(first)), row);
    check('the activity log doesn’t hold it', !JSON.stringify((await sam.get('/api/activity')).data).includes(tokenIn(first)));

    r = await sam.post(`/api/invitations/${row.id}/resend`);
    const second = r.data.link as string;
    check('a new link can be made', r.status === 200 && r.data.emailed === false && second !== first && r.data.id !== row.id, r.data);
    check('the old one stops working', (await signUp('afrid@lumera.test', first)).status === 403);
    check('the new one only works for its address', (await signUp('other@lumera.test', second)).status === 403);
    const afrid = await signUp('afrid@lumera.test', second);
    let me = (await afrid.b.get('/api/me')).data;
    check('it lets the right person join', afrid.status === 200 && me.workspace?.role === 'admin', afrid.data);
    check('their email stays unconfirmed', me.user.emailVerified === false, me.user);

    section('An app’s admin signs up as someone invited to the agency');
    const app = (await sam.post('/api/me/workspaces', { name: 'Gym App' })).data;
    const appId = app.id ?? app.workspace?.id ?? (await sam.get('/api/me')).data.workspaces.find((w: any) => w.kind === 'app').id;
    const agencyId = me.workspace.id;
    await sam.post('/api/invitations', { email: 'victim@lumera.test', role: 'admin' }, { 'X-Lumera-Workspace': agencyId });
    const [secret] = await t.db.select().from(t.schema.invitations).where(eq(t.schema.invitations.email, 'victim@lumera.test'));
    check('the agency’s invitation is open', secret?.orgId === agencyId, secret);
    r = await sam.post('/api/invitations', { email: 'victim@lumera.test', role: 'member' }, { 'X-Lumera-Workspace': appId });
    const posing = await signUp('victim@lumera.test', r.data.link);
    me = (await posing.b.get('/api/me')).data;
    check('they join only the app', posing.status === 200 && me.workspaces.length === 1 && me.workspaces[0].id === appId, me.workspaces);
    check('the agency’s invitation isn’t shown to them', me.pendingInvitations.length === 0, me.pendingInvitations);
    r = await posing.b.post(`/api/me/invitations/${secret.id}/accept`);
    check('and can’t be accepted', r.status === 403, r.data);

    const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'tests/invite-link.ts', 'emailing'], { cwd: ROOT, encoding: 'utf8' });
    console.log(child.stdout.trimEnd());
    check('the suite with an email provider passed', child.status === 0, child.stderr);
  } else {
    section('With an email provider');
    const sent: { to: string[]; text: string }[] = [];
    let up = true;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) !== 'https://api.resend.com/emails') throw new Error(`Unexpected request to ${url}`);
      if (up) sent.push(JSON.parse(String(init?.body)));
      return new Response('{}', { status: up ? 200 : 500 });
    }) as typeof fetch;
    check('the app is told email is on', (await sam.get('/api/config')).data.email === true);
    let r = await sam.post('/api/invitations', { email: 'afrid@lumera.test', role: 'admin' });
    check('the invitation is emailed and its link isn’t shown', r.status === 201 && r.data.emailed === true && r.data.link === null && sent.length === 1 && sent[0].to[0] === 'afrid@lumera.test', r.data);
    const link = /http\S+\/invite\/[\w-]+/.exec(sent[0].text)![0];
    const afrid = await signUp('afrid@lumera.test', link);
    check('opening the emailed link confirms the address', afrid.status === 200 && (await afrid.b.get('/api/me')).data.user.emailVerified === true, afrid.data);
    up = false;
    r = await sam.post('/api/invitations', { email: 'later@lumera.test', role: 'member' });
    check('a failed email is reported, without the link', r.status === 502 && !/\/invite\//.test(JSON.stringify(r.data)), r.data);
  }
} catch (err) {
  check('suite ran to the end', false, String((err as Error).stack ?? err));
} finally {
  await t.finish();
}
