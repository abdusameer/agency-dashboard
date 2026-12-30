// Roadmap and feedback. These exist only in app workspaces.
import { Hono, type MiddlewareHandler } from 'hono';
import { ApiError, notFound, readJson } from '../http.ts';
import type { AppEnv } from '../auth/context.ts';
import { actorOf } from './helpers.ts';
import * as svc from '../services/roadmap.ts';
import { getProgress, linkPull } from '../services/github.ts';
import { featurePatchSchema, featureSchema, feedbackPatchSchema, feedbackSchema, pullLinkSchema } from '../../shared/schemas.ts';

const appOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('org').kind !== 'app') throw notFound('That page');
  await next();
};

export const features = new Hono<AppEnv>();
features.use('*', appOnly);
features.get('/', async (c) => c.json(await svc.listFeatures(c.get('org').id)));
features.post('/', async (c) => c.json(await svc.createFeature(actorOf(c), await readJson(c, featureSchema)), 201));
features.get('/:id', async (c) => c.json(await svc.getFeature(c.get('org').id, c.req.param('id'))));
features.patch('/:id', async (c) => {
  const input = await readJson(c, featurePatchSchema);
  return c.json(await svc.updateFeature(actorOf(c), c.req.param('id'), input.version, input.changes));
});
features.delete('/:id', async (c) => {
  await svc.deleteFeature(actorOf(c), c.req.param('id'));
  return c.json({ ok: true });
});

export const feedback = new Hono<AppEnv>();
feedback.use('*', appOnly);
feedback.get('/', async (c) => c.json(await svc.listFeedback(c.get('org').id)));
feedback.post('/', async (c) => c.json(await svc.createFeedback(actorOf(c), await readJson(c, feedbackSchema)), 201));
feedback.patch('/:id', async (c) => {
  const input = await readJson(c, feedbackPatchSchema);
  return c.json(await svc.updateFeedback(actorOf(c), c.req.param('id'), input.version, input.changes));
});
feedback.delete('/:id', async (c) => {
  await svc.deleteFeedback(actorOf(c), c.req.param('id'));
  return c.json({ ok: true });
});

export const progress = new Hono<AppEnv>();
progress.use('*', appOnly);
progress.get('/', async (c) => c.json(await getProgress(c.get('org'), c.req.query('refresh') === '1')));
progress.put('/pulls/:number', async (c) => {
  const number = Number(c.req.param('number'));
  if (!Number.isInteger(number) || number < 1 || number > 2_000_000_000) throw new ApiError(422, 'invalid', 'Choose a pull request from the list.');
  const { featureId } = await readJson(c, pullLinkSchema);
  return c.json(await linkPull(actorOf(c), c.get('org'), number, featureId));
});
