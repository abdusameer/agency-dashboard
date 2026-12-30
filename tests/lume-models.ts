// Lume's model choice, verified without any paid API call.
//
// A local stand-in for the Anthropic API (on 127.0.0.1) records which model
// each request asks for. Checks: Haiku by default for chat and the daily
// briefing; Sonnet only for a message that asks for it (in words or with the
// one-message switch); back to Haiku on the next message; and when a model
// isn't available, Lume says so and never tries a different model.
//
//   npm run test:lume
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { check, section, boot } from './inprocess.ts';

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const available = new Set([HAIKU, SONNET]);
const messagesNotFound = new Set<string>();
const calls: { path: string; model?: string; stream?: boolean; key?: string }[] = [];

const read = (req: IncomingMessage) => new Promise<string>((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b)); });
const notFound = (res: ServerResponse, model: string) => {
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `model: ${model}` } }));
};

const fake = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const key = String(req.headers['x-api-key'] ?? '');
  const m = /^\/v1\/models\/([^/]+)$/.exec(url.pathname);
  if (req.method === 'GET' && m) {
    calls.push({ path: 'models', model: m[1], key });
    if (!available.has(m[1])) return notFound(res, m[1]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ type: 'model', id: m[1], display_name: m[1], created_at: '2026-01-01T00:00:00Z' }));
  }
  if (req.method === 'POST' && url.pathname === '/v1/messages') {
    const body = JSON.parse(await read(req));
    calls.push({ path: 'messages', model: body.model, stream: body.stream, key });
    if (messagesNotFound.has(body.model)) return notFound(res, body.model);
    const usage = { input_tokens: 120, output_tokens: 18 };
    if (!body.stream) {
      // The daily briefing (structured JSON output).
      // Like the real API: these limits in an output schema are refused.
      if (/"(maxItems|minimum|maximum|multipleOf|oneOf|not)":/.test(JSON.stringify(body.output_config?.format?.schema ?? {}))) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Unsupported schema feature.' } }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 'msg_local', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, usage,
        content: [{ type: 'text', text: JSON.stringify({ summary: `Briefing written by ${body.model}.`, priorities: [{ text: 'Call Brightside about the proposal.' }] }) }] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { id: 'msg_local', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1 } } });
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `Answered by ${body.model}.` } });
    ev('content_block_stop', { index: 0 });
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 18 } });
    ev('message_stop', {});
    return res.end();
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
const port = (fake.address() as AddressInfo).port;

