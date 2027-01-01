// Pull requests, Mergify merge queue batches and `ci.yml` runs for the repository.
// Pure: built from raw GitHub REST API JSON; synced to `server/core/` and `shared/`.
import { z } from "zod";
import { sameSession } from "./trailer.ts";
import type { SessionRef } from "./types.ts";

export const CI_WORKFLOW = "ci";
export const MERGIFY_BRANCH_PREFIX = "mergify/merge-queue/";

export const PrCiStateSchema = z.enum(["queued", "running", "success", "failure", "cancelled", "none"]);
export type PrCiState = z.infer<typeof PrCiStateSchema>;

export const QueueStageSchema = z.enum(["checking", "queued", "waiting", "dequeued", "open"]);
export type QueueStage = z.infer<typeof QueueStageSchema>;

export const CiJobStateSchema = z.enum(["queued", "running", "success", "failure", "cancelled", "skipped"]);
export type CiJobState = z.infer<typeof CiJobStateSchema>;

export const CiJobSchema = z.object({
  name: z.string(),
  state: CiJobStateSchema,
  url: z.string().nullable(),
  createdAt: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
});
export type CiJob = z.infer<typeof CiJobSchema>;

export const DequeueCheckSchema = z.object({
  name: z.string(),
  url: z.string().nullable(),
});
export type DequeueCheck = z.infer<typeof DequeueCheckSchema>;

export const DequeueInfoSchema = z.object({
  reasonCode: z.string().nullable(),
  reasonLabel: z.string().nullable(),
  reasonMessage: z.string().nullable(),
  leftAt: z.string().nullable(),
  draftPrNumber: z.number().nullable(),
  draftPrUrl: z.string().nullable(),
  runUrl: z.string().nullable(),
  failedChecks: z.array(DequeueCheckSchema),
});
export type DequeueInfo = z.infer<typeof DequeueInfoSchema>;

export const QueueBatchSchema = z.object({
  prNumber: z.number(),
  title: z.string(),
  branch: z.string(),
  headSha: z.string(),
  url: z.string(),
  prNumbers: z.array(z.number()),
  batchName: z.string().nullable(),
  ciState: PrCiStateSchema,
  runUrl: z.string().nullable(),
  runStartedAt: z.string().nullable().optional(),
  runCompletedAt: z.string().nullable().optional(),
  done: z.number(),
  total: z.number(),
  runningJobs: z.array(z.string()),
  failedJob: z.string().nullable(),
  jobs: z.array(CiJobSchema),
});
export type QueueBatch = z.infer<typeof QueueBatchSchema>;

export const PrSessionSchema = z.object({
  harness: z.enum(["paseo", "opencode", "claude"]),
  host: z.string(),
  id: z.string(),
});
export type PrSession = z.infer<typeof PrSessionSchema>;

export const PullRequestStatusSchema = z.object({
  number: z.number(),
  title: z.string(),
  branch: z.string(),
  headSha: z.string(),
  url: z.string(),
  draft: z.boolean(),
  labels: z.array(z.string()),
  stage: QueueStageSchema,
  position: z.number().nullable(),
  batchPrNumber: z.number().nullable(),
  ciState: PrCiStateSchema,
  runUrl: z.string().nullable(),
  runStartedAt: z.string().nullable().optional(),
  runCompletedAt: z.string().nullable().optional(),
  done: z.number(),
  total: z.number(),
  runningJobs: z.array(z.string()),
  failedJob: z.string().nullable(),
  jobs: z.array(CiJobSchema),
  /** Attempt of the `ci` run: a rerun that fails again is another failure. */
  runAttempt: z.number().optional(),
  /** A PR waiting for the queue that conflicts with its base: Mergify skips it without a word. */
  conflict: z.boolean().optional(),
  /** Reason and failing checks from Mergify's latest dequeue comment when `stage === "dequeued"`. */
  dequeue: DequeueInfoSchema.nullable().optional(),
  /** `Agent-Session` trailer(s) on the PR's head commit, so agents match even off-branch. */
  sessions: z.array(PrSessionSchema).optional(),
  updatedAt: z.string(),
});
export type PullRequestStatus = z.infer<typeof PullRequestStatusSchema>;

