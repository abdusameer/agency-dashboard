// The Progress page against a stand-in GitHub on a throwaway database: who can
// see and set it, what it shows, linking pull requests to the roadmap, every
// way GitHub can refuse, and that the key never leaves the server.
//
//   npm run test:progress
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { check, section, boot } from './inprocess.ts';

const KEY = 'test-only-read-key-3f1c';
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const by = (login: string) => ({ login });
const pulls = [
  { number: 12, title: 'Add workout streaks', state: 'open', draft: false, created_at: ago(5), merged_at: null, user: by('ana') },
  { number: 11, title: 'Try a new icon', state: 'open', draft: true, created_at: ago(30), merged_at: null, user: null },
  { number: 10, title: 'Fix the timer <img src=x onerror=alert(1)>', state: 'closed', created_at: ago(60), merged_at: ago(20), user: by('ben') },
  { number: 9, title: 'Abandoned idea', state: 'closed', created_at: ago(70), merged_at: null, user: by('ben') },
  { number: 8, title: 'First screens', state: 'closed', created_at: ago(400), merged_at: ago(300), user: by('ana'), html_url: 'https://evil.example/phish' },
];
const commit = (sha: string, message: string, hours: number) => ({ sha: sha.repeat(40).slice(0, 40), commit: { message, author: { name: 'Ana', date: ago(hours) }, committer: { date: ago(hours) } }, author: by('ana') });
const commits = [commit('a', 'Merge pull request #10 from acme/timer', 20), commit('b', 'Fix the timer\n\nlong body', 21), commit('c', 'First screens', 300)];
const run = (workflow_id: number, head: string, status: string, conclusion: string | null) => ({ workflow_id, head_sha: head, status, conclusion, updated_at: ago(1) });

