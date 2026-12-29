// Pure model for the sidebar footer row (short resize-safe pipeline status) and its clickable
// overview popover (Production + Merge Queue + Last Release, with drill-down per item).
import { isPrCiActive, pipelinePrs, prStageBadge, type PullRequestStatus } from "../shared/queue-status.ts";
import { deployChips, releaseBadge, verdictMark, type Tone } from "../shared/release-copy.ts";
import {
  activeReleases,
  isActive,
  isSuperseded,
  lastFinished,
  prBeatsFinishedRelease,
  RECENT_VERDICT_MS,
  stepOf,
  watchPhaseLabel,
  type Release,
  type ReleaseSnapshot,
} from "../shared/release-status.ts";

export type OverviewTarget =
  | { readonly key: string; readonly kind: "release"; readonly release: Release }
  | { readonly key: string; readonly kind: "queue"; readonly pr: PullRequestStatus };

export interface FooterOverview {
  readonly liveReleases: readonly Release[];
  readonly queuePrs: readonly PullRequestStatus[];
  readonly latestFinished: Release | null;
  readonly pastReleases: readonly Release[];
}

export type FooterTrailing =
  | { readonly kind: "text"; readonly text: string; readonly tone: Tone }
  | { readonly kind: "segbar"; readonly release: Release }
  | { readonly kind: "queuebar"; readonly pr: PullRequestStatus };

export interface FooterRowModel {
  readonly icon: string;
  readonly iconTone: Tone | null;
  readonly label: string;
  readonly trailing: FooterTrailing | null;
  readonly hasPopover: boolean;
}

export function releaseEntryKey(release: Pick<Release, "runId">): string {
  return `release:${release.runId}`;
}

export function prEntryKey(pr: Pick<PullRequestStatus, "number">): string {
  return `pr:${pr.number}`;
}