export const MergeQueueSnapshotSchema = z.object({
  batches: z.array(QueueBatchSchema),
  prs: z.array(PullRequestStatusSchema),
});
export type MergeQueueSnapshot = z.infer<typeof MergeQueueSnapshotSchema>;

export const EMPTY_MERGE_QUEUE: MergeQueueSnapshot = { batches: [], prs: [] };

// ── Raw GitHub shapes ────────────────────────────────────────────────────────────────────────

export interface GitHubPullRequest {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly draft?: boolean;
  readonly created_at: string;
  readonly updated_at: string;
  readonly body?: string | null;
  readonly head: { readonly ref: string; readonly sha: string };
  readonly base?: { readonly ref?: string };
  readonly labels?: readonly { readonly name?: string }[];
}

export interface GitHubCiRun {
  readonly id: number;
  readonly run_attempt?: number;
  readonly head_branch: string | null;
  readonly head_sha: string;
  readonly status: string | null;
  readonly conclusion: string | null;
  readonly html_url: string;
  readonly created_at: string;
  readonly run_started_at?: string | null;
  readonly updated_at?: string | null;
}

export interface GitHubCiJob {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly html_url?: string | null;
  readonly created_at?: string | null;
  readonly started_at?: string | null;
  readonly completed_at?: string | null;
}

export interface GitHubIssueComment {
  readonly id?: number;
  readonly body?: string | null;
  readonly created_at?: string | null;
  readonly user?: { readonly login?: string | null } | null;
}

// ── Parsing & building ───────────────────────────────────────────────────────────────────────

export function isMergifyBatchBranch(branch: string): boolean {
  return branch.startsWith(MERGIFY_BRANCH_PREFIX);
}

