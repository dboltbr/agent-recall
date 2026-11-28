// pt-BR copy and layout numbers of the release surfaces (popover, timeline card, Releases screen),
// derived from the snapshot. Pure and runtime-neutral: the Paseo client (`shared/release-copy.ts`)
// and the OpenChamber extension read the same strings.
import type { BadgeTone, RowBadgeDescriptor } from "./queue-status.ts";
import {
  formatAgo,
  formatDuration,
  formatShortDuration,
  HANDOFF_LABELS,
  imageJobs,
  isActive,
  missingEvidence,
  pillLabel,
  freezeLabel,
  PREVIOUS_INVESTIGATION,
  PREVIOUS_WATCH,
  queueGroups,
  RECENT_VERDICT_MS,
  releaseIdLabel,
  releaseNumberLabel,
  revertSummary,
  rollbackLabel,
  STEP_LABELS,
  stepJobNames,
  stepOf,
  VERDICT_LABELS,
  watchPhaseLabel,
  type HandoffRole,
  type Job,
  type Release,
  type ReleaseSnapshot,
  type Runner,
  type Session,
  type Signal,
  type Step,
} from "./release-status.ts";

export type Tone = "ok" | "bad" | "warn" | "run" | "muted";

export const RELEASE_ACTIONS_URL = (repository: string) => `https://github.com/${repository}/actions/workflows/release.yml`;
export const commitUrl = (repository: string, sha: string) => `https://github.com/${repository}/commit/${sha}`;
export const shortSha = (sha: string) => sha.slice(0, 9);

const BRANCH_TYPE_PREFIX = /^(?:feat|fix|chore|perf|refactor|docs|test|ci|build|style|revert)[/: -]+/i;