const t = await boot('sam@lumera.test', { ANTHROPIC_API_KEY: 'sk-ant-local-test-not-a-real-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, LUME_DEMO_MODE: 'off', LUME_MODEL: '', LUME_SONNET_MODEL: '', LUME_REQUESTS_PER_MINUTE: '100' });
const lastModelCall = () => calls.filter((c) => c.path === 'messages').at(-1)?.model;
const messageCalls = () => calls.filter((c) => c.path === 'messages').length;

try {
  const sam = await t.join('Sam', 'sam@lumera.test', 'harbor-violet-kettle-82');
  section('Configuration');
  let r = await sam.get('/api/lume/status');
  check('Lume is live with Haiku as default and Sonnet on request', r.data.mode === 'live' && r.data.model === HAIKU && r.data.sonnetModel === SONNET, r.data);
  check('every request goes to the local stand-in, not Anthropic', calls.every((c) => c.key === 'sk-ant-local-test-not-a-real-key'));

  section('Default and one-message Sonnet');
  let c = await sam.lume('What’s due today?');
  check('chat uses Haiku by default', lastModelCall() === HAIKU && c.done?.model === HAIKU && c.done?.text.includes(HAIKU), { call: lastModelCall(), done: c.done });
  const start = c.events.find((e) => e.type === 'start');
  check('the panel is told which model is answering', start?.model === HAIKU && start?.modelLabel === 'Claude Haiku', start);
  const conv = c.done?.id ? c.events.find((e) => e.type === 'start').conversationId : null;
  c = await sam.lume('Use Sonnet for this: summarise the pipeline for the week.', { conversationId: conv });
  check('“Use Sonnet for this” sends that message to Sonnet', lastModelCall() === SONNET && c.done?.model === SONNET, { call: lastModelCall(), model: c.done?.model });
  c = await sam.lume('And what about overdue tasks?', { conversationId: conv });
  check('the next message is back on Haiku', lastModelCall() === HAIKU && c.done?.model === HAIKU, lastModelCall());
  c = await sam.lume('Draft a follow-up email to Brightside.', { conversationId: conv, model: 'sonnet' });
  check('the one-message switch sends that message to Sonnet', lastModelCall() === SONNET, lastModelCall());
  c = await sam.lume('Thanks. Now a Slack reply.', { conversationId: conv });
  check('…and the following message is Haiku again', lastModelCall() === HAIKU, lastModelCall());
  for (const phrase of ['Can you answer this with Sonnet?', 'sonnet for this one please', '/sonnet what changed this week']) {
    await sam.lume(phrase);
    check(`“${phrase}” asks for Sonnet`, lastModelCall() === SONNET, lastModelCall());
  }
  await sam.lume('What is Claude Sonnet, and is Lume using it?');
  check('just mentioning Sonnet doesn’t switch models', lastModelCall() === HAIKU, lastModelCall());

  section('Daily briefing');
  r = await sam.get('/api/lume/briefing?refresh=1');
  check('briefing is written by Haiku', lastModelCall() === HAIKU && r.data.model === HAIKU && !r.data.aiError, { call: lastModelCall(), model: r.data.model, err: r.data.aiError });

  section('A model that isn’t available');
  available.delete(SONNET);
  // Availability is cached for a few minutes in normal use; start cold here.
  (await import('../server/lume/models.ts')).forgetModelChecks();
  const before = messageCalls();
  c = await sam.lume('Use Sonnet for this: draft the proposal follow-up.');
  const err = c.events.find((e) => e.type === 'error');
  check('Lume says Sonnet is unavailable', err?.code === 'lume_model_unavailable' && /Sonnet/.test(err.message) && /didn’t switch/.test(err.message), err);
  check('…and makes no answer request at all (no silent switch to Haiku)', messageCalls() === before, { before, after: messageCalls() });
  check('the failed answer isn’t labelled with a model', c.done?.model === null && Boolean(c.done?.error), c.done);
  c = await sam.lume('OK, without it then: draft the proposal follow-up.');
  check('without asking for Sonnet, Haiku still answers', lastModelCall() === HAIKU && !c.events.some((e) => e.type === 'error'), lastModelCall());
  available.add(SONNET);
  messagesNotFound.add(SONNET);
  await new Promise((r2) => setTimeout(r2, 5));
  const before2 = messageCalls();
  c = await sam.lume('Use Sonnet for this: one more time.');
  const err2 = c.events.find((e) => e.type === 'error');
  check('if Sonnet disappears mid-request, Lume reports it', err2?.code === 'lume_model_unavailable', err2);
  check('…after exactly one Sonnet attempt and no Haiku retry', messageCalls() === before2 + 1 && lastModelCall() === SONNET, calls.slice(-3));
  messagesNotFound.clear();
  messagesNotFound.add(HAIKU);
  await t.db.delete(t.schema.lumeBriefings);
  const before3 = messageCalls();
  r = await sam.get('/api/lume/briefing?refresh=1');
  check('briefing reports Haiku unavailable instead of using Sonnet', /isn’t available/.test(r.data.aiError ?? '') && messageCalls() === before3 + 1 && lastModelCall() === HAIKU, { err: r.data.aiError, calls: calls.slice(-2) });
  messagesNotFound.clear();

  section('Cost and privacy');
  const usage = (await sam.get('/api/lume/status')).data.usage;
  check('usage is still counted against the daily limit', usage.requests > 0, usage);
  check('no request reached api.anthropic.com (all local)', calls.length > 0 && calls.every((x) => x.key?.startsWith('sk-ant-local-test')), calls.length);
} finally {
  fake.close();
  await t.finish();
}