/** Extracts `#228`, `#226` from a Mergify batch PR title (or body fallback), preserving order. */
export function parseBatchPrNumbers(title: string, body?: string | null): number[] {
  const numbers: number[] = [];
  const add = (text: string) => {
    for (const match of text.matchAll(/#(\d+)/g)) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > 0 && !numbers.includes(value)) numbers.push(value);
    }
  };
  add(title);
  if (numbers.length === 0 && body) {
    // Only scan the opening note paragraph so unrelated PR links in commit bodies are ignored.
    const head = body.split("\n\n")[0] ?? body;
    add(head);
  }
  return numbers;
}

/** Extracts `red-brie-kmu38t` from `for batch **red-brie-kmu38t**`. */
export function parseBatchName(body?: string | null): string | null {
  if (!body) return null;
  return /for batch \*\*([^*]+)\*\*/i.exec(body)?.[1]?.trim() ?? null;
}

const MERGIFY_PAYLOAD_RE = /-\*-\s*Mergify Payload\s*-\*-\s*([\s\S]*?)\s*-\*-\s*Mergify Payload End\s*-\*-/;
const MERGIFY_BOT_RE = /^mergify(?:\[bot\])?$/i;
const MERGIFY_REPORT_RE = /<!-- mergify:report (\{.*\}) -->/;
const MERGIFY_DRAFT_PR_RE = /draft\s+\[#(\d+)\]\(([^)\s]+)\)/i;
const GITHUB_RUN_URL_RE = /^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+)/;

interface RawMergifyPayload {
  readonly state?: unknown;
  readonly left_at?: unknown;
  readonly dequeue_reason?: {
    readonly code?: unknown;
    readonly label?: unknown;
    readonly message?: unknown;
    readonly checks?: unknown;
  } | null;
}

interface ReportedCheck {
  readonly name: string;
  readonly result?: string;
  readonly url?: string;
}

/** The checks in the comment's `mergify:report`, or none when it is missing or unreadable. */
function reportedChecks(body: string): ReportedCheck[] {
  try {
    const report = JSON.parse(MERGIFY_REPORT_RE.exec(body)?.[1] ?? "{}") as { failing_checks?: unknown };
    const checks = Array.isArray(report.failing_checks) ? (report.failing_checks as Partial<ReportedCheck>[]) : [];
    return checks.filter((check): check is ReportedCheck => typeof check?.name === "string" && check.name.trim() !== "");
  } catch {
    return [];
  }
}

/** Parses one Mergify status comment; returns details only when its payload has `state: "dequeued"`. */
export function parseMergifyDequeueComment(body: string | null | undefined, githubOrigin = "https://github.com"): DequeueInfo | null {
  if (!body) return null;
  const payloadMatch = MERGIFY_PAYLOAD_RE.exec(body);
  if (!payloadMatch?.[1]) return null;
  let payload: RawMergifyPayload;
  try {
    payload = JSON.parse(payloadMatch[1]) as RawMergifyPayload;
  } catch {
    return null;
  }
  if (payload.state !== "dequeued") return null;

  const reason = payload.dequeue_reason && typeof payload.dequeue_reason === "object" ? payload.dequeue_reason : null;
  const reasonCode = typeof reason?.code === "string" && reason.code.trim() ? reason.code.trim() : null;
  const reasonLabel = typeof reason?.label === "string" && reason.label.trim() ? reason.label.trim() : null;
  const reasonMessage = typeof reason?.message === "string" && reason.message.trim() ? reason.message.trim() : null;
  const leftAt = typeof payload.left_at === "string" ? validTimestamp(payload.left_at) : null;

  const reported = reportedChecks(body);
  const urlByName = new Map(reported.flatMap(({ name, url }) => (url ? [[name, url] as const] : [])));
  // One red job cancels its siblings, and Mergify lists them all: only the failures matter.
  const cancelled = new Set(reported.filter(({ result }) => result?.startsWith("cancelled")).map(({ name }) => name));

  const orderedNames: string[] = [];
  const addName = (name: string) => {
    const trimmed = name.trim();
    if (trimmed && !cancelled.has(trimmed) && !orderedNames.includes(trimmed)) orderedNames.push(trimmed);
  };
  if (Array.isArray(reason?.checks)) {
    for (const entry of reason.checks) {
      if (typeof entry === "string") addName(entry);
    }
  }
  for (const { name } of reported) addName(name);

  // Surface specific failing jobs ahead of the aggregate `ci-queue` gate.
  orderedNames.sort((a, b) => Number(a === "ci-queue") - Number(b === "ci-queue"));
  const failedChecks: DequeueCheck[] = orderedNames.map((name) => ({
    name,
    url: urlByName.get(name) ?? null,
  }));

  const draftMatch = MERGIFY_DRAFT_PR_RE.exec(body);
  const draftPrNumber = draftMatch?.[1] ? Number(draftMatch[1]) : null;
  const rawDraftUrl = draftMatch?.[2]?.trim() ?? null;
  const draftPrUrl =
    rawDraftUrl && draftPrNumber
      ? rawDraftUrl.startsWith("http://") || rawDraftUrl.startsWith("https://")
        ? rawDraftUrl
        : `${githubOrigin.replace(/\/$/, "")}${rawDraftUrl.startsWith("/") ? "" : "/"}${rawDraftUrl}`
      : null;

  let runUrl: string | null = null;
  for (const check of failedChecks) {
    if (!check.url) continue;
    const runMatch = GITHUB_RUN_URL_RE.exec(check.url);
    if (runMatch?.[1]) {
      runUrl = runMatch[1];
      break;
    }
  }

  return {
    reasonCode,
    reasonLabel,
    reasonMessage,
    leftAt,
    draftPrNumber: draftPrNumber && Number.isInteger(draftPrNumber) ? draftPrNumber : null,
    draftPrUrl,
    runUrl,
    failedChecks,
  };
}

/** Finds the latest Mergify dequeue comment in a PR's comments list (ordered oldest-first by GitHub). */
export function parseMergifyDequeue(comments: readonly GitHubIssueComment[], githubOrigin = "https://github.com"): DequeueInfo | null {
  for (let index = comments.length - 1; index >= 0; index--) {
    const comment = comments[index]!;
    const login = comment.user?.login;
    if (login && !MERGIFY_BOT_RE.test(login)) continue;
    const parsed = parseMergifyDequeueComment(comment.body, githubOrigin);
    if (parsed) return parsed;
  }
  return null;
}

/** Most specific failing check from a Mergify dequeue payload (avoids the aggregate `ci-queue` when possible). */
export function primaryDequeueCheck(dequeue: DequeueInfo | null | undefined): DequeueCheck | null {
  if (!dequeue?.failedChecks.length) return null;
  return dequeue.failedChecks.find((check) => check.name !== "ci-queue") ?? dequeue.failedChecks[0] ?? null;
}

/** Concise pt-BR summary of why Mergify ejected a PR from the merge queue. */
export function dequeueReasonSummary(dequeue: DequeueInfo | null | undefined): string {
  if (!dequeue) return "Removido da fila pelo Mergify; corrija o CI ou conflitos e recoloque o label queue.";
  const batchSuffix = dequeue.draftPrNumber ? ` (batch #${dequeue.draftPrNumber})` : "";
  switch (dequeue.reasonCode) {
    case "CHECKS_FAILED":
      return `Falhou no ci-queue${batchSuffix}`;
    case "CONFLICTS":
    case "PULL_REQUEST_UNMERGEABLE":
    case "UNMERGEABLE":
      return `Conflito com a main${batchSuffix}`;
    case "QUEUE_CONDITIONS_NO_LONGER_MATCH":
      return "Condições da fila deixaram de ser atendidas";
    case "MANUAL":
      return "Removido manualmente da fila";
    default:
      return dequeue.reasonMessage ?? dequeue.reasonLabel ?? "Removido da fila pelo Mergify.";
  }
}

export function ciRunState(run: Pick<GitHubCiRun, "status" | "conclusion"> | null | undefined): PrCiState {
  if (!run) return "none";
  if (run.status === "in_progress") return "running";
  if (run.status !== "completed") return "queued";
  if (run.conclusion === "success" || run.conclusion === "neutral" || run.conclusion === "skipped") return "success";
  if (run.conclusion === "cancelled") return "cancelled";
  return "failure";
}

function toCiJobState(job: Pick<GitHubCiJob, "status" | "conclusion">): CiJobState {
  if (job.status === "in_progress") return "running";
  if (job.status !== "completed") return "queued";
  if (job.conclusion === "success" || job.conclusion === "neutral") return "success";
  if (job.conclusion === "skipped") return "skipped";
  if (job.conclusion === "cancelled") return "cancelled";
  return "failure";
}

const MIN_VALID_EPOCH_MS = Date.UTC(2000, 0, 1);

function validTimestamp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) || parsed < MIN_VALID_EPOCH_MS ? null : raw;
}

