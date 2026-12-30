// What's happening in the app's repository, for the Progress page: open and
// merged pull requests, recent commits and the latest checks. Only ever reads.
// The key stays on the server; titles and names are other people's text and
// are treated as data.
import { and, eq } from 'drizzle-orm';
import { github } from '../env.ts';
import { db, schema } from '../db/client.ts';
import { ApiError, notFound } from '../http.ts';
import { publish } from '../realtime.ts';
import { log } from '../log.ts';
import type { Commit, Feature, Progress, ProgressData, Pull } from '../../shared/types.ts';
import { createFeature, getFeature, updateFeature } from './roadmap.ts';
import type { Actor } from './tasks.ts';

type Org = { id: string; githubRepo: string | null };
type Raw = Omit<ProgressData, 'open' | 'merged'> & { open: RawPull[]; merged: RawPull[] };
type RawPull = Omit<Pull, 'featureId' | 'featureTitle'>;

const DAY = 86_400_000;
const FRESH_MS = 60_000;
/** "Refresh" can't ask GitHub more often than this. */
const MIN_REFRESH_MS = 10_000;
const TIMEOUT_MS = 8_000;

class GitHubError extends Error {}

async function read<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${github.api}${path}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${github.token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'workspace-progress' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new GitHubError('GitHub didn’t answer. Try again in a minute.');
  }
  if (res.ok) return (await res.json()) as T;
  await res.body?.cancel();
  if (res.status === 401) throw new GitHubError('GitHub no longer accepts the key. It may have expired, so create a new one.');
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) throw new GitHubError('GitHub is asking us to slow down. Try again in a few minutes.');
  if (res.status === 403 || res.status === 404) throw new GitHubError('The key can’t read this repository. Check the repository name, and that the key includes it.');
  throw new GitHubError('GitHub had a problem. Try again in a minute.');
}

interface GhPull {
  number: number;
  title: string;
  draft?: boolean;
  state: string;
  created_at: string;
  merged_at: string | null;
  user: { login: string } | null;
}
interface GhCommit {
  sha: string;
  commit: { message: string; author: { name?: string; date?: string } | null; committer: { date?: string } | null };
  author: { login: string } | null;
}
interface GhRun {
  workflow_id: number;
  head_sha: string;
  status: string | null;
  conclusion: string | null;
  updated_at: string;
}

