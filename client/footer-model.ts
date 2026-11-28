// Pure model for the sidebar footer row and its unified timeline popover:
// Left = past finished releases (ending with the latest finished release),
// Center = active releases in flight,
// Right = active Mergify queue & running CI PRs (closest-to-main first).
import { isPrCiActive, pipelinePrs, prStageBadge, type PullRequestStatus } from "../shared/queue-status.ts";
import { releaseBadge, type Tone } from "../shared/release-copy.ts";
import {
  activeReleases,
  isActive,
  isSuperseded,
  lastFinished,
  prBeatsFinishedRelease,
  RECENT_VERDICT_MS,
  type Release,
  type ReleaseSnapshot,
} from "../shared/release-status.ts";

/** How many finished releases the popover lets you page backwards through. */
export const PAST_RELEASE_LIMIT = 5;

export type TimelineEntry =
  | { readonly key: string; readonly kind: "release"; readonly bucket: "past" | "live"; readonly release: Release }
  | { readonly key: string; readonly kind: "queue"; readonly bucket: "queue"; readonly pr: PullRequestStatus };

export interface FooterTimeline {
  readonly entries: readonly TimelineEntry[];
  readonly defaultIndex: number;
  readonly latestFinishedKey: string | null;
}

export type FooterSummary =
  | { readonly kind: "release"; readonly release: Release; readonly others: number; readonly aheadCount: number }
  | { readonly kind: "queue"; readonly pr: PullRequestStatus; readonly others: number }
  | { readonly kind: "idle" };

export function releaseEntryKey(release: Pick<Release, "runId">): string {
  return `release:${release.runId}`;
}

export function prEntryKey(pr: Pick<PullRequestStatus, "number">): string {
  return `pr:${pr.number}`;
}

function isRecentFinished(release: Release | null, now: Date): release is Release {
  if (!release || !release.completedAt) return false;
  const ended = Date.parse(release.completedAt);
  return !Number.isNaN(ended) && now.getTime() - ended <= RECENT_VERDICT_MS;
}

/** Whether a queue/CI PR should take focus ahead of a recent finished release. */
export function prTakesFooterFocus(pr: PullRequestStatus, finished: Release | null, now: Date): boolean {
  if (!isRecentFinished(finished, now)) return true;
  if (isPrCiActive(pr)) return true;
  return prBeatsFinishedRelease(pr, finished);
}

/** What the sidebar footer row itself displays: live release → live queue/CI → recent finished release → idle. */
export function selectFooterSummary(snapshot: ReleaseSnapshot | null | undefined, now: Date): FooterSummary {
  if (!snapshot) return { kind: "idle" };
  const live = activeReleases(snapshot);
  const queueItems = pipelinePrs(snapshot.queue);
  if (live.length > 0) {
    return { kind: "release", release: live[0]!, others: live.length - 1, aheadCount: queueItems.length };
  }
  const last = lastFinished(snapshot);
  const headPr = queueItems[0] ?? null;
  if (headPr && prTakesFooterFocus(headPr, last, now)) {
    return { kind: "queue", pr: headPr, others: queueItems.length - 1 };
  }
  if (isRecentFinished(last, now)) {
    return { kind: "release", release: last, others: 0, aheadCount: queueItems.length };
  }
  return { kind: "idle" };
}