function summarizeJobs(rawJobs: readonly GitHubCiJob[] | undefined): {
  done: number;
  total: number;
  runningJobs: string[];
  failedJob: string | null;
  jobs: CiJob[];
} {
  if (!rawJobs?.length) return { done: 0, total: 0, runningJobs: [], failedJob: null, jobs: [] };
  const jobs: CiJob[] = [];
  for (const job of rawJobs) {
    const state = toCiJobState(job);
    if (state === "skipped") continue;
    jobs.push({
      name: job.name,
      state,
      url: job.html_url ?? null,
      createdAt: validTimestamp(job.created_at),
      startedAt: validTimestamp(job.started_at),
      completedAt: validTimestamp(job.completed_at),
    });
  }
  const done = jobs.filter((job) => job.state === "success").length;
  const runningJobs = jobs.filter((job) => job.state === "running").map((job) => job.name);
  const failedJob = jobs.find((job) => job.state === "failure")?.name ?? null;
  return { done, total: jobs.length, runningJobs, failedJob, jobs };
}

function runTimestamps(run: GitHubCiRun | null): { runStartedAt: string | null; runCompletedAt: string | null } {
  if (!run) return { runStartedAt: null, runCompletedAt: null };
  return {
    runStartedAt: validTimestamp(run.run_started_at) ?? validTimestamp(run.created_at),
    runCompletedAt: run.status === "completed" ? validTimestamp(run.updated_at) : null,
  };
}

/** Finds the newest `ci.yml` run matching `branch` + `headSha` (or `branch` fallback for Mergify). */
export function matchCiRun(runs: readonly GitHubCiRun[], branch: string, headSha: string, allowBranchFallback = false): GitHubCiRun | null {
  const exact = runs.find((run) => run.head_branch === branch && run.head_sha === headSha);
  if (exact) return exact;
  return allowBranchFallback ? (runs.find((run) => run.head_branch === branch) ?? null) : null;
}

export interface BuildMergeQueueInput {
  readonly pulls: readonly GitHubPullRequest[];
  readonly ciRuns: readonly GitHubCiRun[];
  readonly jobsByRunId?: ReadonlyMap<number, readonly GitHubCiJob[]>;
  /** `Agent-Session` refs parsed from each PR's head commit, keyed by `head.sha`. */
  readonly sessionsBySha?: ReadonlyMap<string, readonly SessionRef[]>;
  /** Mergify dequeue reason and failing queue checks keyed by PR number (only for `dequeued` PRs). */
  readonly dequeueByPr?: ReadonlyMap<number, DequeueInfo | null>;
  /** PRs GitHub reports as conflicting with their base. */
  readonly conflicts?: ReadonlySet<number>;
}

