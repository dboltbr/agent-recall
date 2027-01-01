// Release status fetcher: workflow runs, jobs, self-hosted runners, release tags and the commit
// range of each run, from the GitHub REST API with ETag caching, folded into the pure model of
// `release-status.ts`. Runs daemon/service-side only; clients read the snapshot it builds.
import { releaseName } from "./notes.ts";
import { describe } from "./poll.ts";
import {
  buildMergeQueue,
  ciRunState,
  CI_WORKFLOW,
  hasActiveQueueWork,
  isMergifyBatchBranch,
  matchCiRun,
  parseBatchPrNumbers,
  parseMergifyDequeue,
  type DequeueInfo,
  type GitHubCiJob,
  type GitHubCiRun,
  type GitHubIssueComment,
  type GitHubPullRequest,
  type MergeQueueSnapshot,
} from "./queue-status.ts";
import {
  buildRelease,
  buildSnapshot,
  isActive,
  RELEASE_HISTORY,
  RELEASE_REPOSITORY,
  RELEASE_WORKFLOW,
  RUNNER_ORG,
  releaseNameOf,
  WATCH_WORKFLOW,
  parseWatchProgress,
  watchRunNumber,
  type GitHubCheckRun,
  type GitHubCommit,
  type GitHubJob,
  type GitHubRun,
  type GitHubRunner,
  type Handoff,
  type Release,
  type ReleasePr,
  type ReleaseSnapshot,
  type WatchProgress,
} from "./release-status.ts";
import { parseAgentSession } from "./trailer.ts";
import type { Clock, Fetch, Logger, Note, SessionRef } from "./types.ts";

export const GITHUB_TIMEOUT_MS = 25_000;
/**
 * Tracker cadence: a full load every watcher tick (30 s) while a run is active, every 10th tick
 * (5 min) when idle. Idle ticks in between still probe the runs list (a free 304) so a new push
 * shows up within one tick.
 */
export const IDLE_EVERY_TICKS = 10;
/** A forced refresh (the screen's "Atualizar") at most this often. */
export const FORCE_THROTTLE_MS = 10_000;
const PARALLEL = 4;
/** GitHub's default runner group: the org's self-hosted runners. */
const DEFAULT_RUNNER_GROUP = 1;
/** The check run the watch publishes its progress on, on the release commit (release_watch_check.py). */
export const WATCH_CHECK = "release-watch";

export class GitHubError extends Error {
  readonly status: number | null;
  constructor(status: number | null, message: string) {
    super(message);
    this.status = status;
  }
}

interface Cached {
  readonly etag: string | null;
  readonly body: unknown;
}