/** Ordered timeline for the footer popover: past releases → active releases → merge queue & active CI. */
export function buildFooterTimeline(snapshot: ReleaseSnapshot | null | undefined, now: Date): FooterTimeline {
  if (!snapshot) return { entries: [], defaultIndex: 0, latestFinishedKey: null };

  const finishedNewestFirst = snapshot.releases
    .filter((release) => !isActive(release) && !isSuperseded(release))
    .slice(0, PAST_RELEASE_LIMIT);
  const pastEntries: TimelineEntry[] = finishedNewestFirst
    .slice()
    .reverse()
    .map((release) => ({ key: releaseEntryKey(release), kind: "release", bucket: "past", release }));
  const latestFinishedKey = finishedNewestFirst[0] ? releaseEntryKey(finishedNewestFirst[0]) : null;

  const liveEntries: TimelineEntry[] = activeReleases(snapshot).map((release) => ({
    key: releaseEntryKey(release),
    kind: "release",
    bucket: "live",
    release,
  }));

  const queueEntries: TimelineEntry[] = pipelinePrs(snapshot.queue).map((pr) => ({
    key: prEntryKey(pr),
    kind: "queue",
    bucket: "queue",
    pr,
  }));

  const entries: TimelineEntry[] = [...pastEntries, ...liveEntries, ...queueEntries];
  if (entries.length === 0) return { entries, defaultIndex: 0, latestFinishedKey };

  const summary = selectFooterSummary(snapshot, now);
  let targetKey: string | null = null;
  if (summary.kind === "release") targetKey = releaseEntryKey(summary.release);
  else if (summary.kind === "queue") targetKey = prEntryKey(summary.pr);
  else if (latestFinishedKey) targetKey = latestFinishedKey;

  const found = targetKey ? entries.findIndex((entry) => entry.key === targetKey) : -1;
  return {
    entries,
    defaultIndex: found >= 0 ? found : entries.length - 1,
    latestFinishedKey,
  };
}

/** Keeps the user's selected timeline entry stable across live polls, falling back to `defaultIndex` if it leaves. */
export function resolveTimelineIndex(timeline: FooterTimeline, selectedKey: string | null): number {
  if (timeline.entries.length === 0) return -1;
  if (selectedKey !== null) {
    const idx = timeline.entries.findIndex((entry) => entry.key === selectedKey);
    if (idx >= 0) return idx;
  }
  return Math.min(Math.max(0, timeline.defaultIndex), timeline.entries.length - 1);
}

/** Tone of the timeline status dot for the active slide. */
export function timelineEntryTone(entry: TimelineEntry): Tone {
  if (entry.kind === "release") return releaseBadge(entry.release).tone;
  return prStageBadge(entry.pr).tone;
}

/** Short center label describing the slide currently in view. */
export function timelineCenterLabel(entry: TimelineEntry, latestFinishedKey: string | null): string {
  if (entry.kind === "release") {
    if (entry.bucket === "live") return entry.release.status === "queued" ? "na fila" : "em andamento";
    return entry.key === latestFinishedKey ? "último release" : `release #${entry.release.number}`;
  }
  switch (entry.pr.stage) {
    case "checking":
      return "verificando na fila";
    case "queued":
      return entry.pr.position ? `fila #${entry.pr.position}` : "na fila";
    case "waiting":
      return isPrCiActive(entry.pr) ? "fila · ci-pr" : "aguardando fila";
    case "dequeued":
      return "ejetado da fila";
    case "open":
      return "CI em andamento";
  }
}

/** Short label for the left (`←`) or right (`→`) navigation button pointing to a neighboring slide. */
export function timelineNeighborLabel(
  neighbor: TimelineEntry,
  direction: "prev" | "next",
  timeline: FooterTimeline,
  currentIndex: number,
): string {
  if (neighbor.kind === "release") {
    if (neighbor.bucket === "live") return "em andamento";
    if (neighbor.key === timeline.latestFinishedKey) return "último release";
    return `release #${neighbor.release.number}`;
  }
  const current = timeline.entries[currentIndex];
  if (direction === "next" && current?.kind === "release") {
    const queueAhead = timeline.entries.slice(currentIndex + 1).filter((entry) => entry.kind === "queue").length;
    if (neighbor.pr.stage === "open") return queueAhead > 1 ? `CI (${queueAhead})` : "CI";
    return queueAhead > 1 ? `fila (${queueAhead})` : "fila";
  }
  return `#${neighbor.pr.number}`;
}
