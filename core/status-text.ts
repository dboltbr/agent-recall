// Plain-text rendering of the release snapshot for the `release_status` agent tool: the same
// words the popovers draw, in one place. Pure: the snapshot in, text out (durations from `now`).
import {
  ciRunDurationMs,
  dequeueReasonSummary,
  pipelinePrs,
  prStageBadge,
  type PullRequestStatus,
} from "./queue-status.ts";
import { releaseBadge } from "./release-copy.ts";
import {
  activeReleases,
  formatDuration,
  isActive,
  lastFinished,
  pillLabel,
  releaseDurationMs,
  type Release,
  type ReleaseSnapshot,
  type Session,
} from "./release-status.ts";

export interface StatusQuery {
  readonly releaseNumber?: number;
  readonly prNumber?: number;
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function releaseState(release: Release, now: Date): string {
  return isActive(release) ? pillLabel(release, now, false) : releaseBadge(release).label;
}

export function formatReleaseStatus(release: Release, now: Date): string {
  const duration = formatDuration(releaseDurationMs(release, now));
  const failed = release.failedJob ? `\nFalhou: ${release.failedJob.name}${release.failedJob.url ? ` (${release.failedJob.url})` : ""}` : "";
  const prs = release.prs?.length ? `\nPRs: ${release.prs.map((pr) => `#${pr.number}`).join(", ")}` : "";
  return `Release #${release.number} (${release.name}) — ${releaseState(release, now)}${duration ? ` · ${duration}` : ""}\n${shortSha(release.headSha)} ${release.title}${prs}${failed}\n${release.url}`;
}

export function formatPrStatus(pr: PullRequestStatus, now: Date): string {
  const badge = prStageBadge(pr);
  const ci = pr.total > 0 ? ` · CI ${pr.done}/${pr.total}` : "";
  const elapsed = formatDuration(ciRunDurationMs(pr, now));
  const failed = pr.failedJob ? `\nFalhou: ${pr.failedJob}` : "";
  const dequeue =
    pr.stage === "dequeued" ? `\nEjetado pelo Mergify: ${dequeueReasonSummary(pr.dequeue ?? null)}` : "";
  return `PR #${pr.number} — ${pr.title}\n${pr.branch} · ${shortSha(pr.headSha)} · ${badge.label}${ci}${elapsed ? ` · ${elapsed}` : ""}${failed}${dequeue}\n${pr.url}`;
}

function overview(snapshot: ReleaseSnapshot, now: Date): string {
  const live = activeReleases(snapshot);
  const prs = pipelinePrs(snapshot.queue);
  if (!live.length && !prs.length && !lastFinished(snapshot)) {
    return "Nenhum release ativo nem fila de merge no snapshot atual.";
  }
  const lines: string[] = [];
  for (const release of live) lines.push(formatReleaseStatus(release, now));
  if (prs.length) {
    const problems = prs.filter((pr) => pr.stage === "dequeued" || pr.ciState === "failure");
    const shown = [...problems, ...prs.filter((pr) => !problems.includes(pr))].slice(0, 6);
    lines.push(`Fila de merge (${prs.length}):`);
    for (const pr of shown) lines.push(`- PR #${pr.number} ${prStageBadge(pr).label} · ${pr.title}`);
    if (prs.length > shown.length) lines.push(`- … +${prs.length - shown.length} na fila`);
  }
  if (!live.length) {
    const last = lastFinished(snapshot);
    if (last) lines.push(`Último release: ${formatReleaseStatus(last, now)}`);
  }
  return lines.join("\n");
}

/** Status text for the agent tool: one release/PR by number, or the pipeline overview. */
export function formatSnapshotStatus(
  snapshot: ReleaseSnapshot | null,
  query: StatusQuery,
  now: Date,
): string {
  if (!snapshot) return "Nenhum snapshot de releases carregado ainda; tente de novo em instantes.";
  if (query.prNumber !== undefined) {
    const pr = snapshot.queue?.prs.find((candidate) => candidate.number === query.prNumber);
    return pr ? formatPrStatus(pr, now) : `PR #${query.prNumber} não está aberta na fila agora.\n\n${overview(snapshot, now)}`;
  }
  if (query.releaseNumber !== undefined) {
    const release = snapshot.releases.find((candidate) => candidate.number === query.releaseNumber);
    return release ? formatReleaseStatus(release, now) : `Release #${query.releaseNumber} não está no histórico carregado.\n\n${overview(snapshot, now)}`;
  }
  return overview(snapshot, now);
}

/** Every session the snapshot ties to a release or a queue PR (pusher, trailers, handoffs). */
export function snapshotSessions(snapshot: ReleaseSnapshot): readonly Session[] {
  const sessions: Session[] = [];
  for (const release of snapshot.releases) {
    if (release.pusher) sessions.push(release.pusher);
    sessions.push(...release.sessions);
    for (const handoff of release.handoffs) sessions.push(handoff.session);
  }
  for (const pr of snapshot.queue?.prs ?? []) sessions.push(...(pr.sessions ?? []));
  return sessions;
}