/** GET with `If-None-Match`; a 304 answers from the cache (and costs no rate limit). */
export function createGitHubClient(fetch: Fetch) {
  const cache = new Map<string, Cached>();
  return async function get<T>(path: string, token: string): Promise<T> {
    const url = path.startsWith("https://") ? path : `https://api.github.com/${path}`;
    const cached = cache.get(url);
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "agent-recall",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (cached?.etag) headers["If-None-Match"] = cached.etag;
    let response: Response;
    try {
      response = await fetch(url, { headers, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
    } catch (error) {
      throw new GitHubError(null, `GitHub ${path.split("?")[0]}: ${describe(error)}`);
    }
    if (response.status === 304 && cached) return cached.body as T;
    if (response.status !== 200) throw new GitHubError(response.status, `GitHub respondeu ${response.status} em ${path.split("?")[0]}`);
    const body = (await response.json()) as unknown;
    cache.set(url, { etag: response.headers.get("etag"), body });
    return body as T;
  };
}

async function pool<T, R>(items: readonly T[], worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(lanes);
  return results;
}

/** Release numbers that have a tag, ascending. */
export function tagNumbers(refs: readonly { ref?: string }[]): number[] {
  return refs
    .map((entry) => /^refs\/tags\/release-(\d+)$/.exec(entry.ref ?? "")?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

/** Highest tagged release below `number`. */
export function previousTag(tags: readonly number[], number: number): string | null {
  let found: number | null = null;
  for (const tag of tags) if (tag < number) found = tag;
  return found === null ? null : releaseNameOf(found);
}

/** Notes by release name (`release-90`). */
export function notesByRelease(notes: ReadonlyMap<string, Note>): Map<string, Note> {
  const byName = new Map<string, Note>();
  for (const note of notes.values()) {
    if (!note.drill) byName.set(releaseName(note), note);
  }
  return byName;
}

export interface ReleaseSourceOptions {
  readonly fetch: Fetch;
  readonly clock: Clock;
  readonly log: Logger;
  readonly repository?: string;
  readonly workflow?: string;
  /** The workflow whose `watch release-<n>` runs judge each release (release-watch.yml). */
  readonly watchWorkflow?: string;
  readonly org?: string;
  /** Calls this host delivered for a release's incident (`readHandoffs` on the state dir). */
  readonly handoffs?: (release: string) => Promise<readonly Handoff[]>;
}

export interface ReleaseLoadInput {
  readonly token: string;
  /** release-watch notes keyed by the tag commit (the watcher's map, or `fetchNotes`). */
  readonly notes: ReadonlyMap<string, Note>;
}

export interface ReleaseSource {
  /** Fresh snapshot. Never rejects: a failure keeps the last good data with `error` set. */
  load(input: ReleaseLoadInput): Promise<ReleaseSnapshot>;
  /** One release by run number, from the snapshot or the run history. */
  lookup(input: ReleaseLoadInput & { readonly number: number }): Promise<Release | null>;
  /** One conditional GET of the runs list: true when it moved since the last load (304 = false). */
  probe(token: string): Promise<boolean>;
  current(): ReleaseSnapshot | null;
}

interface RunsPage {
  readonly total_count: number;
  readonly workflow_runs: readonly GitHubRun[];
}

interface JobsPage {
  readonly total_count: number;
  readonly jobs: readonly GitHubJob[];
}

interface CheckRunsPage {
  readonly check_runs: readonly GitHubCheckRun[];
}

/**
 * The watch attempt's check run: the newest of this release attempt (`external_id`
 * `<release run id>:<attempt>`, set by release_watch_check.py; GitHub rewrites an Actions check
 * run's `details_url`, so it says nothing) that started with this watch attempt (a rerun keeps the
 * run id and publishes a new one; until it does, the previous attempt's is not this attempt's
 * progress). Another release's check run never is.
 */
export function watchCheckRun(
  checkRuns: readonly GitHubCheckRun[],
  release: Pick<GitHubRun, "id" | "run_attempt">,
  watch: Pick<GitHubRun, "run_started_at">,
): GitHubCheckRun | null {
  const identity = `${release.id}:${release.run_attempt}`;
  const attemptStart = Date.parse(watch.run_started_at ?? "");
  // Without both times the attempt is unknown: nothing, rather than an older attempt's verdict.
  const ofAttempt = (check: GitHubCheckRun) => Date.parse(check.started_at ?? "") >= attemptStart;
  const own = checkRuns.filter((check) => check.external_id === identity && ofAttempt(check));
  return own.sort((a, b) => b.id - a.id)[0] ?? null;
}

/** A watch run attempt: a rerun reuses the run id. */
const attemptKey = (run: GitHubRun) => `${run.id}:${run.run_attempt}`;

export function createReleaseSource(options: ReleaseSourceOptions): ReleaseSource {
  const repository = options.repository ?? RELEASE_REPOSITORY;
  const workflow = options.workflow ?? RELEASE_WORKFLOW;
  const watchWorkflow = options.watchWorkflow ?? WATCH_WORKFLOW;
  const org = options.org ?? RUNNER_ORG;
  const get = createGitHubClient(options.fetch);
  /** Jobs of completed runs never change: keyed `<run id>:<attempt>`. */
  const finishedJobs = new Map<string, readonly GitHubJob[]>();
  /** Compare ranges are immutable: keyed `<base>...<head>`. */
  const ranges = new Map<string, readonly GitHubCommit[]>();
  /** PR head commit trailers are immutable: keyed by `head.sha`. */
  const headCommitSessions = new Map<string, readonly SessionRef[]>();
  /** Mergify dequeue comment parsed per PR number, invalidated whenever `pr.updated_at` moves. */
  const dequeueCache = new Map<number, { readonly updatedAt: string; readonly info: DequeueInfo | null }>();
  /** Merged pull requests per release commit SHA (immutable once merged). */
  const commitPulls = new Map<string, readonly ReleasePr[]>();
  let snapshot: ReleaseSnapshot | null = null;
  let runners: readonly GitHubRunner[] = [];
  let loadedRuns: unknown = null;
  let loadedPulls: unknown = null;
  let loadedCiRuns: unknown = null;
  let lastQueue: MergeQueueSnapshot | undefined;
  /** Watch runs of the last load by release number. */
  let watchRuns = new Map<number, GitHubRun>();
  /** Progress by watch run attempt (`attemptKey`), read while it is open; `settled` ones had their last read after it closed. */
  const progress = new Map<string, WatchProgress | null>();
  const settled = new Set<string>();

  const runsPath = (perPage: number, page = 1, name = workflow) =>
    `repos/${repository}/actions/workflows/${name}.yml/runs?per_page=${perPage}&page=${page}`;
  const pullsPath = () => `repos/${repository}/pulls?state=open&per_page=100`;
  const ciRunsPath = () => `repos/${repository}/actions/workflows/${CI_WORKFLOW}.yml/runs?per_page=30&page=1`;

  /** The newest `watch release-<n>` run of each release number on one page of the watch workflow. */
  async function watchPage(perPage: number, token: string): Promise<Map<number, GitHubRun>> {
    const body = await get<RunsPage>(runsPath(perPage, 1, watchWorkflow), token);
    const byNumber = new Map<number, GitHubRun>();
    for (const run of body.workflow_runs) {
      const number = watchRunNumber(run);
      const known = number === null ? undefined : byNumber.get(number);
      if (number !== null && (!known || run.id > known.id)) byNumber.set(number, run);
    }
    return byNumber;
  }

  async function jobsOf(run: GitHubRun, token: string): Promise<readonly GitHubJob[]> {
    const key = `${run.id}:${run.run_attempt ?? 1}`;
    const done = finishedJobs.get(key);
    if (done) return done;
    const jobs: GitHubJob[] = [];
    for (let page = 1; page <= 5; page++) {
      const body = await get<JobsPage>(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100&page=${page}`, token);
      jobs.push(...body.jobs);
      if (jobs.length >= body.total_count || body.jobs.length === 0) break;
    }
    if (run.status === "completed") finishedJobs.set(key, jobs);
    return jobs;
  }

  async function commitsOf(run: GitHubRun, tags: readonly number[], token: string): Promise<readonly GitHubCommit[] | null> {
    const base = previousTag(tags, run.run_number);
    if (!base) return null;
    const key = `${base}...${run.head_sha}`;
    const known = ranges.get(key);
    if (known) return known;
    const body = await get<{ commits?: readonly GitHubCommit[] }>(`repos/${repository}/compare/${key}?per_page=250`, token);
    const commits = body.commits ?? [];
    ranges.set(key, commits);
    return commits;
  }

  /**
   * The open watch's check run on the release commit, one conditional GET per load (304 while it
   * does not move). An attempt seen open gets one last read after it closes. A closed attempt never
   * seen open is read once when it did not pass: its snapshot says what an inconclusive verdict
   * lacked (no note is written for it); a passed one costs nothing.
   */
  async function progressOf(run: GitHubRun, release: GitHubRun, token: string): Promise<WatchProgress | null> {
    const key = attemptKey(run);
    const known = progress.get(key) ?? null;
    if (run.status === "completed" && (settled.has(key) || (!progress.has(key) && run.conclusion === "success"))) return known;
    try {
      const body = await get<CheckRunsPage>(`repos/${repository}/commits/${release.head_sha}/check-runs?check_name=${WATCH_CHECK}&filter=all&per_page=100`, token);
      const check = watchCheckRun(body.check_runs, release, run);
      const next = check ? parseWatchProgress(check) : null;
      progress.set(key, next);
      if (run.status === "completed") settled.add(key);
      return next;
    } catch (error) {
      options.log.warn(`progresso do vigia de ${releaseNameOf(watchRunNumber(run) ?? run.run_number)}: ${describe(error)}`);
      progress.set(key, known);
      return known;
    }
  }

  async function tagList(token: string): Promise<number[]> {
    return tagNumbers(await get<{ ref?: string }[]>(`repos/${repository}/git/matching-refs/tags/release-`, token));
  }

  async function pullsOfCommit(sha: string, token: string): Promise<readonly ReleasePr[]> {
    const cached = commitPulls.get(sha);
    if (cached !== undefined) return cached;
    try {
      const body = await get<readonly GitHubPullRequest[]>(`repos/${repository}/commits/${sha}/pulls?per_page=10`, token);
      const prs: ReleasePr[] = [];
      for (const pr of body) {
        const branch = pr.head?.ref ?? "";
        if (!branch || isMergifyBatchBranch(branch)) continue;
        if (prs.some((known) => known.number === pr.number)) continue;
        prs.push({ number: pr.number, branch, title: pr.title, url: pr.html_url });
      }
      commitPulls.set(sha, prs);
      return prs;
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) {
        commitPulls.set(sha, []);
      }
      return [];
    }
  }

  /** Pull requests behind this release: head commit first, then up to 4 range commits for batches. */
  async function pullsOfRelease(
    run: GitHubRun,
    commits: readonly GitHubCommit[] | null,
    token: string,
  ): Promise<ReleasePr[]> {
    const shas = [run.head_sha];
    if (commits) {
      for (const commit of [...commits].reverse()) {
        if (shas.length >= 5) break;
        if (commit.sha && !shas.includes(commit.sha)) shas.push(commit.sha);
      }
    }
    const groups = await Promise.all(shas.map((sha) => pullsOfCommit(sha, token)));
    const out: ReleasePr[] = [];
    for (const group of groups) {
      for (const pr of group) {
        if (!out.some((known) => known.number === pr.number)) out.push(pr);
      }
    }
    return out;
  }

  async function build(
    run: GitHubRun,
    tags: readonly number[],
    notes: Map<string, Note>,
    watches: ReadonlyMap<number, GitHubRun>,
    token: string,
  ): Promise<Release> {
    const watchRun = watches.get(run.run_number) ?? null;
    const [jobs, watchJobs, watchProgress, commits] = await Promise.all([
      jobsOf(run, token),
      watchRun ? jobsOf(watchRun, token) : Promise.resolve(null),
      watchRun ? progressOf(watchRun, run, token) : Promise.resolve(null),
      commitsOf(run, tags, token).catch((error) => {
        options.log.warn(`faixa de ${releaseNameOf(run.run_number)}: ${describe(error)}`);
        return null;
      }),
    ]);
    const prs = await pullsOfRelease(run, commits, token);
    const name = releaseNameOf(run.run_number);
    const note = notes.get(name) ?? null;
    const handoffs = note && options.handoffs ? await options.handoffs(name).catch(() => []) : [];
    return buildRelease({
      run,
      jobs,
      note,
      commits,
      prs,
      tagged: tags.includes(run.run_number),
      handoffs,
      watch: watchRun && watchJobs ? { run: watchRun, jobs: watchJobs } : null,
      progress: watchProgress,
      now: options.clock.now(),
    });
  }

  async function loadQueue(token: string): Promise<MergeQueueSnapshot | undefined> {
    try {
      const [pulls, ciPage] = await Promise.all([
        get<readonly GitHubPullRequest[]>(pullsPath(), token),
        get<{ workflow_runs: readonly GitHubCiRun[] }>(ciRunsPath(), token).catch(() => ({ workflow_runs: [] as GitHubCiRun[] })),
      ]);
      loadedPulls = pulls;
      loadedCiRuns = ciPage;
      const runs = [...ciPage.workflow_runs].sort((a, b) => b.id - a.id);
      // Fetch jobs for active Mergify batches and up to 3 active/failed queue-labelled PR runs.
      const toInspect = new Map<number, GitHubCiRun>();
      for (const pr of pulls) {
        if (isMergifyBatchBranch(pr.head.ref)) {
          const run = matchCiRun(runs, pr.head.ref, pr.head.sha, true);
          if (run) toInspect.set(run.id, run);
        }
      }
      let extra = 0;
      for (const pr of pulls) {
        if (isMergifyBatchBranch(pr.head.ref)) continue;
        const labels = (pr.labels ?? []).map((label) => label.name ?? "");
        const run = matchCiRun(runs, pr.head.ref, pr.head.sha);
        if (!run || toInspect.has(run.id)) continue;
        // The owner is called with the failing job, so these do not count against the limit.
        if (labels.includes("queue") && ciRunState(run) === "failure") {
          toInspect.set(run.id, run);
          continue;
        }
        if (extra >= 3) continue;
        if (labels.includes("queue") || run.status === "in_progress" || run.conclusion === "failure") {
          toInspect.set(run.id, run);
          extra++;
        }
      }
      const jobsByRunId = new Map<number, readonly GitHubCiJob[]>();
      if (toInspect.size > 0) {
        await pool([...toInspect.values()], async (run) => {
          const key = `ci:${run.id}:${run.run_attempt ?? 1}`;
          const done = finishedJobs.get(key);
          if (done) {
            jobsByRunId.set(run.id, done);
            return;
          }
          try {
            const body = await get<JobsPage>(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100&page=1`, token);
            if (run.status === "completed") finishedJobs.set(key, body.jobs);
            jobsByRunId.set(run.id, body.jobs);
          } catch (error) {
            options.log.warn(`jobs do CI ${run.id}: ${describe(error)}`);
          }
        });
      }
      const sessionsBySha = new Map<string, readonly SessionRef[]>();
      const uncachedPulls: GitHubPullRequest[] = [];
      for (const pr of pulls) {
        if (isMergifyBatchBranch(pr.head.ref)) continue;
        const cached = headCommitSessions.get(pr.head.sha);
        if (cached !== undefined) {
          if (cached.length) sessionsBySha.set(pr.head.sha, cached);
        } else {
          uncachedPulls.push(pr);
        }
      }
      if (uncachedPulls.length > 0) {
        await pool(uncachedPulls, async (pr) => {
          try {
            const commit = await get<GitHubCommit>(`repos/${repository}/commits/${pr.head.sha}`, token);
            const ref = parseAgentSession(commit.commit.message);
            const refs = ref ? [ref] : [];
            headCommitSessions.set(pr.head.sha, refs);
            if (refs.length) sessionsBySha.set(pr.head.sha, refs);
          } catch {
            // Transient failure or mock without commit route: leave uncached to retry later.
          }
        });
      }
      const batchPrNumbers = new Set<number>();
      for (const pr of pulls) {
        if (isMergifyBatchBranch(pr.head.ref)) {
          for (const num of parseBatchPrNumbers(pr.title, pr.body)) batchPrNumbers.add(num);
        }
      }
      const dequeuedPulls = pulls.filter(
        (pr) =>
          !isMergifyBatchBranch(pr.head.ref) &&
          !batchPrNumbers.has(pr.number) &&
          (pr.labels ?? []).some((label) => label.name === "dequeued"),
      );
      const dequeuedSet = new Set(dequeuedPulls.map((pr) => pr.number));
      for (const num of dequeueCache.keys()) {
        if (!dequeuedSet.has(num)) dequeueCache.delete(num);
      }
      const dequeueByPr = new Map<number, DequeueInfo | null>();
      const uncachedDequeued: GitHubPullRequest[] = [];
      for (const pr of dequeuedPulls) {
        const cached = dequeueCache.get(pr.number);
        if (cached && cached.updatedAt === pr.updated_at) {
          dequeueByPr.set(pr.number, cached.info);
        } else {
          uncachedDequeued.push(pr);
        }
      }
      if (uncachedDequeued.length > 0) {
        await pool(uncachedDequeued, async (pr) => {
          try {
            const comments: GitHubIssueComment[] = [];
            for (let page = 1; page <= 5; page++) {
              const body = await get<readonly GitHubIssueComment[]>(
                `repos/${repository}/issues/${pr.number}/comments?per_page=100&page=${page}`,
                token,
              );
              comments.push(...body);
              if (body.length < 100) break;
            }
            const info = parseMergifyDequeue(comments);
            dequeueCache.set(pr.number, { updatedAt: pr.updated_at, info });
            dequeueByPr.set(pr.number, info);
          } catch (error) {
            options.log.warn(`comentários de ejeção do PR #${pr.number}: ${describe(error)}`);
          }
        });
      }
      const conflicts = new Set<number>();
      const waiting = pulls.filter(
        (pr) =>
          !isMergifyBatchBranch(pr.head.ref) &&
          !batchPrNumbers.has(pr.number) &&
          !dequeuedSet.has(pr.number) &&
          (pr.labels ?? []).some((label) => label.name === "queue"),
      );
      // Only the single-PR route tells mergeability; it is null while GitHub computes it.
      await pool(waiting, async (pr) => {
        const detail = await get<{ mergeable?: boolean | null }>(`repos/${repository}/pulls/${pr.number}`, token).catch((error) => {
          options.log.warn(`conflito do PR #${pr.number}: ${describe(error)}`);
          return null;
        });
        if (detail?.mergeable === false) conflicts.add(pr.number);
      });
      lastQueue = buildMergeQueue({ pulls, ciRuns: runs, jobsByRunId, sessionsBySha, dequeueByPr, conflicts });
      return lastQueue;
    } catch {
      return lastQueue;
    }
  }

  async function load(input: ReleaseLoadInput): Promise<ReleaseSnapshot> {
    const now = options.clock.now();
    const notes = notesByRelease(input.notes);
    try {
      // Each watch run judges one release: a page as long as the history covers it.
      const [page, tags, watches, queue] = await Promise.all([
        get<RunsPage>(runsPath(RELEASE_HISTORY), input.token),
        tagList(input.token),
        // Room for re-dispatched watches; a failure keeps the last watch runs instead of the whole load.
        watchPage(RELEASE_HISTORY * 2, input.token).catch((error) => {
          options.log.warn(`runs do vigia: ${describe(error)}`);
          return watchRuns;
        }),
        loadQueue(input.token),
      ]);
      loadedRuns = page;
      watchRuns = watches;
      // Progress of watch runs that left the page is never drawn again.
      const listed = new Set([...watches.values()].map(attemptKey));
      for (const key of progress.keys()) {
        if (!listed.has(key)) {
          progress.delete(key);
          settled.delete(key);
        }
      }
      const previous = new Map((snapshot?.releases ?? []).map((release) => [release.runId, release]));
      const releases = await pool(page.workflow_runs, (run) =>
        build(run, tags, notes, watches, input.token).catch((error) => {
          const kept = previous.get(run.id);
          if (!kept) throw error;
          options.log.warn(`${releaseNameOf(run.run_number)}: ${describe(error)}`);
          return kept;
        }),
      );
      runners = await get<{ runners: readonly GitHubRunner[] }>(
        `orgs/${org}/actions/runner-groups/${DEFAULT_RUNNER_GROUP}/runners?per_page=100`,
        input.token,
      )
        .then((body) => body.runners)
        .catch((error) => {
          options.log.warn(`runners: ${describe(error)}`);
          return runners;
        });
      snapshot = buildSnapshot({ repository, workflow, releases, runners, ...(queue ? { queue } : {}), now });
    } catch (error) {
      const message = describe(error);
      snapshot = snapshot
        ? { ...snapshot, error: message }
        : buildSnapshot({ repository, workflow, releases: [], runners: [], now, error: message });
    }
    return snapshot;
  }

  async function lookup(input: ReleaseLoadInput & { readonly number: number }): Promise<Release | null> {
    const known = snapshot?.releases.find((release) => release.number === input.number);
    if (known) return known;
    const latest = snapshot?.releases[0]?.number ?? (await get<RunsPage>(runsPath(1), input.token)).workflow_runs[0]?.run_number;
    if (latest === undefined || input.number > latest || input.number < 1) return null;
    // Runs list newest first, one per number: the page is predictable, ±1 for gaps.
    const guess = Math.floor((latest - input.number) / 100) + 1;
    for (const page of [guess, guess + 1, guess - 1].filter((value) => value >= 1)) {
      const body = await get<RunsPage>(runsPath(100, page), input.token);
      const run = body.workflow_runs.find((candidate) => candidate.run_number === input.number);
      if (!run) continue;
      const watches = watchRuns.has(run.run_number)
        ? watchRuns
        : await watchPage(100, input.token).catch((error) => {
            options.log.warn(`runs do vigia: ${describe(error)}`);
            return new Map<number, GitHubRun>();
          });
      return build(run, await tagList(input.token), notesByRelease(input.notes), watches, input.token);
    }
    return null;
  }

  async function probe(token: string): Promise<boolean> {
    // A 304 hands back the cached body itself, so identity means "unchanged".
    const runsMoved = (await get<RunsPage>(runsPath(RELEASE_HISTORY), token)) !== loadedRuns;
    if (runsMoved) return true;
    if (loadedPulls !== null) {
      const pullsMoved = await get<readonly GitHubPullRequest[]>(pullsPath(), token)
        .then((body) => body !== loadedPulls)
        .catch(() => false);
      if (pullsMoved) return true;
    }
    if (loadedCiRuns !== null) {
      const ciMoved = await get<{ workflow_runs: readonly GitHubCiRun[] }>(ciRunsPath(), token)
        .then((body) => body !== loadedCiRuns)
        .catch(() => false);
      if (ciMoved) return true;
    }
    return false;
  }

  return { load, lookup, probe, current: () => snapshot };
}

