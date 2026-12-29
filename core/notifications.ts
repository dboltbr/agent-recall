// Release notices: the transitions worth a push notification — a release that finishes red,
// reverted or failed, and a PR Mergify dequeues. Pure snapshot diff: a notice exists only when
// the previous snapshot already held the item in flight (a release active, a PR not dequeued),
// so a cold start, a plugin reload or an item first seen finished stays silent. The Paseo server
// adapter resolves the local agent behind the pusher/PR sessions and sends (server/release.ts).
import { dequeueReasonSummary, type PullRequestStatus } from "./queue-status.ts";
import { isActive, type Release, type ReleaseSnapshot } from "./release-status.ts";

export type ReleaseNotice =
  | { readonly kind: "release"; readonly release: Release; readonly verdict: "red" | "reverted" | "failed" }
  | { readonly kind: "dequeued"; readonly pr: PullRequestStatus };

const BAD_VERDICTS = new Set(["red", "reverted", "failed"]);

const VERDICT_WORD: Record<"red" | "reverted" | "failed", string> = {
  red: "vermelha",
  reverted: "revertida",
  failed: "falhou",
};

/** Notices for the transition previous → next; empty without both snapshots or on a failed load. */
export function releaseNotices(
  previous: ReleaseSnapshot | null,
  next: ReleaseSnapshot | null,
): readonly ReleaseNotice[] {
  if (!previous || !next || next.error) return [];
  const notices: ReleaseNotice[] = [];
  const previousReleases = new Map(previous.releases.map((release) => [release.runId, release]));
  for (const release of next.releases) {
    if (!release.verdict || !BAD_VERDICTS.has(release.verdict)) continue;
    const before = previousReleases.get(release.runId);
    if (!before || !isActive(before)) continue;
    notices.push({ kind: "release", release, verdict: release.verdict as "red" | "reverted" | "failed" });
  }
  const previousPrs = new Map((previous.queue?.prs ?? []).map((pr) => [pr.number, pr]));
  for (const pr of next.queue?.prs ?? []) {
    if (pr.stage !== "dequeued") continue;
    const before = previousPrs.get(pr.number);
    if (!before || before.stage === "dequeued") continue;
    notices.push({ kind: "dequeued", pr });
  }
  return notices;
}

/** Host notification dedup key: one per bad verdict of a release, one per dequeue event of a PR. */
export function noticeKey(notice: ReleaseNotice): string {
  if (notice.kind === "release") return `release-${notice.release.number}-${notice.verdict}`;
  const stamp = notice.pr.dequeue?.runUrl ?? notice.pr.dequeue?.leftAt ?? notice.pr.updatedAt;
  return `pr-${notice.pr.number}-dequeued-${stamp}`;
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** Title and body (pt-BR) shown by the host notification. */
export function noticeText(notice: ReleaseNotice): { readonly title: string; readonly body: string } {
  if (notice.kind === "release") {
    const { release, verdict } = notice;
    const prs = release.prs?.length ? ` · PRs ${release.prs.map((pr) => `#${pr.number}`).join(", ")}` : "";
    return {
      title: `Release #${release.number} ${VERDICT_WORD[verdict]}`,
      body: `${shortSha(release.headSha)} ${release.title}${prs}`,
    };
  }
  const { pr } = notice;
  return {
    title: `PR #${pr.number} fora da fila`,
    body: `${pr.title} — ${dequeueReasonSummary(pr.dequeue ?? null)}`,
  };
}