export function buildMergeQueue(input: BuildMergeQueueInput): MergeQueueSnapshot {
  const runs = [...input.ciRuns].sort((a, b) => b.id - a.id);
  const jobsByRunId = input.jobsByRunId ?? new Map<number, readonly GitHubCiJob[]>();
  const sessionsBySha = input.sessionsBySha ?? new Map<string, readonly SessionRef[]>();
  const dequeueByPr = input.dequeueByPr ?? new Map<number, DequeueInfo | null>();
  const sessionsOf = (sha: string): PrSession[] | undefined => {
    const found = sessionsBySha.get(sha);
    if (!found?.length) return undefined;
    return found.map((ref) => ({ harness: ref.harness, host: ref.host, id: ref.id }));
  };
  const rawBatches: GitHubPullRequest[] = [];
  const rawPrs: GitHubPullRequest[] = [];
  for (const pr of input.pulls) {
    if (isMergifyBatchBranch(pr.head.ref)) rawBatches.push(pr);
    else rawPrs.push(pr);
  }
  rawBatches.sort((a, b) => a.number - b.number);
  const batches: QueueBatch[] = rawBatches.map((pr) => {
    const run = matchCiRun(runs, pr.head.ref, pr.head.sha, true);
    const summary = summarizeJobs(run ? jobsByRunId.get(run.id) : undefined);
    return {
      prNumber: pr.number,
      title: pr.title,
      branch: pr.head.ref,
      headSha: pr.head.sha,
      url: pr.html_url,
      prNumbers: parseBatchPrNumbers(pr.title, pr.body),
      batchName: parseBatchName(pr.body),
      ciState: ciRunState(run),
      runUrl: run?.html_url ?? null,
      ...runTimestamps(run),
      ...summary,
    };
  });

  const batchByPr = new Map<number, QueueBatch>();
  for (const batch of batches) {
    for (const num of batch.prNumbers) {
      if (!batchByPr.has(num)) batchByPr.set(num, batch);
    }
  }

  // Assign queue positions: active batch PRs take the front, then `queued` PRs oldest-updated first.
  const queuedOrder = rawPrs
    .filter((pr) => !batchByPr.has(pr.number) && (pr.labels ?? []).some((label) => label.name === "queued"))
    .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.number - b.number);
  const queuedPositions = new Map<number, number>();
  const offset = batches.length > 0 ? batches.length : 0;
  queuedOrder.forEach((pr, index) => queuedPositions.set(pr.number, offset + index + 1));

  const prs: PullRequestStatus[] = rawPrs.map((pr) => {
    const labels = (pr.labels ?? []).map((label) => label.name ?? "").filter(Boolean);
    const batch = batchByPr.get(pr.number) ?? null;
    const sessions = sessionsOf(pr.head.sha);
    if (batch) {
      return {
        number: pr.number,
        title: pr.title,
        branch: pr.head.ref,
        headSha: pr.head.sha,
        url: pr.html_url,
        draft: pr.draft === true,
        labels,
        stage: "checking",
        position: 1,
        batchPrNumber: batch.prNumber,
        ciState: batch.ciState,
        runUrl: batch.runUrl,
        runStartedAt: batch.runStartedAt ?? null,
        runCompletedAt: batch.runCompletedAt ?? null,
        done: batch.done,
        total: batch.total,
        runningJobs: batch.runningJobs,
        failedJob: batch.failedJob,
        jobs: batch.jobs,
        ...(sessions ? { sessions } : {}),
        updatedAt: pr.updated_at,
      };
    }
    const run = matchCiRun(runs, pr.head.ref, pr.head.sha);
    const summary = summarizeJobs(run ? jobsByRunId.get(run.id) : undefined);
    const hasQueue = labels.includes("queue");
    const hasQueued = labels.includes("queued");
    const hasDequeued = labels.includes("dequeued");
    const stage: QueueStage = hasDequeued ? "dequeued" : hasQueued ? "queued" : hasQueue ? "waiting" : "open";
    const dequeue = stage === "dequeued" ? (dequeueByPr.get(pr.number) ?? null) : null;
    const failedJob = summary.failedJob ?? primaryDequeueCheck(dequeue)?.name ?? null;
    return {
      number: pr.number,
      title: pr.title,
      branch: pr.head.ref,
      headSha: pr.head.sha,
      url: pr.html_url,
      draft: pr.draft === true,
      labels,
      stage,
      position: queuedPositions.get(pr.number) ?? null,
      batchPrNumber: null,
      ciState: ciRunState(run),
      runUrl: run?.html_url ?? null,
      ...runTimestamps(run),
      ...summary,
      failedJob,
      ...(run?.run_attempt ? { runAttempt: run.run_attempt } : {}),
      ...(input.conflicts?.has(pr.number) ? { conflict: true } : {}),
      ...(dequeue ? { dequeue } : {}),
      ...(sessions ? { sessions } : {}),
      updatedAt: pr.updated_at,
    };
  });

  return { batches, prs };
}