const seen: { method: string; url: string; auth: string }[] = [];
const gh = createServer((req, res) => {
  const url = req.url!;
  seen.push({ method: req.method!, url, auth: req.headers.authorization ?? '' });
  const send = (status: number, body: unknown, headers: Record<string, string> = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
  const repo = url.split('?')[0].split('/')[3];
  if (repo === 'expired') return send(401, { message: 'Bad credentials' });
  if (repo === 'missing') return send(404, { message: 'Not Found' });
  if (repo === 'limited') return send(403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0' });
  if (repo === 'broken') return send(200, { nonsense: true });
  if (repo === 'silent') return void req.socket.destroy();
  if (url.includes('/actions/runs')) return repo === 'nochecks' ? send(403, { message: 'Resource not accessible' }) : send(200, { workflow_runs: repo === 'red' ? [run(1, 'x', 'completed', 'failure'), run(2, 'x', 'in_progress', null)] : [run(1, 'x', 'completed', 'success'), run(1, 'x', 'completed', 'failure'), run(1, 'w', 'completed', 'failure')] });
  if (url.includes('/pulls')) return send(200, pulls.filter((p) => p.state === new URL(url, 'http://x').searchParams.get('state')));
  if (url.includes('/commits')) return send(200, url.includes('since=') ? commits.slice(0, 2) : commits);
  return send(200, { default_branch: 'main' });
});
await new Promise<void>((done) => gh.listen(0, '127.0.0.1', done));

const t = await boot('sam@lumera.test', { LUME_DEMO_MODE: 'on', ANTHROPIC_API_KEY: '', GITHUB_READ_TOKEN: KEY, GITHUB_API_URL: `http://127.0.0.1:${(gh.address() as AddressInfo).port}` });
const at = (id: string) => ({ 'X-Lumera-Workspace': id });

try {
  section('Who can see and set it');
  const sam = await t.join('Sam', 'sam@lumera.test', 'harbor-violet-kettle-82');
  const agency = (await sam.get('/api/me')).data.workspace.id;
  const app = (await sam.post('/api/me/workspaces', { name: 'Test App' })).data.orgId;
  const other = (await sam.post('/api/me/workspaces', { name: 'Other App' })).data.orgId;
  const as = (who: typeof sam, org: string) => (method: string, path: string, body?: unknown) => who.req(method, path, body, at(org));
  const A = as(sam, app);
  await A('POST', '/api/invitations', { email: 'kai@app.test', role: 'admin' });
  const kai = await t.join('Kai', 'kai@app.test', 'copper-maple-lantern-63');
  const K = as(kai, app);
  let r = await A('GET', '/api/progress');
  check('nothing is asked of GitHub until a repository is chosen', r.data.status === 'unset' && seen.length === 0, r.data);
  check('the agency has no Progress page', (await sam.req('GET', '/api/progress', undefined, at(agency))).status === 404);
  await sam.req('PATCH', '/api/workspace', { githubRepo: 'acme/app' }, at(agency));
  check('and can’t be given a repository', (await sam.req('GET', '/api/me', undefined, at(agency))).data.workspace.githubRepo === null);
  check('a signed-out visitor is refused', (await new t.Browser().get('/api/progress')).status === 401);
  check('an admin can’t choose the repository', (await K('PATCH', '/api/workspace', { githubRepo: 'acme/app' })).status === 403);
  check('but can still edit the rest', (await K('PATCH', '/api/workspace', { about: 'Made by two.' })).status === 200);
  const bad = ['acme', 'acme/', '/app', 'acme/..', 'acme/.', '../secrets', 'acme/app/pulls', 'acme/app?x=1', 'acme/a b', 'https://evil.example/acme/app', 'acme/app#x', 'ac_me/app', 'acme/%2e%2e'];
  const accepted = [];
  for (const githubRepo of bad) if ((await A('PATCH', '/api/workspace', { githubRepo })).status !== 422) accepted.push(githubRepo);
  check('anything but owner/name is refused', accepted.length === 0, accepted);
  r = await A('PATCH', '/api/workspace', { githubRepo: ' https://github.com/acme/app.git ' });
  check('an owner can paste the GitHub address', r.status === 200 && (await A('GET', '/api/me')).data.workspace.githubRepo === 'acme/app', r);

  section('What it shows');
  r = await K('GET', '/api/progress');
  const d = r.data.data;
  check('everyone in the workspace sees it', r.status === 200 && r.data.status === 'ok' && r.data.repo === 'acme/app', r.data);
  check('open and draft pull requests', JSON.stringify(d.open.map((p: any) => [p.number, p.state, p.author])) === JSON.stringify([[12, 'open', 'ana'], [11, 'draft', 'someone']]), d.open);
  check('finished ones, newest first, without the abandoned one', JSON.stringify(d.merged.map((p: any) => p.number)) === '[10,8]', d.merged);
  check('this week’s numbers', d.week.merged === 1 && d.week.commits === 1 && d.week.more === false, d.week);
  check('commits show their first line, without merge commits', JSON.stringify(d.commits.map((c: any) => c.title)) === JSON.stringify(['Fix the timer', 'First screens']), d.commits);
  check('only the newest run of each check on the newest commit counts', d.checks.state === 'passing', d.checks);
  check('links always go to this repository on GitHub', [...d.open, ...d.merged, ...d.commits, d.checks].every((x: any) => x.url.startsWith('https://github.com/acme/app/')), d.merged);
  check('the key goes to GitHub, on reads only', seen.length > 0 && seen.every((s) => s.auth === `Bearer ${KEY}` && s.method === 'GET'));
  const before = seen.length;
  await Promise.all([K('GET', '/api/progress'), A('GET', '/api/progress'), A('GET', '/api/progress?refresh=1')]);
  check('looking again right away doesn’t ask GitHub again', seen.length === before, seen.length - before);

  section('Linking to the roadmap');
  const streaks = (await A('POST', '/api/features', { title: 'Streaks', stage: 'planned' })).data;
  const link = (n: number | string, featureId: unknown, go = K) => go('PUT', `/api/progress/pulls/${n}`, { featureId });
  r = await link(12, streaks.id);
  check('linking open work moves a planned item to Building', r.status === 200 && r.data.moved === true && r.data.feature.stage === 'building', r);
  const shown = (await A('GET', '/api/progress')).data.data.open[0];
  check('the page shows the link', shown.featureId === streaks.id && shown.featureTitle === 'Streaks', shown);
  const done = (await A('POST', '/api/features', { title: 'Timer', stage: 'planned' })).data;
  r = await link(10, done.id);
  check('linking finished work doesn’t move or ship anything', r.data.moved === false && r.data.feature.stage === 'planned', r);
  r = await link(11, 'new');
  check('open work can be added as a new item', r.data.feature.title === 'Try a new icon' && r.data.feature.stage === 'building', r);
  const again = await link(11, 'new');
  check('adding it twice makes one item', again.data.feature.id === r.data.feature.id && (await A('GET', '/api/features')).data.length === 3, again);
  r = await link(8, 'new');
  check('finished work added to the roadmap starts in Testing', r.data.feature.stage === 'testing', r);
  r = await link(12, done.id);
  check('a pull request belongs to one item at a time', (await A('GET', '/api/progress')).data.data.open[0].featureId === done.id, r);
  check('unlinking keeps the item', (await link(12, null)).status === 200 && (await A('GET', '/api/progress')).data.data.open[0].featureId === null && (await A('GET', `/api/features/${done.id}`)).status === 200);
  check('unknown pull requests and bad numbers are refused', (await link(999, streaks.id)).status === 404 && (await link(9, streaks.id)).status === 404 && (await link('0', streaks.id)).status === 422 && (await link('1e99', streaks.id)).status === 422 && (await link(12, 'nope')).status === 422);
  await A('PATCH', '/api/workspace', { githubRepo: 'acme/app' });
  await as(sam, other)('PATCH', '/api/workspace', { githubRepo: 'acme/app' });
  const theirs = (await as(sam, other)('POST', '/api/features', { title: 'Elsewhere' })).data;
  check('another workspace’s item can’t be linked', (await link(12, theirs.id)).status === 404);
  check('and its page doesn’t show these links', (await as(sam, other)('GET', '/api/progress')).data.data.open.every((p: any) => p.featureId === null));
  check('someone outside the workspace can’t link', (await as(kai, other)('PUT', '/api/progress/pulls/12', { featureId: theirs.id })).status === 403);
  check('deleting an item drops its link', (await A('DELETE', `/api/features/${done.id}`)).status === 200 && (await A('GET', '/api/progress')).data.data.merged[0].featureId === null);

  section('Lume');
  const { toolsFor } = await import('../server/lume/tools.ts');
  check('only app workspaces have the tool', toolsFor('app').some((x) => x.name === 'get_progress') && !toolsFor('agency').some((x) => x.name === 'get_progress'));
  let chat = await kai.lume('What did we finish this week?');
  check('it says what was finished and what is open', chat.status === 200 && chat.text.includes('Fix the timer') && chat.text.includes('Add workout streaks'), chat.text.slice(0, 500));
  const agencyChat = await sam.req('POST', '/api/lume/chat', { message: 'What did we finish this week?', timezone: 'America/Los_Angeles' }, at(agency));
  check('the agency’s Lume knows nothing of it', !JSON.stringify(agencyChat.data).includes('Fix the timer'));

  section('When GitHub says no');
  const point = async (name: string) => {
    await A('PATCH', '/api/workspace', { githubRepo: `acme/${name}` });
    return (await A('GET', '/api/progress')).data;
  };
  let p = await point('expired');
  check('an expired key is explained', p.status === 'error' && /expired/.test(p.message), p);
  check('changing the repository cleared the old links', (await t.db.select().from(t.schema.featurePulls)).every((l) => l.orgId !== app));
  p = await point('missing');
  check('no access is explained', p.status === 'error' && /can’t read this repository/.test(p.message), p);
  p = await point('limited');
  check('too many requests is explained', p.status === 'error' && /slow down/.test(p.message), p);
  p = await point('silent');
  check('no answer is explained', p.status === 'error' && /didn’t answer/.test(p.message), p);
  p = await point('broken');
  check('a strange answer is an error, not a crash', p.status === 'error', p);
  check('linking says why it can’t', (await link(12, streaks.id)).status === 502);
  chat = await kai.lume('What did we finish this week?');
  check('Lume passes the reason on', chat.status === 200 && /GitHub/.test(chat.text), chat.text.slice(0, 400));
  p = await point('nochecks');
  check('without permission for checks the rest still shows', p.status === 'ok' && p.data.checks === null && p.data.open.length === 2, p);
  p = await point('red');
  check('one failing check means failing', p.data.checks.state === 'failing', p.data?.checks);
  await A('PATCH', '/api/workspace', { githubRepo: '' });
  check('clearing the setting disconnects it', (await A('GET', '/api/progress')).data.status === 'unset');

  section('The key');
  await A('PATCH', '/api/workspace', { githubRepo: 'acme/app' });
  const all = [];
  for (const path of ['/api/me', '/api/progress', '/api/activity', '/api/export/workspace.json', '/api/lume/status', '/api/lume/conversations']) all.push(await A('GET', path));
  check('is never in anything sent to the browser', !JSON.stringify(all).includes(KEY));
  const { github } = await import('../server/env.ts');
  github.token = '';
  const count = seen.length;
  check('without one the page says so and nothing is asked', (await A('GET', '/api/progress')).data.status === 'no_key' && seen.length === count);
} catch (err) {
  check('finished without an error', false, err instanceof Error ? err.stack : err);
}
gh.close();
await t.finish();
