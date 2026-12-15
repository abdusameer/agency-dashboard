// One realistic agency workflow, start to finish, on a throwaway database:
// add a business and its contacts, open a deal, assign an owner, quote it,
// log a call, schedule a follow-up, move it through the pipeline, win it and
// start the linked project. Then check that the dashboard totals, follow-up
// list, project tasks, client page and exports all reflect what happened.
//
//   npm run test:crm
import { check, section, boot } from './inprocess.ts';

const t = await boot('sam@lumera.test', { LUME_DEMO_MODE: 'on', ANTHROPIC_API_KEY: '' });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
const plus = (n: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

try {
  section('Staff');
  const sam = await t.join('Sam', 'sam@lumera.test', 'harbor-violet-kettle-82');
  await sam.post('/api/invitations', { email: 'afrid@lumera.test', role: 'admin' });
  const afrid = await t.join('Afrid', 'afrid@lumera.test', 'cobalt-ridge-sparrow-47');
  const afridId = (await afrid.get('/api/me')).data.user.id;
  check('Sam (owner) and Afrid (admin) are in', (await sam.get('/api/members')).data.length === 2);

  section('Business and contacts');
  let r = await sam.post('/api/clients', { name: 'Brightside Plumbing', contactName: 'Rosa Diaz', contactEmail: 'rosa@brightside.test', website: 'brightsideplumbing.test', status: 'lead' });
  check('business added as a lead', r.status === 201, r.data);
  const clientId = r.data.id;
  r = await sam.post(`/api/clients/${clientId}/contacts`, { name: 'Tom Diaz', email: 'tom@brightside.test', phone: '555-0142', role: 'Owner' });
  check('second contact added', r.status === 201, r.data);
  const tomId = r.data.id;
  r = await sam.get(`/api/clients/${clientId}`);
  const rosa = r.data.contacts.find((c: any) => c.name === 'Rosa Diaz');
  check('client page lists both contacts, Rosa primary', r.data.contacts.length === 2 && rosa?.isPrimary === true, r.data.contacts);

  section('Deal, owner and quote');
  r = await sam.post('/api/deals', { title: 'Website rebuild + missed-call text-back', clientId, contactId: rosa.id, service: 'website', source: 'website_audit', stage: 'new', idempotencyKey: 'brightside-deal-1' });
  let deal = r.data.deal ?? r.data;
  check('deal created as New lead', r.status === 201 && deal.stage === 'new', r.data);
  r = await sam.patch(`/api/deals/${deal.id}`, { version: deal.version, changes: { ownerId: afridId, valueCents: 240000, billing: 'one_time', nextStep: 'Call Rosa about the audit' } });
  check('Afrid assigned as owner and $2,400 quoted', r.status === 200 && r.data.ownerId === afridId && r.data.valueCents === 240000, r.data);
  deal = r.data;
  r = await afrid.get(`/api/deals?ownerId=${afridId}`);
  check('the deal shows in Afrid’s deals', r.data.some((d: any) => d.id === deal.id), r.data);

  section('Conversation and follow-up');
  r = await afrid.post('/api/interactions', { clientId, dealId: deal.id, contactId: rosa.id, kind: 'call', summary: 'Walked Rosa through the audit. They lose ~10 calls a week after hours. Wants pricing for the rebuild plus text-back.', followUpOn: today });
  check('call logged with a follow-up for today', r.status === 201, r.data);
  r = await sam.get('/api/deals?followUps=1');
  check('deal appears in the follow-up list', r.data.some((d: any) => d.id === deal.id && d.followUpOn === today), r.data);
  check('the deal remembers when we last spoke', r.data.some((d: any) => d.id === deal.id && d.lastContactAt && Date.now() - Date.parse(d.lastContactAt) < 5 * 60_000), r.data);
  r = await sam.get('/api/deals/summary');
  check('dashboard counts it as a follow-up due', r.data.followUpsDue >= 1 && r.data.openCount === 1 && r.data.openOneTimeCents === 240000, r.data);
  deal = (await sam.get(`/api/deals/${deal.id}`)).data.deal ?? (await sam.get(`/api/deals/${deal.id}`)).data;

  section('Pipeline');
  for (const stage of ['contacted', 'audit', 'proposal']) {
    r = await afrid.patch(`/api/deals/${deal.id}`, { version: deal.version, changes: { stage, ...(stage === 'proposal' ? { followUpOn: plus(3), nextStep: 'Proposal sent; check in Friday' } : {}) } });
    check(`moved to ${stage}`, r.status === 200 && r.data.stage === stage, r.data);
    deal = r.data;
  }
  r = await sam.patch(`/api/deals/${deal.id}`, { version: 1, changes: { stage: 'won' } });
  check('a stale edit is refused, not overwritten', r.status === 409, r.data);
  r = await sam.get('/api/deals?followUps=1');
  check('rescheduled follow-up leaves today’s list', !r.data.some((d: any) => d.id === deal.id), r.data);
  r = await sam.post('/api/projects', { name: 'Brightside website', dealId: deal.id });
  check('a project can’t start before the deal is won', r.status === 409 && r.data.error.code === 'deal_not_won', r.data);
  r = await afrid.patch(`/api/deals/${deal.id}`, { version: deal.version, changes: { stage: 'won' } });
  check('marked won', r.status === 200 && r.data.stage === 'won' && Boolean(r.data.closedAt), r.data);
  deal = r.data;
  r = await sam.get(`/api/clients/${clientId}`);
  check('client became active', r.data.client?.status === 'active' || r.data.status === 'active', r.data.client ?? r.data);

  section('Linked project');
  r = await afrid.post('/api/projects', { name: 'Brightside website rebuild', dealId: deal.id, leadId: afridId, startDate: today, templates: ['discovery', 'design'], idempotencyKey: 'brightside-project-1' });
  check('project started from the won deal with starter tasks', r.status === 201 && r.data.tasksCreated > 0 && r.data.project.clientId === clientId, r.data);
  const project = r.data.project;
  const tasksCreated = r.data.tasksCreated;
  r = await sam.get(`/api/deals/${deal.id}`);
  const linked = r.data.deal ?? r.data;
  check('deal now points at the project', linked.projectId === project.id, linked);
  r = await sam.post('/api/projects', { name: 'Second copy', dealId: deal.id });
  check('a deal can’t start a second project', r.status === 409 && r.data.error.code === 'deal_has_project', r.data);
  r = await afrid.get(`/api/tasks?projectId=${project.id}`);
  const tasks = r.data.items ?? r.data;
  check(`project has its ${tasksCreated} starter tasks, assigned to Afrid`, tasks.length === tasksCreated && tasks.every((x: any) => x.assigneeIds?.includes(afridId) ?? x.assignees?.some((a: any) => (a.id ?? a) === afridId)), tasks.slice(0, 2));

  section('Dashboard, client page and exports');
  r = await sam.get('/api/deals/summary');
  check('dashboard: no open deals, one won this month for $2,400', r.data.openCount === 0 && r.data.wonThisMonthCount === 1 && r.data.wonThisMonthOneTimeCents === 240000 && r.data.followUpsDue === 0, r.data);
  r = await sam.get(`/api/clients/${clientId}`);
  check('client page: 2 contacts, 1 won deal, 1 logged call', r.data.contacts.length === 2 && r.data.deals.length === 1 && r.data.deals[0].stage === 'won' && r.data.interactions.length === 1, { c: r.data.contacts.length, d: r.data.deals, i: r.data.interactions.length });
  r = await sam.get('/api/clients');
  const row = r.data.find((c: any) => c.id === clientId);
  check('clients list shows last contact and no open deals', row.openDeals === 0 && Boolean(row.lastTouchAt), row);
  r = await sam.get('/api/export/workspace.json');
  const dump = r.data;
  check('JSON export includes the client, both contacts, the deal (with project), the call, project and tasks',
    dump.clients.some((c: any) => c.id === clientId) && dump.contacts.filter((c: any) => c.clientId === clientId).length === 2 && dump.deals.some((d: any) => d.id === deal.id && d.projectId === project.id && d.stage === 'won') && dump.interactions.length === 1 && dump.projects.some((p: any) => p.id === project.id) && dump.tasks.filter((x: any) => x.projectId === project.id).length === tasksCreated,
    Object.keys(dump));
  r = await sam.get('/api/export/deals.csv');
  const csv = String(r.data);
  check('deals CSV has the won deal, its $2,400 quote, owner and project', csv.includes('Website rebuild + missed-call text-back') && csv.includes('2400.00') && csv.includes(',won,') && csv.includes('Afrid') && csv.includes('Brightside website rebuild'), csv.split('\n').slice(0, 2));
  const tom = dump.contacts.find((c: any) => c.id === tomId);
  check('contact details exported as entered', tom?.phone === '555-0142' && tom?.role === 'Owner', tom);

  section('Lume with the same client (demo mode: scripted from real records, no API call)');
  let c = await afrid.lume('Draft a follow-up email to Brightside Plumbing.');
  const email = c.done?.text ?? '';
  check('email draft has a subject line and a ready-to-send body', /^Subject: .+/m.test(email) && /Hi Rosa,/.test(email) && /Best,\nAfrid/.test(email), email);
  check('…addressed using the recorded contact and email', email.includes('rosa@brightside.test'), email);
  check('…and explains Lume can’t send it', /can’t send email/.test(email), email);
  c = await afrid.lume('Draft a Slack reply about Brightside Plumbing for the team.');
  const slack = c.done?.text ?? '';
  check('Slack reply is short and grounded in the deal', /^Slack reply:\n/m.test(slack) && slack.includes('Won') && slack.split('\n')[1].length < 280, slack);
  check('…and says it can only read Slack, not post', /only read Slack/.test(slack), slack);
  c = await afrid.lume('Suggest a folder and file names for Brightside Plumbing.');
  const folder = c.done?.text ?? '';
  check('folder suggestion uses the client name and dated, slugged file names', folder.includes('Clients/Brightside Plumbing/') && new RegExp(`${today}_brightside-plumbing_proposal_v1\\.pdf`).test(folder) && /Suggestion:/.test(folder), folder);
  check('…and says it can’t create or move files', /can’t create or move files/.test(folder), folder);
  c = await afrid.lume('Summarise Brightside Plumbing activity.');
  check('client summary includes the stage and the logged call', /Won/.test(c.done?.text ?? '') && /call by Afrid/.test(c.done?.text ?? ''), c.done?.text);
  c = await afrid.lume('I just sent the email to Brightside Plumbing — log it.');
  const action = c.events.find((e) => e.type === 'action')?.action;
  check('logging is proposed with a preview, not saved', action?.kind === 'log_interaction' && action.status === 'proposed' && action.payload.log.clientName === 'Brightside Plumbing', action);
  const before = (await sam.get(`/api/clients/${clientId}`)).data.interactions.length;
  check('…nothing is in the client log before confirming', before === 1, before);
  r = await afrid.post(`/api/lume/actions/${action.id}/confirm`, {});
  check('confirming saves exactly one log entry', r.status === 200 && r.data.status === 'confirmed' && (await sam.get(`/api/clients/${clientId}`)).data.interactions.length === 2, r.data);
  r = await afrid.post(`/api/lume/actions/${action.id}/confirm`, {});
  check('confirming twice doesn’t save it twice', (await sam.get(`/api/clients/${clientId}`)).data.interactions.length === 2);
  r = await sam.post(`/api/lume/actions/${action.id}/confirm`, {});
  check('someone else can’t confirm Afrid’s proposal', r.status === 404, r.status);

  section('Client on hold');
  r = await sam.post('/api/clients', { name: 'Juniper Dental', contactName: 'Mei Park', status: 'active' });
  const heldId = r.data.id;
  r = await sam.post('/api/deals', { title: 'Juniper voice receptionist', clientId: heldId, service: 'receptionist', source: 'referral', stage: 'proposal', idempotencyKey: 'juniper-deal-1' });
  const jDeal = r.data.deal ?? r.data;
  r = await sam.patch(`/api/deals/${jDeal.id}`, { version: jDeal.version, changes: { followUpOn: plus(-2) } });
  check('Juniper has an overdue follow-up', r.status === 200, r.data);
  r = await sam.post('/api/projects', { name: 'Juniper site refresh', clientId: heldId, status: 'active', leadId: afridId });
  const jActive = r.data.project ?? r.data;
  r = await sam.post('/api/projects', { name: 'Juniper ads', clientId: heldId, status: 'planned' });
  const jPlanned = r.data.project ?? r.data;
  r = await sam.post('/api/tasks', { title: 'Juniper homepage copy', projectId: jActive.id, dueDate: plus(-1), assigneeIds: [afridId] });
  const lateTask = r.data.task ?? r.data;
  r = await sam.post('/api/tasks', { title: 'Juniper photo shoot brief', projectId: jActive.id, dueDate: today, assigneeIds: [afridId] });
  const todayTask = r.data.task ?? r.data;
  r = await sam.post('/api/tasks', { title: 'Order business cards', dueDate: today, assigneeIds: [afridId] });
  const otherTask = r.data.task ?? r.data;
  r = await sam.get('/api/tasks?view=overdue');
  check('before the hold, its late task is overdue', r.data.items.some((x: any) => x.id === lateTask.id), r.data.items);
  const dueBefore = (await sam.get('/api/deals/summary')).data.followUpsDue;

  r = await sam.post(`/api/clients/${heldId}/hold`, { reason: 'x'.repeat(301) });
  check('a reason over 300 characters is refused', r.status === 422, r.data);
  r = await sam.post(`/api/clients/${heldId}/hold`, { until: 'next week' });
  check('an expected-back date must be a real date', r.status === 422, r.data);
  r = await sam.post(`/api/clients/${heldId}/hold`, { reason: 'Budget freeze until January', until: plus(30) });
  check('Sam puts Juniper on hold with a reason and return date', r.status === 200 && r.data.hold?.reason === 'Budget freeze until January' && r.data.hold?.until === plus(30) && Boolean(r.data.hold?.since), r.data);
  const since = r.data.hold.since;
  r = await sam.get('/api/clients');
  check('clients list shows the hold', r.data.find((c: any) => c.id === heldId)?.hold?.reason === 'Budget freeze until January', r.data);
  r = await sam.get(`/api/projects?clientId=${heldId}`);
  const byId = new Map(r.data.map((p: any) => [p.id, p]));
  check('active and planned projects are paused', [jActive.id, jPlanned.id].every((id) => (byId.get(id) as any)?.status === 'on_hold' && (byId.get(id) as any)?.pausedByHold && (byId.get(id) as any)?.clientOnHold), r.data);
  r = await sam.get(`/api/tasks?projectId=${jActive.id}`);
  check('its tasks are flagged on hold', r.data.items.length === 2 && r.data.items.every((x: any) => x.onHold), r.data.items);
  r = await sam.get('/api/tasks?view=overdue');
  check('…and leave the overdue list', !r.data.items.some((x: any) => x.id === lateTask.id), r.data.items);
  r = await sam.get('/api/deals?followUps=1');
  check('its deal leaves the follow-up list', !r.data.some((d: any) => d.id === jDeal.id), r.data);
  r = await sam.get(`/api/deals/${jDeal.id}`);
  check('…and is marked as a client on hold', (r.data.deal ?? r.data).clientOnHold === true, r.data);
  r = await sam.get('/api/deals/summary');
  check('dashboard follow-ups due drops by one', r.data.followUpsDue === dueBefore - 1, { before: dueBefore, after: r.data.followUpsDue });
  const list = (x: any) => (x.items ?? x) as any[];
  let notes = list((await afrid.get('/api/notifications')).data);
  check('the team is told Juniper is on hold', notes.some((n) => n.kind === 'client_hold' && n.title === 'Juniper Dental is on hold' && /Budget freeze/.test(n.body)), notes);
  notes = list((await sam.get('/api/notifications')).data);
  check('…but not the person who did it', !notes.some((n) => n.kind === 'client_hold'), notes);
  r = await sam.get('/api/activity');
  check('the activity log records the hold', JSON.stringify(r.data).includes('put Juniper Dental on hold'), r.data);

  const { runReminders } = await import('../server/services/reminders.ts');
  await runReminders(new Date(`${today}T20:00:00Z`));
  notes = list((await afrid.get('/api/notifications')).data);
  check('due-today reminders still go out for other work', notes.some((n) => n.kind === 'task_due' && n.link?.includes(otherTask.id)), notes);
  check('…but not for a task on hold', !notes.some((n) => n.kind === 'task_due' && n.link?.includes(todayTask.id)), notes);

  r = await sam.post(`/api/clients/${heldId}/hold`, { reason: 'Budget freeze until February', until: plus(60) });
  check('editing the hold keeps the original start date', r.status === 200 && r.data.hold.since === since && r.data.hold.reason === 'Budget freeze until February', r.data);
  notes = list((await afrid.get('/api/notifications')).data);
  check('…and doesn’t notify the team twice', notes.filter((n) => n.kind === 'client_hold').length === 1, notes);
  r = await sam.patch(`/api/projects/${jPlanned.id}`, { changes: { status: 'archived' } });
  check('a paused project can still be changed by hand', r.status === 200 && r.data.status === 'archived' && !r.data.pausedByHold, r.data);

  r = await afrid.post(`/api/clients/${heldId}/resume`, {});
  check('Afrid resumes work with Juniper', r.status === 200 && r.data.hold === null, r.data);
  r = await sam.get(`/api/projects?clientId=${heldId}`);
  const after = new Map(r.data.map((p: any) => [p.id, p]));
  check('the paused project goes back to active', (after.get(jActive.id) as any)?.status === 'active' && !(after.get(jActive.id) as any)?.pausedByHold, r.data);
  r = await sam.get(`/api/projects/${jPlanned.id}`);
  check('…and the one changed by hand keeps its new status', (r.data.project ?? r.data).status === 'archived', r.data);
  r = await sam.get('/api/tasks?view=overdue');
  check('its late task is overdue again', r.data.items.some((x: any) => x.id === lateTask.id && !x.onHold), r.data.items);
  r = await sam.get('/api/deals?followUps=1');
  check('its deal is back in the follow-up list', r.data.some((d: any) => d.id === jDeal.id && !d.clientOnHold), r.data);
  notes = list((await sam.get('/api/notifications')).data);
  check('Sam is told work is back on', notes.some((n) => n.kind === 'client_hold' && n.title === 'Juniper Dental is back on'), notes);
  r = await afrid.post(`/api/clients/${heldId}/resume`, {});
  check('resuming twice is harmless', r.status === 200 && r.data.hold === null, r.data);
  r = await sam.patch(`/api/clients/${heldId}`, { archived: true });
  r = await sam.post(`/api/clients/${heldId}/hold`, {});
  check('an archived client can’t be put on hold', r.status === 409, r.data);
} finally {
  await t.finish();
}