export interface TrackerTickInput {
  readonly token: string;
  readonly notes: ReadonlyMap<string, Note>;
  /** The notes ref moved this tick: verdicts may have changed. */
  readonly notesChanged: boolean;
}

export interface ReleaseTracker {
  /** Called by the watcher every tick; refreshes on the release cadence. */
  tick(input: TrackerTickInput): Promise<void>;
  /** Forced refresh (throttled); false when throttled or no tick has run yet. */
  refresh(): Promise<boolean>;
  current(): ReleaseSnapshot | null;
}

export interface TrackerOptions {
  readonly source: ReleaseSource;
  readonly clock: Clock;
  readonly log: Logger;
  /** After every load: the new snapshot and the one before it. */
  readonly onSnapshot?: (next: ReleaseSnapshot, previous: ReleaseSnapshot | null) => void | Promise<void>;
}

export function createReleaseTracker(options: TrackerOptions): ReleaseTracker {
  let ticks = 0;
  let last: TrackerTickInput | null = null;
  let lastForced = -Infinity;
  let running: Promise<void> | null = null;
  /**
   * The idle probe of this tick failed: the snapshot was not refreshed and cannot be told current,
   * so `current()` carries the failure as `error` (as a failed load does) until the next load or
   * successful probe. A blocked call is never judged on such a snapshot.
   */
  let probeError: string | null = null;

  function run(input: TrackerTickInput): Promise<void> {
    if (running) return running;
    running = (async () => {
      const previous = options.source.current();
      const next = await options.source.load(input);
      probeError = null;
      try {
        await options.onSnapshot?.(next, previous);
      } catch (error) {
        options.log.warn(`release: ${describe(error)}`);
      }
    })().finally(() => (running = null));
    return running;
  }

  return {
    async tick(input) {
      last = input;
      const current = options.source.current();
      const scheduled =
        ticks++ % IDLE_EVERY_TICKS === 0 ||
        current === null ||
        current.releases.some(isActive) ||
        hasActiveQueueWork(current.queue) ||
        input.notesChanged;
      const due =
        scheduled ||
        (await options.source.probe(input.token).then(
          (moved) => {
            probeError = null;
            return moved;
          },
          (error) => {
            probeError = describe(error);
            options.log.warn(`release: ${probeError}`);
            return false;
          },
        ));
      if (due) await run(input);
    },
    async refresh() {
      const now = options.clock.now().getTime();
      if (!last || now - lastForced < FORCE_THROTTLE_MS) return false;
      lastForced = now;
      await run(last);
      return true;
    },
    current: () => {
      const snapshot = options.source.current();
      return snapshot && probeError && !snapshot.error ? { ...snapshot, error: probeError } : snapshot;
    },
  };
}
