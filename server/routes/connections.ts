import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../auth/context.ts';
import { ApiError, notFound, readJson } from '../http.ts';
import { connections, connect, disconnect, provider, beginSlack, finishSlack } from '../lume/connections.ts';

export const connectionRoutes = new Hono<AppEnv>();
const identity = (c: Context<AppEnv>) => ({ orgId: c.get('org').id, userId: c.get('user').id });

// The accounts on offer are the agency's own, so app workspaces have none.
connectionRoutes.use('*', async (c, next) => {
  if (c.get('org').kind === 'app') throw notFound('That page');
  await next();
});
connectionRoutes.get('/', async c => c.json(await connections(identity(c))));
connectionRoutes.post('/slack/start', c => c.json(beginSlack(identity(c))));
connectionRoutes.post('/slack/finish', async c => {
  const input = await readJson(c, z.object({ state: z.string().min(1).max(4096), code: z.string().min(1).max(4096) }));
  await finishSlack(identity(c), input.state, input.code);
  return c.json({ ok: true });
});
connectionRoutes.post('/:id', async c => {
  const p = provider(c.req.param('id'));
  if (p.auth === 'slack') throw new ApiError(400, 'oauth_required', 'Use Connect Slack to authorize your account.');
  const input = await readJson(c, z.object({ token: z.string().trim().max(8192).optional() }));
  if (p.auth === 'bearer' && !input.token) throw new ApiError(400, 'token_required', 'Enter your provider access token.');
  return c.json(await connect(identity(c), p, { token: p.auth === 'none' ? '' : input.token! }));
});
connectionRoutes.delete('/:id', async c => {
  await disconnect(identity(c), c.req.param('id'));
  return c.json({ ok: true });
});