/** Compact relative age for sidebar & overview rows (`agora`, `12m`, `5h`, `2d`). */
export function formatCompactAgo(at: string | null | undefined, now: Date): string {
  if (!at) return "";
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return "";
  const minutes = Math.max(0, Math.floor((now.getTime() - ms) / 60_000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function isRecentFinished(release: Release | null, now: Date): boolean {
  if (!release || !release.completedAt) return false;
  const ended = Date.parse(release.completedAt);
  return !Number.isNaN(ended) && now.getTime() - ended <= RECENT_VERDICT_MS;
}

export function isPrProblem(pr: PullRequestStatus): boolean {
  return pr.stage === "dequeued" || pr.ciState === "failure";
}

function isReleaseProblem(release: Release): boolean {
  return release.verdict === "failed" || release.verdict === "red" || release.verdict === "reverted";
}

/**
 * Sidebar footer icon badge: problem PRs that take the footer row's focus (a stale dequeued PR
 * behind a recent green release stays out, like the row) plus a recent bad last release.
 */
export function footerBadge(snapshot: ReleaseSnapshot | null | undefined, now: Date): { readonly text: string; readonly tone: "danger" } | null {
  if (!snapshot) return null;
  const last = lastFinished(snapshot);
  const problems = pipelinePrs(snapshot.queue)
    .filter((pr) => prTakesFooterFocus(pr, last, now))
    .filter(isPrProblem).length;
  const badRelease = last && isRecentFinished(last, now) && isReleaseProblem(last) ? 1 : 0;
  const total = problems + badRelease;
  if (total === 0) return null;
  return { text: total > 9 ? "9+" : String(total), tone: "danger" };
}

/** Short stage label for an active release (`deploy`, `img 3/9`, `vigia`, `faltam 7m`, `fila`). */
export function releaseShortStage(release: Release, now: Date): string {
  if (release.status === "queued") return "fila";
  if (release.current === "watch") {
    return watchPhaseLabel(release, now, true) ?? "vigia";
  }
  if (release.current === "images") {
    const step = stepOf(release, "images");
    if (step?.total) return `img ${step.done ?? 0}/${step.total}`;
    return "imagens";
  }
  if (release.current === "deploy") return "deploy";
  if (release.current === "tag") return "tag";
  if (release.current === "verify") return "verificação";
  return "em andamento";
}

/** Compact subtitle for a release row in the overview (`3 PRs (#997, #994, #993) · console rodando` or `#1005 title`). */
export function releaseOverviewSubtitle(release: Release): string {
  const prs = release.prs ?? [];
  const head =
    prs.length > 1
      ? `${prs.length} PRs (${prs.slice(0, 3).map((pr) => `#${pr.number}`).join(", ")}${prs.length > 3 ? "…" : ""})`
      : prs.length === 1
        ? `#${prs[0]!.number} ${prs[0]!.title?.trim() || prs[0]!.branch}`
        : release.title;
  if (isActive(release) && release.current === "deploy") {
    const running = deployChips(release).filter((chip) => chip.state === "running").map((chip) => chip.name);
    if (running.length > 0) return `${head} · ${running.slice(0, 2).join(", ")} rodando`;
  }
  return head;
}

/** Short stage tag for a PR row in the overview (`ci-queue`, `falhou`, `ejetado`, `na fila`, `ci-pr`, `CI`). */
export function prShortStage(pr: PullRequestStatus): { readonly label: string; readonly tone: Tone } {
  switch (pr.stage) {
    case "checking":
      if (pr.ciState === "failure") return { label: "falhou", tone: "bad" };
      if (pr.ciState === "success") return { label: "ok", tone: "ok" };
      return { label: pr.total > 0 ? `queue ${pr.done}/${pr.total}` : "ci-queue", tone: "run" };
    case "dequeued":
      return { label: "ejetado", tone: "bad" };
    case "queued":
      return { label: pr.position ? `fila #${pr.position}` : "na fila", tone: "muted" };
    case "waiting":
      if (pr.ciState === "failure") return { label: "ci falhou", tone: "bad" };
      return { label: isPrCiActive(pr) ? "ci-pr" : "aguardando", tone: "warn" };
    case "open":
      if (pr.ciState === "failure") return { label: "falhou", tone: "bad" };
      if (pr.ciState === "running" || pr.ciState === "queued") return { label: "CI", tone: "run" };
      return { label: prStageBadge(pr).label, tone: prStageBadge(pr).tone };
  }
}

/** Whether a queue/CI PR should raise focus/alert above a recent finished release. */
export function prTakesFooterFocus(pr: PullRequestStatus, finished: Release | null, now: Date): boolean {
  if (!finished || !isRecentFinished(finished, now)) return true;
  if (isPrCiActive(pr)) return true;
  return prBeatsFinishedRelease(pr, finished);
}

/**
 * Short, resize-safe sidebar footer model (Option 1):
 * - Never embeds long branch slugs that truncate poorly on narrow sidebars.
 * - Active release → recent broken release → queue/CI failures → active queue/CI → recent ok release →
 *   quiet (>2h) shows "Último release há {age}" → empty repo shows "Releases".
 */
export function selectFooterRow(snapshot: ReleaseSnapshot | null | undefined, now: Date): FooterRowModel {
  if (!snapshot) {
    return { icon: "Rocket", iconTone: null, label: "Releases", trailing: null, hasPopover: false };
  }
  const live = activeReleases(snapshot);
  const queueItems = pipelinePrs(snapshot.queue);
  const last = lastFinished(snapshot);

  if (live.length === 0 && queueItems.length === 0 && !last) {
    return { icon: "Rocket", iconTone: null, label: "Releases", trailing: null, hasPopover: false };
  }

  const relevantQueue = queueItems.filter((pr) => prTakesFooterFocus(pr, last, now));
  const failedCount = relevantQueue.filter(isPrProblem).length;

  // 1. Live release in flight
  if (live.length > 0) {
    const primary = live[0]!;
    const stage = releaseShortStage(primary, now);
    const trailing: FooterTrailing =
      queueItems.length > 0
        ? {
            kind: "text",
            text: failedCount > 0 ? `⚠ ${failedCount} · ${queueItems.length}` : `${queueItems.length} fila`,
            tone: failedCount > 0 ? "bad" : "muted",
          }
        : { kind: "segbar", release: primary };
    return {
      icon: "Rocket",
      iconTone: "run",
      label: `Release · ${stage}`,
      trailing,
      hasPopover: true,
    };
  }

  // 2. Recent finished release failed / red / reverted
  if (last && isRecentFinished(last, now) && isReleaseProblem(last)) {
    const mark = verdictMark(last);
    const label =
      last.verdict === "reverted"
        ? "Release revertido"
        : last.verdict === "red"
          ? "Release vermelho"
          : "Release falhou";
    const trailing: FooterTrailing =
      queueItems.length > 0
        ? {
            kind: "text",
            text: failedCount > 0 ? `⚠ ${failedCount} · ${queueItems.length}` : `${queueItems.length} fila`,
            tone: failedCount > 0 ? "bad" : "muted",
          }
        : { kind: "segbar", release: last };
    return {
      icon: mark.icon,
      iconTone: mark.tone,
      label,
      trailing,
      hasPopover: true,
    };
  }

  // 3. Active/recent queue or CI failures take alert priority
  if (failedCount > 0) {
    const headFailed = relevantQueue.find(isPrProblem)!;
    const rest = queueItems.length;
    const label = rest > failedCount ? `${failedCount} falhou · ${rest} fila` : `${failedCount} falhou`;
    return {
      icon: "TriangleAlert",
      iconTone: "bad",
      label,
      trailing: { kind: "queuebar", pr: headFailed },
      hasPopover: true,
    };
  }

  // 4. Active merge queue or CI (healthy)
  if (relevantQueue.length > 0) {
    const recentOk = last !== null && isRecentFinished(last, now) && (last.verdict === "green" || last.verdict === "published");
    if (recentOk) {
      const ago = formatCompactAgo(last.completedAt, now);
      return {
        icon: "CircleCheck",
        iconTone: "ok",
        label: ago && ago !== "agora" ? `Produção · ok · ${ago}` : "Produção · ok",
        trailing: { kind: "text", text: `${queueItems.length} fila`, tone: "run" },
        hasPopover: true,
      };
    }
    const openOnly = relevantQueue.every((pr) => pr.stage === "open");
    const checking = relevantQueue.some((pr) => pr.stage === "checking");
    return {
      icon: openOnly ? "CirclePlay" : "GitMerge",
      iconTone: "run",
      label: openOnly ? "CI rodando" : checking ? "Fila · testando" : "Fila de merge",
      trailing: { kind: "text", text: `${queueItems.length} ${openOnly ? "CI" : "fila"}`, tone: "run" },
      hasPopover: true,
    };
  }

  // 5. Recent finished release (<= 2h), queue quiet
  if (last && isRecentFinished(last, now)) {
    const mark = verdictMark(last);
    const ago = formatCompactAgo(last.completedAt, now);
    const ok = last.verdict === "green" || last.verdict === "published";
    const label = ok
      ? ago && ago !== "agora"
        ? `Produção · ok · ${ago}`
        : "Produção · ok"
      : `Release · ${releaseBadge(last).label}`;
    return {
      icon: mark.icon,
      iconTone: mark.tone === "muted" ? null : mark.tone,
      label,
      trailing: { kind: "segbar", release: last },
      hasPopover: true,
    };
  }

  // 6. Quiet (> 2h) with a finished release in history
  const ago = formatCompactAgo(last?.completedAt ?? last?.updatedAt, now);
  return {
    icon: "Rocket",
    iconTone: null,
    label: ago && ago !== "agora" ? `Último release há ${ago}` : "Último release agora",
    trailing: null,
    hasPopover: true,
  };
}

/** Overview data for the clickable footer popover (Option 3); failed/dequeued PRs always surface first. */
export function buildFooterOverview(snapshot: ReleaseSnapshot | null | undefined): FooterOverview {
  if (!snapshot) {
    return { liveReleases: [], queuePrs: [], latestFinished: null, pastReleases: [] };
  }
  const liveReleases = activeReleases(snapshot);
  const rawQueue = pipelinePrs(snapshot.queue);
  const queuePrs = [...rawQueue.filter(isPrProblem), ...rawQueue.filter((pr) => !isPrProblem(pr))];
  const finished = snapshot.releases.filter((release) => !isActive(release) && !isSuperseded(release));
  return {
    liveReleases,
    queuePrs,
    latestFinished: finished[0] ?? null,
    pastReleases: finished,
  };
}

/** Resolves a drill-down key against the current snapshot; returns null if the item left so UI returns to overview. */
export function resolveOverviewTarget(overview: FooterOverview, selectedKey: string | null): OverviewTarget | null {
  if (!selectedKey) return null;
  for (const release of overview.liveReleases) {
    if (releaseEntryKey(release) === selectedKey) return { key: selectedKey, kind: "release", release };
  }
  for (const pr of overview.queuePrs) {
    if (prEntryKey(pr) === selectedKey) return { key: selectedKey, kind: "queue", pr };
  }
  for (const release of overview.pastReleases) {
    if (releaseEntryKey(release) === selectedKey) return { key: selectedKey, kind: "release", release };
  }
  return null;
}