// ── Selectors & pt-BR copy ───────────────────────────────────────────────────────────────────

export function prForBranch(queue: MergeQueueSnapshot | null | undefined, branch: string | null | undefined): PullRequestStatus | null {
  if (!queue || !branch) return null;
  return queue.prs.find((pr) => pr.branch === branch) ?? null;
}

const STAGE_PRIORITY: Record<QueueStage, number> = { checking: 0, queued: 1, waiting: 2, dequeued: 3, open: 4 };

/** Best open PR authored by `session` (`Agent-Session` on head commit): active queue stage first, else newest PR. */
export function prForSession(queue: MergeQueueSnapshot | null | undefined, session: SessionRef): PullRequestStatus | null {
  if (!queue) return null;
  const matched = queue.prs.filter((pr) => pr.sessions?.some((known) => sameSession(known, session)));
  if (!matched.length) return null;
  return matched.sort((a, b) => STAGE_PRIORITY[a.stage] - STAGE_PRIORITY[b.stage] || b.number - a.number)[0] ?? null;
}

/** PRs currently in or waiting for the merge queue (checking, queued, waiting, dequeued). */
export function queuedPrs(queue: MergeQueueSnapshot | null | undefined): PullRequestStatus[] {
  if (!queue) return [];
  const rank: Record<QueueStage, number> = { checking: 0, queued: 1, waiting: 2, dequeued: 3, open: 4 };
  return queue.prs
    .filter((pr) => pr.stage !== "open")
    .sort((a, b) => rank[a.stage] - rank[b.stage] || (a.position ?? 999) - (b.position ?? 999) || a.number - b.number);
}

/** True when a PR's CI workflow is currently executing or waiting for a runner. */
export function isPrCiActive(pr: Pick<PullRequestStatus, "ciState">): boolean {
  return pr.ciState === "running" || pr.ciState === "queued";
}

function pipelineRank(pr: Pick<PullRequestStatus, "stage" | "ciState">): number {
  if (pr.stage === "checking") return 0;
  if (pr.stage === "queued") return 1;
  if (pr.stage === "waiting" && isPrCiActive(pr)) return 2;
  if (pr.stage === "open" && isPrCiActive(pr)) return 3;
  if (pr.stage === "waiting") return 4;
  return 5;
}

/** PRs in the merge queue or actively running CI, ordered from closest-to-main to furthest. */
export function pipelinePrs(queue: MergeQueueSnapshot | null | undefined): PullRequestStatus[] {
  if (!queue) return [];
  return queue.prs
    .filter((pr) => pr.stage !== "open" || isPrCiActive(pr))
    .sort(
      (a, b) =>
        pipelineRank(a) - pipelineRank(b) ||
        (a.position ?? 999) - (b.position ?? 999) ||
        a.number - b.number,
    );
}

/** True while any merge queue batch is checking, any PR is queued, or any PR CI run is active. */
export function hasActiveQueueWork(queue: MergeQueueSnapshot | null | undefined): boolean {
  if (!queue) return false;
  if (queue.batches.length > 0) return true;
  return queue.prs.some(
    (pr) => pr.stage === "checking" || pr.stage === "queued" || pr.ciState === "running" || pr.ciState === "queued",
  );
}

export type BadgeTone = "muted" | "success" | "warning" | "danger" | "info";