function normalizeBranchOrTitle(value: string): string {
  return value
    .trim()
    .replace(BRANCH_TYPE_PREFIX, "")
    .replace(/[/\-_.:]+/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** True when a branch name only repeats the PR title (e.g. `feat/foo-bar` vs `feat/foo bar`). */
export function branchMatchesTitle(branch: string, title: string): boolean {
  const normalizedBranch = normalizeBranchOrTitle(branch);
  const normalizedTitle = normalizeBranchOrTitle(title);
  if (!normalizedBranch || !normalizedTitle) return false;
  return normalizedBranch === normalizedTitle;
}

/** Header badge: `em andamento`, `verde`, `revertido`, … */
export function releaseBadge(release: Release): { label: string; tone: Tone } {
  if (release.status === "queued") return { label: "na fila", tone: "muted" };
  if (isActive(release)) return { label: "em andamento", tone: "run" };
  switch (release.verdict) {
    case "green":
    case "published":
      return { label: VERDICT_LABELS[release.verdict], tone: "ok" };
    case "reverted":
      return { label: VERDICT_LABELS.reverted, tone: "warn" };
    case "red":
    case "failed":
      return { label: VERDICT_LABELS[release.verdict], tone: "bad" };
    case null:
      return { label: "concluído", tone: "muted" };
    default:
      return { label: VERDICT_LABELS[release.verdict], tone: "muted" };
  }
}

export function stepTone(state: Step["state"]): Tone {
  if (state === "done") return "ok";
  if (state === "failed") return "bad";
  if (state === "running") return "run";
  return "muted";
}

/** Tone of the watch step once the verdict is in (the vigia node of the pipe and SegBar). */
export function watchTone(release: Release): Tone | null {
  if (release.verdict === "reverted") return "warn";
  if (release.verdict === "red") return "bad";
  if (release.verdict === "inconclusive") return "muted";
  return null;
}

/**
 * Steps to show in the UI: hides the legacy `verify` step whenever the run has no actual
 * `verify-production` job (CI verification moved to the PR/merge-queue workflow), both while the
 * release is in flight and after it completes.
 */
export function visibleSteps(release: Release): Step[] {
  const verify = release.steps.find((step) => step.id === "verify");
  const verifyHasJob = release.jobs.some((job) => job.step === "verify" && job.state !== "skipped");
  const verifyActiveOrRan = verify?.state === "running" || verify?.state === "done" || verify?.state === "failed";
  if (verify && !verifyHasJob && !verifyActiveOrRan) {
    return release.steps.filter((step) => step.id !== "verify");
  }
  return [...release.steps];
}

/**
 * Human-facing stages for compact surfaces (popover & sidebar progress bar): hides legacy `verify`
 * (when unused) and internal bookkeeping `tag` (unless `tag` itself failed), leaving `imagens →
 * deploy → vigia`.
 */
export function popoverSteps(release: Release): Step[] {
  return visibleSteps(release).filter((step) => step.id !== "tag" || step.state === "failed");
}

const DEPLOY_STATE_RANK: Record<Job["state"], number> = {
  failure: 0,
  running: 1,
  queued: 2,
  waiting: 3,
  cancelled: 4,
  success: 5,
  skipped: 6,
};

/** Deploy target chips (`pins`, `console`, `marketing`, …) with aggregate state, skipping wait gates. */
export function deployChips(release: Release): ImageChip[] {
  const byTarget = new Map<string, Job["state"]>();
  for (const job of release.jobs) {
    if (job.step !== "deploy" || job.state === "skipped") continue;
    if (job.name === PREVIOUS_WATCH || job.name === PREVIOUS_INVESTIGATION) continue;
    const at = job.name.indexOf(" / ");
    const target = at < 0 ? job.name.trim() : job.name.slice(0, at).trim();
    const prev = byTarget.get(target);
    if (!prev || DEPLOY_STATE_RANK[job.state] < DEPLOY_STATE_RANK[prev]) {
      byTarget.set(target, job.state);
    }
  }
  return [...byTarget.entries()].map(([name, state]) => ({ name, state }));
}

/**
 * Compact 1-line runner alert for the popover: null when all runners are online and nothing waits
 * for a runner (so idle runners never clutter the popover).
 */
export function runnerAlert(snapshot: ReleaseSnapshot): { tone: Tone; text: string } | null {
  const offline = snapshot.runners.filter((runner) => !runner.online);
  if (offline.length === 1) return { tone: "bad", text: `Runner ${offline[0]!.name} offline` };
  if (offline.length > 1) return { tone: "bad", text: `${offline.length} runners offline` };
  const hint = queueHint(snapshot);
  if (hint) return { tone: "warn", text: hint };
  const waiting = waitingLabel(snapshot);
  if (waiting) return { tone: "warn", text: waiting };
  return null;
}
/**
 * The verdict at a glance, the one icon table of every surface: a circled green check when the
 * vigia saw no regression, a bare grey check when it gave no verdict, the undo arrow for a revert,
 * a red cross for red or failed. The word lives in `VERDICT_LABELS`, for tooltips and detail.
 */
export function verdictMark(release: Release): { icon: string; tone: Tone } {
  if (release.status === "queued") return { icon: "Clock", tone: "muted" };
  if (isActive(release)) return { icon: "LoaderCircle", tone: "run" };
  switch (release.verdict) {
    case "green":
    case "published":
      return { icon: "CircleCheck", tone: "ok" };
    case "inconclusive":
      return { icon: "Check", tone: "muted" };
    case "reverted":
      return { icon: "Undo2", tone: "warn" };
    case "red":
    case "failed":
      return { icon: "CircleX", tone: "bad" };
    case "cancelled":
      return { icon: "CircleSlash", tone: "muted" };
    case "none":
      return { icon: "CircleMinus", tone: "muted" };
    default:
      return { icon: "CircleDashed", tone: "muted" };
  }
}

const BADGE_TONES: Record<Tone, BadgeTone> = { ok: "success", bad: "danger", warn: "warning", run: "info", muted: "muted" };

/**
 * Compact badge for Paseo's sidebar workspace meta row (`WorkspaceRowBadge`): `#901 · img 2/3`
 * while it runs, then the verdict icon beside `#901` for two hours.
 */
export function releaseRowBadge(release: Release, now: Date = new Date()): RowBadgeDescriptor | null {
  const id = releaseNumberLabel(release);
  if (isActive(release)) {
    if (release.status === "queued") return { icon: "Clock", label: `${id} · fila`, tone: "info" };
    if (release.current === "images") {
      const step = stepOf(release, "images");
      const progressText = step.total ? `img ${step.done ?? 0}/${step.total}` : "imagens";
      return { icon: "Rocket", label: `${id} · ${progressText}`, tone: "info" };
    }
    if (release.current === "watch") {
      const phase = watchPhaseLabel(release, now, true) ?? "vigia";
      return { icon: "Rocket", label: `${id} · ${phase}`, tone: "info" };
    }
    const label = release.current ? STEP_LABELS[release.current] : "release";
    return { icon: "Rocket", label: `${id} · ${label}`, tone: "info" };
  }
  if (!release.verdict || release.verdict === "cancelled" || release.verdict === "none") return null;
  const ended = release.completedAt ? Date.parse(release.completedAt) : Number.NaN;
  if (!Number.isFinite(ended) || now.getTime() - ended > RECENT_VERDICT_MS) return null;
  const mark = verdictMark(release);
  return {
    icon: mark.icon,
    label: id,
    tone: BADGE_TONES[mark.tone],
    accessibilityLabel: `${releaseIdLabel(release)} · ${VERDICT_LABELS[release.verdict]}`,
  };
}

/**
 * Tooltip of the composer pill and header button: `Release: #901 door-form · deploy` in flight,
 * `Release #901 door-form — vigia sem veredito · faltou Sentry` once the icon shows the verdict.
 */
export function releaseTooltip(release: Release, now: Date = new Date()): string {
  if (isActive(release)) return `Release: ${pillLabel(release, now)}`;
  const what = verdictBanner(release)?.text ?? (release.verdict ? VERDICT_LABELS[release.verdict] : "concluída");
  return `Release ${releaseIdLabel(release)} — ${what}`;
}

/** `Paseo “FFMPEG 9” · há 1 h`, or null without a trailer. */
export function pusherLine(release: Release, title: string | null, now: Date): string | null {
  const pusher = release.pusher;
  if (!pusher) return null;
  const harness = pusher.harness === "claude" ? "Claude Code" : "OpenCode";
  const who =
    pusher.harness === "paseo"
      ? title
        ? `Paseo “${title}”`
        : `Paseo ${pusher.id.slice(0, 8)}`
      : title
        ? `${harness} “${title}”`
        : `${harness} · ${pusher.host}`;
  const ago = formatAgo(release.createdAt, now);
  return ago ? `${who} · ${ago}` : who;
}

export type WatchKind = "push" | HandoffRole;

/** A session the vigia step links to, with every reason it is there. */
export interface WatchSession {
  readonly session: Session;
  readonly kinds: readonly WatchKind[];
}

/**
 * Sessions behind the vigia step: the pusher first, then where the incident went (handoffs, in
 * snapshot order). One entry per session; the host decides which ones it can open.
 */
export function watchSessions(release: Release): WatchSession[] {
  const out: { session: Session; kinds: WatchKind[] }[] = [];
  const add = (session: Session, kind: WatchKind) => {
    const known = out.find(
      (entry) => entry.session.harness === session.harness && entry.session.host === session.host && entry.session.id === session.id,
    );
    if (!known) out.push({ session, kinds: [kind] });
    else if (!known.kinds.includes(kind)) known.kinds.push(kind);
  };
  if (release.pusher) add(release.pusher, "push");
  for (const handoff of release.handoffs) add(handoff.session, handoff.role);
  return out;
}

/** `push · “Aviso ao morador”`, `push + dona · agente 1a2b3c4d`. */
export function watchSessionLabel(entry: WatchSession, title: string | null): string {
  const kinds = entry.kinds.map((kind) => (kind === "push" ? "push" : HANDOFF_LABELS[kind])).join(" + ");
  const { session } = entry;
  const who = title ? `“${title}”` : session.harness === "paseo" ? `agente ${session.id.slice(0, 8)}` : `sessão ${session.id.slice(0, 12)}`;
  return `${kinds} · ${who}`;
}

/** Step duration: frozen once finished, ticking from `startedAt` while running. */
export function stepDurationMs(step: Step, now: Date): number | null {
  if (step.state === "running" && step.startedAt) {
    const start = Date.parse(step.startedAt);
    return Number.isNaN(start) ? step.durationMs : Math.max(0, now.getTime() - start);
  }
  return step.state === "pending" || step.state === "skipped" ? null : step.durationMs;
}

function jobShortName(name: string): string {
  const at = name.indexOf(" / ");
  return at < 0 ? name : name.slice(at + 3);
}

/** Second line of a step in the vertical list (images draw chips instead). */
export function stepDetail(release: Release, step: Step, waiting: string | null = null, now: Date = new Date()): string {
  const names = stepJobNames(release, step.id);
  switch (step.id) {
    case "verify":
      return names.length ? names.join(" · ") : "check · scanners";
    case "images":
      return step.state === "skipped" ? "nada a publicar" : "";
    case "deploy":
      if (step.state === "failed" && step.failedJob) return `${step.failedJob} falhou`;
      if (step.state === "pending" && waiting?.startsWith("esperando")) return waiting;
      return names.length ? names.join(" · ") : "produção";
    case "tag":
      return release.tag ?? release.name;
    case "watch":
      if (!isActive(release) && release.verdict === "reverted") return revertSummary(release) ?? "";
      if (!isActive(release) && release.verdict === "green") return "sem regressão";
      if (!isActive(release) && release.verdict === "inconclusive") {
        const missing = missingEvidence(release);
        return missing ? `faltou ${missing}` : "sem veredito";
      }
      return watchPhaseLabel(release, now) ?? (step.state === "pending" ? "aguardando deploy" : isActive(release) ? "observando produção" : "");
  }
}

/** The small line under each node of the horizontal pipe. */
export function pipeMeta(release: Release, step: Step, now: Date): string {
  const failedRun = !isActive(release) && release.steps.some((other) => other.state === "failed");
  const duration = stepDurationMs(step, now);
  const short = formatShortDuration(duration);
  // An inconclusive watch exits non-zero: its node reads the verdict, not "watch falhou".
  if (step.id === "watch" && !isActive(release) && release.verdict === "inconclusive") return VERDICT_LABELS.inconclusive;
  if (step.state === "failed") return step.failedJob ? `${jobShortName(step.failedJob)} falhou` : "falhou";
  if (failedRun && (step.state === "pending" || step.state === "skipped" || step.state === "cancelled")) return "—";
  switch (step.id) {
    case "images":
      if (step.total === null || step.total === 0) return step.state === "skipped" ? "—" : "";
      return short ? `${step.done ?? 0}/${step.total} · ${short}` : `${step.done ?? 0}/${step.total}`;
    case "tag":
      return release.tag ?? release.name;
    case "watch":
      if (!isActive(release) && release.verdict) return VERDICT_LABELS[release.verdict];
      return step.state === "running" ? (watchPhaseLabel(release, now, true) ?? short) : "";
    default:
      if (step.state === "pending") return "";
      return isActive(release) ? formatDuration(duration) : short;
  }
}

export interface ImageChip {
  readonly name: string;
  readonly state: Job["state"];
}

/** Image chips: published, building and failed ones in job order, then the queue count. */
export function imageChips(release: Release, limit = 4): { chips: ImageChip[]; hidden: number; queued: number } {
  const jobs = imageJobs(release);
  const started = jobs.filter((job) => job.state !== "queued");
  // The newest chips are the interesting ones: keep the building/failed ones, then the latest done.
  const shown = started.length <= limit ? started : started.slice(started.length - limit);
  return {
    chips: shown.map((job) => ({ name: job.image ?? job.name, state: job.state })),
    hidden: started.length - shown.length,
    queued: jobs.length - started.length,
  };
}

export interface Lane {
  readonly name: string;
  readonly state: Job["state"];
  /** Bar position in percent of the images span. */
  readonly left: number;
  readonly width: number;
  readonly label: string;
}

/** Image lanes of the Releases screen: one bar per build-push job on the images time axis. */
export function imageLanes(release: Release, now: Date): Lane[] {
  const jobs = imageJobs(release);
  const span = (job: Job): [number, number] | null => {
    if (job.state === "queued" || !job.startedAt) return null;
    const start = Date.parse(job.startedAt);
    const end = job.completedAt ? Date.parse(job.completedAt) : now.getTime();
    return Number.isNaN(start) ? null : [start, Math.max(start, end)];
  };
  const spans = jobs.map(span).filter((value): value is [number, number] => value !== null);
  const from = spans.length ? Math.min(...spans.map(([start]) => start)) : now.getTime();
  // The axis runs to now only while an image is still building or waiting; once all ended it
  // stops at the last one, so finished lanes keep their proportions.
  const open = jobs.some((job) => job.state === "queued" || job.state === "running");
  const to = Math.max(open ? now.getTime() : from, ...spans.map(([, end]) => end), from + 60_000);
  const total = to - from;
  const latestStart = spans.length ? Math.max(...spans.map(([start]) => start)) : from;
  const queuedLeft = Math.min(88, ((latestStart - from) / total) * 100);
  return jobs.map((job) => {
    const range = span(job);
    if (!range) return { name: job.image ?? job.name, state: job.state, left: queuedLeft, width: 12, label: "na fila" };
    const left = ((range[0] - from) / total) * 100;
    const width = Math.max(2, ((range[1] - range[0]) / total) * 100);
    return {
      name: job.image ?? job.name,
      state: job.state,
      left,
      width: Math.min(width, 100 - left),
      label: job.state === "failure" ? "falhou" : formatDuration(range[1] - range[0]),
    };
  });
}

export interface RunnerRow {
  readonly name: string;
  readonly detail: string;
  readonly status: string;
  readonly tone: Tone;
}

/** One row per self-hosted runner: the release job it runs, and ocupado/ocioso/offline. */
export function runnerRows(runners: readonly Runner[]): RunnerRow[] {
  return runners.map((runner) => ({
    name: runner.name,
    detail: runner.job ? jobShortName(runner.job) : runner.busy ? "outro job" : "",
    status: !runner.online ? "offline" : runner.busy ? "ocupado" : "ocioso",
    tone: !runner.online ? "bad" : runner.busy ? "warn" : "muted",
  }));
}

/** `6 jobs aguardando`, or null with an empty queue. */
export function waitingLabel(snapshot: ReleaseSnapshot): string | null {
  const count = snapshot.queued.length;
  return count === 0 ? null : count === 1 ? "1 job aguardando" : `${count} jobs aguardando`;
}

/** Why the queue does not drain: the waiting jobs need a busy label the idle runners lack. */
export function queueHint(snapshot: ReleaseSnapshot): string | null {
  const top = queueGroups(snapshot)[0];
  if (!top || !top.runners.length || top.runners.some((runner) => runner.online && !runner.busy)) return null;
  const idle = snapshot.runners.some((runner) => runner.online && !runner.busy && !runner.labels.includes(top.label));
  if (!idle) return null;
  const jobs = top.count === 1 ? "O job restante exige" : `Os ${top.count} jobs restantes exigem`;
  return `${jobs} o label ${top.label}; os runners ociosos não pegam esses jobs.`;
}

/** Releases of the verdict table: finished ones with a word from the vigia (or a failure). */
export function verdictRows(snapshot: ReleaseSnapshot, limit = 5): Release[] {
  return snapshot.releases
    .filter((release) => !isActive(release) && release.verdict !== null && release.verdict !== "none" && release.verdict !== "cancelled")
    .slice(0, limit);
}

/** Reverted releases of the loaded history, newest first. */
export function revertRows(snapshot: ReleaseSnapshot): Release[] {
  return snapshot.releases.filter((release) => release.verdict === "reverted");
}

/** `5xx · errors5xx-ratio` for one tripped signal. */
export function signalText(signal: Signal): string {
  return signal.reason ? `${signal.label} · ${signal.reason}` : signal.label;
}

/** The live sources of the open watch (its check run), red first; empty once the release ended. */
export function liveSources(release: Release): Signal[] {
  return isActive(release) ? (release.progress?.sources ?? []) : [];
}

/** `live`: a source of the open watch, still being measured (`medindo`), red as `vermelho`. */
export function signalOutcome(signal: Signal, live = false): { label: string; tone: Tone } {
  if (signal.outcome === "red") return { label: live ? "vermelho" : "acima", tone: "bad" };
  if (signal.outcome === "green") return { label: "ok", tone: "ok" };
  if (signal.outcome === "not-applicable") return { label: "n/a", tone: "muted" };
  if (signal.outcome === "pending") return live ? { label: "medindo", tone: "run" } : { label: "pendente", tone: "muted" };
  return { label: signal.outcome, tone: "muted" };
}

/** The "sinais" cell of the verdict table: what the vigia saw, in the verdict's tone. */
export function verdictSignals(release: Release): { text: string; tone: Tone } {
  switch (release.verdict) {
    case "reverted":
      return { text: revertSummary(release) ?? "vigia reverteu", tone: "warn" };
    case "failed":
      return { text: release.failedJob ? `${release.failedJob.name} falhou` : "o run falhou", tone: "bad" };
    case "red": {
      const tripped = release.signals.filter((signal) => signal.outcome === "red").map(signalText);
      const rollback = [rollbackLabel(release), freezeLabel(release)].filter((part): part is string => part !== null);
      return { text: [...(tripped.length ? tripped : ["vigia vermelho"]), ...rollback].join(" · "), tone: "bad" };
    }
    case "green": {
      const judged = release.signals.filter((signal) => signal.outcome === "green" || signal.outcome === "red");
      const ok = judged.filter((signal) => signal.outcome === "green").length;
      return { text: judged.length ? `${ok}/${judged.length} sinais ok` : "sem regressão", tone: "muted" };
    }
    case "published":
      return { text: "publicado em produção", tone: "muted" };
    case "inconclusive": {
      const missing = missingEvidence(release);
      return { text: missing ? `faltou ${missing}` : "sem veredito", tone: "muted" };
    }
    default:
      return { text: "", tone: "muted" };
  }
}

/** The finished card's banner: tone, text and which link it carries. */
export function verdictBanner(release: Release): { tone: Tone; text: string; link: "log" | "signals" | null } | null {
  if (isActive(release)) return null;
  switch (release.verdict) {
    case "green":
      return { tone: "ok", text: "vigia: sem regressão", link: "signals" };
    case "published":
      return { tone: "ok", text: "publicado em produção", link: null };
    case "reverted":
      return { tone: "warn", text: revertSummary(release) ?? "vigia reverteu", link: "signals" };
    case "red": {
      const tripped = release.signals.filter((signal) => signal.outcome === "red").map((signal) => signal.label);
      const head = tripped.length ? `vigia vermelho · ${tripped.join(", ")}` : "vigia vermelho";
      const text = [head, rollbackLabel(release), freezeLabel(release)].filter(Boolean).join(" · ");
      return { tone: "bad", text, link: "signals" };
    }
    case "failed":
      return { tone: "bad", text: release.failedJob ? `${release.failedJob.name} falhou` : "o run falhou", link: "log" };
    case "inconclusive": {
      const missing = missingEvidence(release);
      return { tone: "muted", text: missing ? `vigia sem veredito · faltou ${missing}` : "vigia sem veredito", link: "signals" };
    }
    case "cancelled":
      return { tone: "muted", text: "cancelado (substituído por um push mais novo)", link: null };
    default:
      return null;
  }
}

/** `#246–#249` for a contiguous run of numbers, `#246, #248` for a few scattered, else the span. */
export function releaseRange(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  if (!sorted.length) return "";
  const first = sorted[0]!;
  const last = sorted.at(-1)!;
  if (sorted.length === 1) return `#${first}`;
  if (last - first + 1 === sorted.length || sorted.length > 4) return `#${first}–#${last}`;
  return sorted.map((number) => `#${number}`).join(", ");
}

/** Group line of two or more superseded releases: `4 lançamentos cancelados` and `#246–#249`. */
export function supersededGroup(releases: readonly Release[]): { title: string; range: string } {
  const cancelled = releases.filter((release) => release.verdict === "cancelled").length;
  const what =
    cancelled === releases.length ? "cancelados" : cancelled === 0 ? "sem publicação" : "cancelados ou sem publicação";
  return { title: `${releases.length} lançamentos ${what}`, range: releaseRange(releases.map((release) => release.number)) };
}

/** The watch job's page: where its signals are logged. */
export function watchUrl(release: Release): string | null {
  return release.jobs.find((job) => job.step === "watch" && job.url)?.url ?? null;
}

/** Steps in pipe order with their label (the five of STEP_IDS). */
export function stepLabelOf(step: Step): string {
  return STEP_LABELS[step.id];
}

/** Age line of the snapshot: `atualizado há 2 min`, with the refresh failure when there is one. */
export function freshness(snapshot: ReleaseSnapshot, now: Date): { text: string; stale: boolean } {
  const ago = formatAgo(snapshot.fetchedAt, now);
  const age = Date.parse(snapshot.fetchedAt);
  const stale = snapshot.error !== null || (!Number.isNaN(age) && now.getTime() - age > 10 * 60_000);
  if (snapshot.error) return { text: `GitHub indisponível (${snapshot.error}) · dados de ${ago}`, stale };
  return { text: ago === "agora" ? "atualizado agora" : `atualizado ${ago}`, stale };
}