const text = (v: unknown, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const web = (repo: string, rest: string) => `https://github.com/${repo}${rest}`;

/** All workflows that ran on the newest commit, as one answer. Runs arrive newest first. */
function checksOf(runs: GhRun[], repo: string): ProgressData['checks'] {
  const url = web(repo, '/actions');
  if (!runs.length) return { state: 'none', at: null, url };
  const latest = new Map<number, GhRun>();
  for (const r of runs) if (r.head_sha === runs[0].head_sha && !latest.has(r.workflow_id)) latest.set(r.workflow_id, r);
  const all = [...latest.values()];
  const failed = all.some((r) => r.status === 'completed' && !['success', 'neutral', 'skipped'].includes(r.conclusion ?? ''));
  const state = failed ? 'failing' : all.some((r) => r.status !== 'completed') ? 'running' : 'passing';
  return { state, at: all.map((r) => r.updated_at).sort().at(-1) ?? null, url };
}

async function fetchRepo(repo: string): Promise<Raw> {
  const since = new Date(Date.now() - 7 * DAY).toISOString();
  const base = `/repos/${repo}`;
  const { default_branch: branch } = await read<{ default_branch: string }>(base);
  const ref = encodeURIComponent(branch);
  const [openPulls, closedPulls, recent, week, runs] = await Promise.all([
    read<GhPull[]>(`${base}/pulls?state=open&sort=created&direction=desc&per_page=50`),
    read<GhPull[]>(`${base}/pulls?state=closed&sort=updated&direction=desc&per_page=100`),
    read<GhCommit[]>(`${base}/commits?sha=${ref}&per_page=30`),
    read<GhCommit[]>(`${base}/commits?sha=${ref}&since=${since}&per_page=100`),
    // Reading checks needs its own permission; the page still works without it.
    read<{ workflow_runs: GhRun[] }>(`${base}/actions/runs?branch=${ref}&per_page=30`).then((r) => r.workflow_runs, () => null),
  ]);
  const pull = (p: GhPull): RawPull => ({
    number: p.number,
    title: text(p.title) || `Pull request ${p.number}`,
    author: text(p.user?.login, 60) || 'someone',
    state: p.merged_at ? 'merged' : p.draft ? 'draft' : 'open',
    at: p.merged_at ?? p.created_at,
    url: web(repo, `/pull/${p.number}`),
  });
  const isMerge = (c: GhCommit) => /^Merge (pull request|branch|remote)/.test(c.commit.message);
  const commit = (c: GhCommit): Commit => ({
    sha: c.sha.slice(0, 7),
    title: text(c.commit.message.split('\n')[0]) || 'No message',
    author: text(c.author?.login ?? c.commit.author?.name, 60) || 'someone',
    at: c.commit.committer?.date ?? c.commit.author?.date ?? '',
    url: web(repo, `/commit/${encodeURIComponent(c.sha)}`),
  });
  const merged = closedPulls.filter((p) => p.merged_at).map(pull).sort((a, b) => b.at.localeCompare(a.at));
  return {
    fetchedAt: new Date().toISOString(),
    branch,
    checks: runs && checksOf(runs, repo),
    open: openPulls.map(pull),
    merged,
    commits: recent.filter((c) => !isMerge(c)).map(commit).slice(0, 15),
    week: { merged: merged.filter((p) => p.at >= since).length, commits: week.filter((c) => !isMerge(c)).length, more: week.length === 100 },
  };
}

const cache = new Map<string, { at: number; data: Promise<Raw> }>();
function repoData(repo: string, refresh: boolean): Promise<Raw> {
  const hit = cache.get(repo);
  if (hit && Date.now() - hit.at < (refresh ? MIN_REFRESH_MS : FRESH_MS)) return hit.data;
  const entry = { at: Date.now(), data: fetchRepo(repo) };
  cache.set(repo, entry);
  // A failure isn't worth remembering.
  entry.data.catch(() => cache.get(repo) === entry && cache.delete(repo));
  return entry.data;
}

export async function getProgress(org: Org, refresh = false): Promise<Progress> {
  const repo = org.githubRepo;
  if (!repo) return { status: 'unset', repo: null, message: null, data: null };
  if (!github.token) return { status: 'no_key', repo, message: null, data: null };
  let raw: Raw;
  try {
    raw = await repoData(repo, refresh);
  } catch (err) {
    if (!(err instanceof GitHubError)) log.error('github.read_failed', { error: err instanceof Error ? err.message : 'unknown' });
    return { status: 'error', repo, message: err instanceof GitHubError ? err.message : 'GitHub’s answer couldn’t be read. Try again in a minute.', data: null };
  }
  const links = await db
    .select({ number: schema.featurePulls.number, featureId: schema.features.id, title: schema.features.title })
    .from(schema.featurePulls)
    .innerJoin(schema.features, and(eq(schema.features.id, schema.featurePulls.featureId), eq(schema.features.orgId, org.id)))
    .where(eq(schema.featurePulls.orgId, org.id));
  const byNumber = new Map(links.map((l) => [l.number, l]));
  const linked = (p: RawPull): Pull => ({ ...p, featureId: byNumber.get(p.number)?.featureId ?? null, featureTitle: byNumber.get(p.number)?.title ?? null });
  return { status: 'ok', repo, message: null, data: { ...raw, open: raw.open.map(linked), merged: raw.merged.map(linked) } };
}

/**
 * Links a pull request to a roadmap item, adds it as a new item, or unlinks
 * it. An open pull request means someone is building, so an item still at
 * Idea or Planned moves to Building.
 */
export async function linkPull(actor: Actor, org: Org, number: number, target: string | 'new' | null): Promise<{ feature: Feature | null; moved: boolean }> {
  const L = schema.featurePulls;
  const done = <T,>(r: T) => {
    publish(actor.orgId, { topics: ['roadmap'], actorId: actor.userId });
    return r;
  };
  if (target === null) {
    await db.delete(L).where(and(eq(L.orgId, actor.orgId), eq(L.number, number)));
    return done({ feature: null, moved: false });
  }
  const progress = await getProgress(org);
  if (!progress.data) throw new ApiError(502, 'github', progress.message ?? 'GitHub isn’t connected yet.');
  const pull = [...progress.data.open, ...progress.data.merged].find((p) => p.number === number);
  if (!pull) throw notFound('That pull request');
  let feature: Feature;
  if (target === 'new') {
    if (pull.featureId) return { feature: await getFeature(actor.orgId, pull.featureId), moved: false };
    feature = await createFeature(actor, {
      title: pull.title.slice(0, 160),
      details: '',
      kind: /^(fix|bug)/i.test(pull.title) ? 'bug' : 'feature',
      stage: pull.state === 'merged' ? 'testing' : 'building',
      priority: 'medium',
    });
  } else feature = await getFeature(actor.orgId, target);
  await db.insert(L).values({ orgId: actor.orgId, number, featureId: feature.id, createdBy: actor.userId }).onConflictDoUpdate({ target: [L.orgId, L.number], set: { featureId: feature.id, createdBy: actor.userId } });
  const moved = target !== 'new' && pull.state !== 'merged' && (feature.stage === 'idea' || feature.stage === 'planned');
  if (moved) feature = await updateFeature(actor, feature.id, feature.version, { stage: 'building' });
  return done({ feature, moved });
}