export interface RowBadgeDescriptor {
  readonly icon: string;
  readonly label: string;
  readonly tone: BadgeTone;
  /** What the icon stands for, read aloud: `#901 door-form-drawer · verde`. */
  readonly accessibilityLabel?: string;
}

/** Compact badge for Paseo's sidebar workspace meta row (`WorkspaceRowBadge`). Only merge-queue states. */
export function prRowBadge(pr: PullRequestStatus): RowBadgeDescriptor | null {
  switch (pr.stage) {
    case "checking":
      if (pr.ciState === "failure") return { icon: "CircleX", label: "queue falhou", tone: "danger" };
      if (pr.ciState === "success") return { icon: "GitMerge", label: "queue ok", tone: "success" };
      if (pr.total > 0) return { icon: "GitMerge", label: `queue ${pr.done}/${pr.total}`, tone: "info" };
      return { icon: "GitMerge", label: "ci-queue", tone: "info" };
    case "queued":
      return { icon: "Clock", label: pr.position ? `fila #${pr.position}` : "na fila", tone: "info" };
    case "dequeued":
      return { icon: "CircleAlert", label: "ejetado", tone: "danger" };
    case "waiting":
      if (pr.ciState === "failure") return { icon: "CircleX", label: "fila · ci falhou", tone: "danger" };
      if (pr.ciState === "running") return { icon: "Clock", label: "fila · ci-pr", tone: "warning" };
      return { icon: "Clock", label: "aguardando fila", tone: "warning" };
    case "open":
      return null;
  }
}

const PR_SLUG_MAX = 24;
const CONVENTIONAL_PREFIX = /^[a-z]+(?:\([^)]*\))?!?:\s*/i;

/**
 * Human name of a PR: `#901 door-form-drawer` — the branch without its `feat/`, `lane-b/`, …
 * prefix (the title, minus `feat(web):`, when the branch is empty), cut at 24 characters. A
 * Mergify batch branch is a hash, not a name: just `#240`.
 */
export function prName(pr: { readonly number: number; readonly branch?: string; readonly title?: string }): string {
  if (pr.branch && isMergifyBatchBranch(pr.branch)) return `#${pr.number}`;
  const branch = pr.branch?.split("/").filter(Boolean).at(-1) ?? "";
  const slug = (branch || (pr.title ?? "").replace(CONVENTIONAL_PREFIX, "")).trim();
  if (!slug) return `#${pr.number}`;
  return `#${pr.number} ${slug.length > PR_SLUG_MAX ? `${slug.slice(0, PR_SLUG_MAX - 1).trimEnd()}…` : slug}`;
}

/** Composer pill / header button label for a PR: `#228 door-form-drawer · queue 2/3`. */
export function prPillLabel(pr: PullRequestStatus): string {
  const id = prName(pr);
  switch (pr.stage) {
    case "checking":
      if (pr.ciState === "failure") return `${id} · queue falhou`;
      if (pr.ciState === "success") return `${id} · queue ok`;
      if (pr.total > 0) return `${id} · queue ${pr.done}/${pr.total}`;
      return `${id} · ci-queue`;
    case "queued":
      return pr.position ? `${id} · fila #${pr.position}` : `${id} · na fila`;
    case "dequeued":
      return `${id} · ejetado`;
    case "waiting":
      if (pr.ciState === "failure") return `${id} · ci-pr falhou`;
      if (pr.ciState === "running") return `${id} · ci-pr`;
      return `${id} · aguardando fila`;
    case "open":
      if (pr.ciState === "failure") return `${id} · ci falhou`;
      if (pr.ciState === "running") return `${id} · ci rodando`;
      if (pr.ciState === "queued") return `${id} · ci na fila`;
      if (pr.ciState === "success") return `${id} · ci ok`;
      return id;
  }
}

