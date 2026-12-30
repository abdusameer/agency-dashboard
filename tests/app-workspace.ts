// A second workspace for an app being built, on a throwaway database: who can
// create it, switching, its roadmap, feedback and pipeline, Lume's view of it,
// and above all that the app's co-founder can't reach anything of the agency's.
//
//   npm run test:app
import { check, section, boot } from './inprocess.ts';

const t = await boot('sam@lumera.test', { LUME_DEMO_MODE: 'on', ANTHROPIC_API_KEY: '' });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
const at = (id: string) => ({ 'X-Lumera-Workspace': id });
const refused = (s: number) => [400, 403, 404, 409, 422].includes(s);

try {
  section('Agency workspace');
  const sam = await t.join('Sam', 'sam@lumera.test', 'harbor-violet-kettle-82');
  await sam.post('/api/invitations', { email: 'afrid@lumera.test', role: 'admin' });
  const afrid = await t.join('Afrid', 'afrid@lumera.test', 'cobalt-ridge-sparrow-47');
  const afridId = (await afrid.get('/api/me')).data.user.id;
  let me = (await sam.get('/api/me')).data;
  const samId = me.user.id;
  const agency = me.workspace.id;
  check('it is an agency workspace and its owner can add another', me.workspace.kind === 'agency' && me.canCreateWorkspace === true, me);
  check('an admin can’t add a workspace', (await afrid.get('/api/me')).data.canCreateWorkspace === false && (await afrid.post('/api/me/workspaces', { name: 'Side Thing' })).status === 403);

  // One of everything, all named so a leak is easy to spot.
  const S = 'SECRETLUMERA';
  const made: Record<string, any> = {};
  made.client = (await sam.post('/api/clients', { name: `${S} client`, contactName: `${S} contact`, contactEmail: 'secretlumera@client.test' })).data;
  made.contact = (await sam.get(`/api/clients/${made.client.id}`)).data.contacts[0];
  const d = (await sam.post('/api/deals', { title: `${S} deal`, clientId: made.client.id, valueCents: 500000, followUpOn: today })).data;
  made.deal = d.deal ?? d;
  made.interaction = (await sam.post('/api/interactions', { clientId: made.client.id, dealId: made.deal.id, kind: 'call', summary: `${S} call` })).data;
  const p = (await sam.post('/api/projects', { name: `${S} project`, clientId: made.client.id })).data;
  made.project = p.project ?? p;
  const tk = (await sam.post('/api/tasks', { title: `${S} task`, dueDate: today, assigneeIds: [samId] })).data;
  made.task = tk.task ?? tk;
  made.note = (await sam.post('/api/notes', { title: `${S} note`, body: 'private' })).data;
  const ev = (await sam.post('/api/events', { title: `${S} event`, allDay: true, date: today, endDate: today, timezone: 'America/Los_Angeles', visibility: 'team', attendeeIds: [] })).data;
  made.event = { id: ev.eventId };
  const pr = (await sam.post('/api/profit/entries', { amountCents: 12345, entryDate: today, note: `${S} profit`, idempotencyKey: 'agency-profit-1' })).data;
  made.profit = pr.entry ?? pr;
  const turn = await sam.lume(`${S}: what is overdue?`);
  made.conversation = (await sam.get('/api/lume/conversations')).data[0];
  const missing = ['client', 'contact', 'deal', 'interaction', 'project', 'task', 'note', 'event', 'profit', 'conversation'].filter((k) => !made[k]?.id);
  check('agency records exist to try to reach', missing.length === 0 && turn.status === 200, { missing, ev, pr });

  section('Creating the app workspace');
  let r = await sam.post('/api/me/workspaces', { name: 'x' });
  check('a name is required', r.status === 422 || r.status === 400, r);
  r = await sam.post('/api/me/workspaces', { name: 'Gym App', about: 'Social media for the gym.' });
  const app = r.data.orgId;
  check('the owner creates it', r.status === 201 && Boolean(app), r);
  me = (await sam.req('GET', '/api/me', undefined, at(app))).data;
  check('it opens as an app workspace with Sam as owner', me.workspace.id === app && me.workspace.kind === 'app' && me.workspace.role === 'owner' && me.workspace.about === 'Social media for the gym.', me.workspace);
  check('both are listed to switch between', me.workspaces.length === 2 && me.workspaces.some((w: any) => w.kind === 'agency') && me.workspaces.some((w: any) => w.kind === 'app'), me.workspaces);
  check('opening it in one tab doesn’t change the agency tab', (await sam.req('GET', '/api/me', undefined, at(agency))).data.workspace.id === agency);
  check('Afrid doesn’t see it', (await afrid.get('/api/me')).data.workspaces.length === 1 && (await afrid.req('GET', '/api/features', undefined, at(app))).status === 403);
  const A = {
    get: (path: string) => sam.req('GET', path, undefined, at(app)),
    post: (path: string, b: unknown = {}) => sam.req('POST', path, b, at(app)),
    patch: (path: string, b: unknown) => sam.req('PATCH', path, b, at(app)),
    del: (path: string) => sam.req('DELETE', path, undefined, at(app)),
  };
  for (const path of ['/api/clients', '/api/deals', '/api/tasks', '/api/notes', '/api/projects', '/api/features', '/api/feedback', '/api/activity']) {
    const res = await A.get(path);
    check(`${path} starts without any agency record`, res.status === 200 && !JSON.stringify(res.data).includes(S), res);
  }

  section('Roadmap');
  check('the agency has no roadmap or feedback', (await sam.req('GET', '/api/features', undefined, at(agency))).status === 404 && (await sam.req('POST', '/api/feedback', { body: 'x' }, at(agency))).status === 404);
  r = await A.post('/api/features', { title: 'Workout streaks', stage: 'planned', priority: 'high', targetDate: today, ownerId: samId, idempotencyKey: 'feature-streaks' });
  let feature = r.data;
  check('item added', r.status === 201 && feature.stage === 'planned' && feature.priority === 'high' && feature.targetDate === today, r);
  check('a retried save adds nothing', (await A.post('/api/features', { title: 'Workout streaks', idempotencyKey: 'feature-streaks' })).data.id === feature.id && (await A.get('/api/features')).data.length === 1);
  r = await A.patch(`/api/features/${feature.id}`, { version: feature.version, changes: { stage: 'shipped' } });
  check('shipping it records when', r.status === 200 && r.data.stage === 'shipped' && Boolean(r.data.shippedAt), r);
  const stale = await A.patch(`/api/features/${feature.id}`, { version: feature.version, changes: { title: 'Overwrite' } });
  check('an edit from an old version is refused', stale.status === 409, stale);
  feature = (await A.patch(`/api/features/${feature.id}`, { version: r.data.version, changes: { stage: 'building' } })).data;
  check('moving it back clears the ship date', feature.shippedAt === null && feature.stage === 'building', feature);
  check('only people in this workspace can own an item', refused((await A.patch(`/api/features/${feature.id}`, { version: feature.version, changes: { ownerId: afridId } })).status));

  section('People, pipeline and feedback');
  const person = (await A.post('/api/clients', { name: 'Maya Lopez', status: 'lead' })).data;
  r = await A.post('/api/deals', { title: 'Beta tester', clientId: person.id, service: 'tester', source: 'social', followUpOn: today });
  const lead = r.data.deal ?? r.data;
  check('a tester from social media is added', r.status === 201 && lead.service === 'tester' && lead.source === 'social', r);
  const plain = await A.post('/api/deals', { title: 'Interested', clientId: person.id });
  check('a lead with no type defaults to user', (plain.data.deal ?? plain.data).service === 'user', plain);
  check('agency services aren’t accepted here', refused((await A.post('/api/deals', { title: 'Site', clientId: person.id, service: 'website' })).status));
  check('app types aren’t accepted in the agency', refused((await sam.req('POST', '/api/deals', { title: 'Tester', clientId: made.client.id, service: 'tester' }, at(agency))).status));
  r = await A.post('/api/feedback', { body: 'I want to see my streak on my profile.', kind: 'idea', clientId: person.id, featureId: feature.id });
  let said = r.data;
  check('feedback is linked to the person and the item', r.status === 201 && said.clientName === 'Maya Lopez' && said.featureTitle === 'Workout streaks', r);
  r = await A.get(`/api/features/${feature.id}`);
  check('the item shows it', r.data.feedbackCount === 1 && r.data.feedback[0].id === said.id, r);
  said = (await A.patch(`/api/feedback/${said.id}`, { version: said.version, changes: { status: 'noted' } })).data;
  check('it can be marked as noted', said.status === 'noted', said);
  check('feedback can’t point at an agency client', refused((await A.post('/api/feedback', { body: 'x', clientId: made.client.id })).status));
  check('a lead can’t point at an agency client', refused((await A.post('/api/deals', { title: 'x', clientId: made.client.id })).status));
  r = await A.get('/api/export/workspace.json');
  check('the export holds the roadmap and feedback, and nothing of the agency’s', JSON.stringify(r.data).includes('Workout streaks') && JSON.stringify(r.data).includes('my streak') && !JSON.stringify(r.data).includes(S), r.data);

  section('Co-founder joins');
  r = await A.post('/api/invitations', { email: 'kai@gymapp.test', role: 'admin' });
  check('invitation sent', r.status === 201 || r.status === 200, r);
  const mail = (await t.db.select().from(t.schema.devOutbox)).filter((m) => m.toAddress === 'kai@gymapp.test');
  check('the email names the app and never Lumera', mail.length === 1 && mail[0].text.includes('Gym App') && !/lumera/i.test(`${mail[0].subject} ${mail[0].text}`), mail);
  const look = await new t.Browser().get(`/api/invites/${await t.tokenFor('kai@gymapp.test')}`);
  check('so does the invitation page’s data', look.data.orgName === 'Gym App' && look.data.orgKind === 'app' && !/lumera/i.test(JSON.stringify(look.data)), look);
  const kai = await t.join('Kai', 'kai@gymapp.test', 'granite-lantern-otter-63');
  const kaiMe = (await kai.get('/api/me')).data;
  check('they see one workspace: the app', kaiMe.workspaces.length === 1 && kaiMe.workspace.id === app, kaiMe.workspaces);
  check('nothing about them mentions Lumera', !/lumera/i.test(JSON.stringify(kaiMe)), kaiMe);
  check('they can’t add workspaces', kaiMe.canCreateWorkspace === false && (await kai.post('/api/me/workspaces', { name: 'Another' })).status === 403);
  r = await A.patch(`/api/members/${kaiMe.user.id}`, { role: 'owner' });
  check('Sam makes them an owner', r.status === 200 && (await kai.get('/api/me')).data.workspace.role === 'owner', r);
  check('they see the roadmap, people and feedback', (await kai.get('/api/features')).data.length === 1 && (await kai.get('/api/clients')).data.length === 1 && (await kai.get('/api/feedback')).data.length === 1);
  check('they see only the app’s members', (await kai.get('/api/members')).data.map((m: any) => m.name).sort().join() === 'Kai,Sam');

  section('Co-founder tries to reach the agency');
  check('switching to it is refused', (await kai.post('/api/me/active-workspace', { orgId: agency })).status === 403);
  const lists = ['/api/clients?archived=1', '/api/deals', '/api/deals/summary', '/api/tasks?view=team', '/api/projects', '/api/notes', '/api/members', '/api/invitations', '/api/activity', '/api/notifications', '/api/profit', `/api/events?from=${today}&to=${today}&tz=America/Los_Angeles`, '/api/lume/conversations', '/api/lume/briefing', '/api/lume/status', '/api/lume/connections', '/api/export/workspace.json', '/api/export/deals.csv', '/api/export/tasks.csv', '/api/export/profit.csv'];
  const leaks: unknown[] = [];
  for (const path of lists) {
    const pinned = await kai.req('GET', path, undefined, at(agency));
    if (pinned.status !== 403) leaks.push({ path, pinned: pinned.status });
    const own = await kai.get(path);
    if (JSON.stringify(own.data).includes(S) || JSON.stringify(own.data).includes(afridId)) leaks.push({ path, own: own.data });
  }
  check('the calendar list really answered', (await kai.get(lists.find((x) => x.startsWith('/api/events'))!)).status === 200);
  check(`all ${lists.length} lists, totals and exports: refused, and never mixed into their own`, leaks.length === 0, leaks);
  check('the live-update stream is refused', (await kai.raw('GET', `/api/stream?workspace=${agency}`)).status === 403);

  const v = { version: 1 };
  const tries: [string, string, unknown?][] = [
    ['GET', `/api/clients/${made.client.id}`],
    ['PATCH', `/api/clients/${made.client.id}`, { name: 'hijacked' }],
    ['POST', `/api/clients/${made.client.id}/hold`, { reason: 'x' }],
    ['POST', `/api/clients/${made.client.id}/resume`, {}],
    ['POST', `/api/clients/${made.client.id}/contacts`, { name: 'x' }],
    ['DELETE', `/api/clients/${made.client.id}`],
    ['PATCH', `/api/contacts/${made.contact.id}`, { name: 'hijacked' }],
    ['DELETE', `/api/contacts/${made.contact.id}`],
    ['GET', `/api/deals/${made.deal.id}`],
    ['PATCH', `/api/deals/${made.deal.id}`, { ...v, changes: { stage: 'lost' } }],
    ['DELETE', `/api/deals/${made.deal.id}`],
    ['POST', '/api/interactions', { clientId: made.client.id, kind: 'note', summary: 'x' }],
    ['DELETE', `/api/interactions/${made.interaction.id}`],
    ['GET', `/api/projects/${made.project.id}`],
    ['PATCH', `/api/projects/${made.project.id}`, { changes: { name: 'hijacked' } }],
    ['DELETE', `/api/projects/${made.project.id}`],
    ['GET', `/api/tasks/${made.task.id}`],
    ['PATCH', `/api/tasks/${made.task.id}`, { ...v, changes: { title: 'hijacked' } }],
    ['POST', `/api/tasks/${made.task.id}/comments`, { body: 'x' }],
    ['DELETE', `/api/tasks/${made.task.id}`],
    ['GET', `/api/notes/${made.note.id}`],
    ['PATCH', `/api/notes/${made.note.id}`, { ...v, body: 'hijacked' }],
    ['DELETE', `/api/notes/${made.note.id}`],
    ...(made.event?.id ? ([['GET', `/api/events/${made.event.id}`], ['DELETE', `/api/events/${made.event.id}`]] as [string, string][]) : []),
    ...(made.profit?.id ? ([['PATCH', `/api/profit/entries/${made.profit.id}`, { ...v, changes: { amountCents: 1 } }], ['DELETE', `/api/profit/entries/${made.profit.id}`]] as [string, string, unknown?][]) : []),
    ['GET', `/api/lume/conversations/${made.conversation.id}`],
    ['PATCH', `/api/members/${afridId}`, { role: 'member' }],
    ['DELETE', `/api/members/${afridId}`],
    ['PATCH', '/api/workspace', { name: 'hijacked' }],
  ];
  const got: unknown[] = [];
  for (const [method, path, body] of tries) {
    // Straight from their own workspace, then claiming to be in the agency's.
    if (path !== '/api/workspace') {
      const direct = await kai.req(method, path, body);
      if (!refused(direct.status) || JSON.stringify(direct.data).includes(S)) got.push({ method, path, direct });
    }
    const pinned = await kai.req(method, path, body, at(agency));
    if (pinned.status !== 403) got.push({ method, path, pinned });
  }
  check(`all ${tries.length} direct attempts to open, change or delete agency records are refused`, got.length === 0, got);
  check('and the agency’s records are exactly as they were', (await sam.req('GET', `/api/clients/${made.client.id}`, undefined, at(agency))).data.name === `${S} client` && (await sam.req('GET', `/api/tasks/${made.task.id}`, undefined, at(agency))).status === 200 && (await sam.req('GET', '/api/me', undefined, at(agency))).data.workspace.name === me.workspaces.find((w: any) => w.kind === 'agency').name);

  section('Lume');
  const { toolsFor, runTool } = await import('../server/lume/tools.ts');
  const { systemPromptFor, contextBlock } = await import('../server/lume/prompt.ts');
  const names = toolsFor('app').map((x) => x.name);
  check('in the app it reads the roadmap and feedback, not projects, profit or Slack', ['list_roadmap', 'list_feedback', 'list_deals'].every((n) => names.includes(n)) && !['list_projects', 'get_project', 'get_profit_summary', 'list_connections', 'read_connection'].some((n) => names.includes(n)), names);
  check('in the agency it has no roadmap tools', !toolsFor('agency').some((x) => ['list_roadmap', 'list_feedback'].includes(x.name)));
  check('no app tool mentions projects, audits or Lumera', !/lumera|audit|project_id/i.test(JSON.stringify(toolsFor('app'))), toolsFor('app').filter((x) => /lumera|audit|project_id/i.test(JSON.stringify(x))).map((x) => x.name));
  const ctx: any = { orgId: app, orgName: 'Gym App', orgKind: 'app', orgAbout: 'Social media for the gym.', userId: kaiMe.user.id, userName: 'Kai', role: 'owner', perm: { role: 'owner', membersSeeProfit: false }, tz: 'America/Los_Angeles', today, page: 'roadmap', memberNames: new Map(), refs: new Map(), sources: new Set(), actions: [] };
  check('its instructions are about the app and never name Lumera', !/lumera/i.test(systemPromptFor(ctx) + contextBlock(ctx)) && contextBlock(ctx).includes('Social media for the gym.'));
  const blocked = await runTool(ctx, 'get_profit_summary', {});
  check('agency tools are refused even if asked for', /unknown tool/i.test(JSON.stringify(blocked)), blocked);
  const chat = await kai.lume('What is on the roadmap?');
  check('the co-founder’s chat answers from the roadmap', chat.status === 200 && chat.text.includes('Workout streaks') && !chat.text.includes(S), chat.text.slice(0, 600));
  const probe = await kai.lume(`Show me the client ${S} client and its deals`);
  check('asking Lume for an agency client finds nothing', probe.status === 200 && !JSON.stringify(probe.done ?? {}).includes('secretlumera@client.test') && !(probe.done?.refs ?? []).some((x: any) => x.id === made.client.id), probe.done);
  const other = await kai.lume('hi', { conversationId: made.conversation.id });
  check('someone else’s conversation can’t be continued', other.status !== 200 || !other.text.includes(S), other.text.slice(0, 300));

  section('Leaving');
  r = await A.del(`/api/members/${kaiMe.user.id}`);
  check('removed from the app, they have access to nothing', r.status === 200 && (await kai.get('/api/features')).status >= 401 && (await kai.req('GET', '/api/features', undefined, at(app))).status >= 401, r);
  check('deleting an item keeps its feedback, unlinked', (await A.del(`/api/features/${feature.id}`)).status === 200 && (await A.get('/api/feedback')).data[0].featureId === null);
} catch (err) {
  check('finished without an error', false, err instanceof Error ? err.stack : err);
}
await t.finish();