export function prStageBadge(pr: PullRequestStatus): { label: string; tone: "ok" | "bad" | "warn" | "run" | "muted" } {
  switch (pr.stage) {
    case "checking":
      if (pr.ciState === "failure") return { label: "queue falhou", tone: "bad" };
      if (pr.ciState === "success") return { label: "queue verde", tone: "ok" };
      return { label: "verificando na fila", tone: "run" };
    case "queued":
      return { label: pr.position ? `fila #${pr.position}` : "na fila", tone: "run" };
    case "dequeued":
      return { label: "ejetado da fila", tone: "bad" };
    case "waiting":
      if (pr.ciState === "failure") return { label: "ci-pr falhou", tone: "bad" };
      return { label: "aguardando fila", tone: "warn" };
    case "open":
      if (pr.ciState === "failure") return { label: "ci falhou", tone: "bad" };
      if (pr.ciState === "running" || pr.ciState === "queued") return { label: "ci em andamento", tone: "run" };
      if (pr.ciState === "success") return { label: "ci verde", tone: "ok" };
      return { label: pr.draft ? "rascunho" : "aberto", tone: "muted" };
  }
}

/** Short footer label for one PR in the merge queue or running CI, e.g. `Fila · #228 slug 2/5 +1`. */
export function prFooterLabel(pr: PullRequestStatus, extraCount = 0): string {
  const extra = extraCount > 0 ? ` +${extraCount}` : "";
  if (pr.stage === "open") {
    const prog = pr.total > 0 ? ` ${pr.done}/${pr.total}` : "";
    return `CI · ${prName(pr)}${prog}${extra}`;
  }
  if (pr.stage === "checking") {
    const prog = pr.total > 0 ? ` ${pr.done}/${pr.total}` : "";
    return `Fila · ${prName(pr)}${prog}${extra}`;
  }
  if (pr.stage === "dequeued") return `Fila · ${prName(pr)} ejetado${extra}`;
  if (pr.stage === "waiting" && isPrCiActive(pr) && pr.total > 0) {
    return `Fila · ${prName(pr)} ${pr.done}/${pr.total}${extra}`;
  }
  return `Fila · ${prName(pr)}${extra}`;
}

/** Short footer summary when there is no release in focus, e.g. `Fila · #228 verificando +1`. */
export function queueFooterLabel(queue: MergeQueueSnapshot | null | undefined): string | null {
  const active = queuedPrs(queue);
  if (!active.length) return null;
  return prFooterLabel(active[0]!, active.length - 1);
}

/** Elapsed time of a CI job: running ticks from `startedAt`, queued ticks wait from `createdAt`, finished is frozen. */
export function ciJobDurationMs(job: CiJob, now: Date): number | null {
  const startRaw = job.state === "queued" ? job.createdAt : job.startedAt;
  const start = startRaw ? Date.parse(startRaw) : Number.NaN;
  if (Number.isNaN(start) || start < MIN_VALID_EPOCH_MS) return null;
  if (job.state === "running" || job.state === "queued") {
    return Math.max(0, now.getTime() - start);
  }
  const end = job.completedAt ? Date.parse(job.completedAt) : Number.NaN;
  if (Number.isNaN(end) || end < MIN_VALID_EPOCH_MS) return null;
  return Math.max(0, end - start);
}

/** Total elapsed time of a PR / batch CI run: ticks while running/queued, frozen once completed. */
export function ciRunDurationMs(
  target: Pick<PullRequestStatus, "ciState" | "runStartedAt" | "runCompletedAt" | "jobs">,
  now: Date,
): number | null {
  const jobStarts = target.jobs
    .map((job) => (job.startedAt ? Date.parse(job.startedAt) : Number.NaN))
    .filter((ms) => !Number.isNaN(ms) && ms >= MIN_VALID_EPOCH_MS);
  const runStart = target.runStartedAt ? Date.parse(target.runStartedAt) : Number.NaN;
  const start = !Number.isNaN(runStart) && runStart >= MIN_VALID_EPOCH_MS ? runStart : jobStarts.length ? Math.min(...jobStarts) : Number.NaN;
  if (Number.isNaN(start)) return null;
  if (target.ciState === "running" || target.ciState === "queued") {
    return Math.max(0, now.getTime() - start);
  }
  const runEnd = target.runCompletedAt ? Date.parse(target.runCompletedAt) : Number.NaN;
  if (!Number.isNaN(runEnd) && runEnd >= MIN_VALID_EPOCH_MS) return Math.max(0, runEnd - start);
  const jobEnds = target.jobs
    .map((job) => (job.completedAt ? Date.parse(job.completedAt) : Number.NaN))
    .filter((ms) => !Number.isNaN(ms) && ms >= MIN_VALID_EPOCH_MS);
  return jobEnds.length ? Math.max(0, Math.max(...jobEnds) - start) : null;
}
