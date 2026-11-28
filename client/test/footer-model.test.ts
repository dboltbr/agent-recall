import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMergeQueue, prFooterLabel } from "../../shared/queue-status.ts";
import { buildRelease, buildSnapshot } from "../../shared/release-status.ts";
import { NOW } from "../../core/test/fakes.ts";
import { commit, job, midImages, minutesAgo, run, RUNNERS } from "../../core/test/releases.ts";
import type { Release } from "../../shared/release-status.ts";
import type { MergeQueueSnapshot } from "../../shared/queue-status.ts";
import {
  buildFooterTimeline,
  prEntryKey,
  releaseEntryKey,
  resolveTimelineIndex,
  selectFooterSummary,
  timelineCenterLabel,
  timelineNeighborLabel,
} from "../footer-model.ts";

function makeSnapshot(releases: Release[], queue: MergeQueueSnapshot) {
  return buildSnapshot({
    repository: "dboltbr/dbolt",
    workflow: "release",
    releases,
    runners: RUNNERS,
    queue,
    now: NOW,
  });
}

function finishedRelease(runNumber: number, endedMinutesAgo: number) {
  return buildRelease({
    run: run({
      id: 1000 + runNumber,
      run_number: runNumber,
      status: "completed",
      conclusion: "success",
      created_at: minutesAgo(endedMinutesAgo + 15),
      updated_at: minutesAgo(endedMinutesAgo),
    }),
    jobs: [
      job("images / shard 0", "success", [endedMinutesAgo + 10, endedMinutesAgo + 5]),
      job("pins", "success", [endedMinutesAgo + 5, endedMinutesAgo + 3]),
      job("release-tag", "success", [endedMinutesAgo + 3, endedMinutesAgo + 2]),
      job("watch", "success", [endedMinutesAgo + 2, endedMinutesAgo]),
    ],
    note: null,
    commits: [commit(`sha-${runNumber}`, `feat: release ${runNumber}`, "paseo/srv_X/agent-1")],
    prs: [{ number: runNumber, branch: `feat/rel-${runNumber}`, title: `PR ${runNumber}`, url: `https://gh/pr/${runNumber}` }],
    now: NOW,
  });
}

function activeRelease(runNumber: number) {
  return buildRelease({
    run: run({
      id: 1000 + runNumber,
      run_number: runNumber,
      status: "in_progress",
      conclusion: null,
      created_at: minutesAgo(6),
      updated_at: minutesAgo(1),
    }),
    jobs: midImages(),
    note: null,
    commits: [commit(`sha-${runNumber}`, `feat: live ${runNumber}`, "paseo/srv_X/agent-live")],
    prs: [{ number: runNumber, branch: `feat/live-${runNumber}`, title: `Live ${runNumber}`, url: `https://gh/pr/${runNumber}` }],
    now: NOW,
  });
}

test("footer-model: fila ativa vence release finalizado há 22 min e ← abre o último release", () => {
  const queue = buildMergeQueue({
    pulls: [
      {
        number: 941,
        title: "merge queue: checking #940 on main (abc1234)",
        html_url: "https://gh/pr/941",
        draft: true,
        created_at: minutesAgo(5),
        updated_at: minutesAgo(1),
        head: { ref: "mergify/merge-queue/abc", sha: "sha941" },
        labels: [],
      },
      {
        number: 940,
        title: "chore: release-plan ignore tests",
        html_url: "https://gh/pr/940",
        draft: false,
        created_at: minutesAgo(15),
        updated_at: minutesAgo(2),
        head: { ref: "chore/release-plan-ignore-tests", sha: "sha940" },
        labels: [{ name: "queue" }, { name: "queued" }],
      },
      {
        number: 942,
        title: "feat: next in line",
        html_url: "https://gh/pr/942",
        draft: false,
        created_at: minutesAgo(10),
        updated_at: minutesAgo(1),
        head: { ref: "feat/next-in-line", sha: "sha942" },
        labels: [{ name: "queue" }, { name: "queued" }],
      },
    ],
    ciRuns: [
      { id: 1, head_branch: "mergify/merge-queue/abc", head_sha: "sha941", status: "in_progress", conclusion: null, html_url: "https://gh/run/1", created_at: minutesAgo(4) },
    ],
    jobsByRunId: new Map([
      [1, [{ name: "tests", status: "in_progress", conclusion: null }, { name: "lint", status: "completed", conclusion: "success" }]],
    ]),
  });

  const rel868 = finishedRelease(868, 22);
  const rel867 = finishedRelease(867, 80);
  const snapshot = makeSnapshot([rel868, rel867], queue);

  const summary = selectFooterSummary(snapshot, NOW);
  assert.equal(summary.kind, "queue");
  assert.equal(summary.pr.number, 940);
  assert.equal(summary.others, 1);
  assert.match(prFooterLabel(summary.pr, summary.others), /^Fila · #940 release-plan-ignore-tes… 1\/2 \+1$/);

  const timeline = buildFooterTimeline(snapshot, NOW);
  // Order: rel867 → rel868 (latest finished) → #940 (default: checking) → #942 (queued)
  assert.deepEqual(
    timeline.entries.map((entry) => entry.key),
    [releaseEntryKey(rel867), releaseEntryKey(rel868), prEntryKey({ number: 940 }), prEntryKey({ number: 942 })],
  );
  assert.equal(timeline.defaultIndex, 2);

  // Left from active queue goes straight to "último release", right goes to "#942".
  assert.equal(timelineCenterLabel(timeline.entries[2]!, timeline.latestFinishedKey), "verificando na fila");
  assert.equal(timelineNeighborLabel(timeline.entries[1]!, "prev", timeline, 2), "último release");
  assert.equal(timelineNeighborLabel(timeline.entries[3]!, "next", timeline, 2), "#942");
  // Stepping left once more from rel868 shows "release #867".
  assert.equal(timelineNeighborLabel(timeline.entries[0]!, "prev", timeline, 1), "release #867");
  assert.equal(timelineNeighborLabel(timeline.entries[2]!, "next", timeline, 1), "fila (2)");
});

test("footer-model: PR aberto rodando CI também aparece na barra e na direita da timeline", () => {
  const queue = buildMergeQueue({
    pulls: [
      {
        number: 945,
        title: "fix: open ci running",
        html_url: "https://gh/pr/945",
        draft: false,
        created_at: minutesAgo(8),
        updated_at: minutesAgo(1),
        head: { ref: "fix/open-ci-running", sha: "sha945" },
        labels: [],
      },
    ],
    ciRuns: [
      { id: 2, head_branch: "fix/open-ci-running", head_sha: "sha945", status: "in_progress", conclusion: null, html_url: "https://gh/run/2", created_at: minutesAgo(3) },
    ],
    jobsByRunId: new Map([
      [2, [{ name: "ci-pr", status: "in_progress", conclusion: null }]],
    ]),
  });

  const rel868 = finishedRelease(868, 25);
  const snapshot = makeSnapshot([rel868], queue);

  const summary = selectFooterSummary(snapshot, NOW);
  assert.equal(summary.kind, "queue");
  assert.equal(summary.pr.number, 945);
  assert.equal(prFooterLabel(summary.pr, summary.others), "CI · #945 open-ci-running 0/1");

  const timeline = buildFooterTimeline(snapshot, NOW);
  assert.equal(timeline.defaultIndex, 1);
  assert.equal(timelineNeighborLabel(timeline.entries[0]!, "prev", timeline, 1), "último release");
  assert.equal(timelineCenterLabel(timeline.entries[1]!, timeline.latestFinishedKey), "CI em andamento");
});

test("footer-model: PR ejetado mais velho que o último release não rouba o foco, mas fica acessível em →", () => {
  const queue = buildMergeQueue({
    pulls: [
      {
        number: 910,
        title: "fix: stale dequeued",
        html_url: "https://gh/pr/910",
        draft: false,
        created_at: minutesAgo(120),
        updated_at: minutesAgo(60),
        head: { ref: "fix/stale-dequeued", sha: "sha910" },
        labels: [{ name: "queue" }, { name: "dequeued" }],
      },
    ],
    ciRuns: [],
    jobsByRunId: new Map(),
  });

  const rel868 = finishedRelease(868, 15);
  const snapshot = makeSnapshot([rel868], queue);

  const summary = selectFooterSummary(snapshot, NOW);
  assert.equal(summary.kind, "release");
  assert.equal(summary.release.number, 868);
  assert.equal(summary.aheadCount, 1);

  const timeline = buildFooterTimeline(snapshot, NOW);
  assert.equal(timeline.defaultIndex, 0);
  assert.equal(timeline.entries.length, 2);
  assert.equal(timelineNeighborLabel(timeline.entries[1]!, "next", timeline, 0), "fila");
});

test("footer-model: release em andamento fica no centro com ← para o último release e → para a fila", () => {
  const queue = buildMergeQueue({
    pulls: [
      {
        number: 950,
        title: "feat: waiting in queue",
        html_url: "https://gh/pr/950",
        draft: false,
        created_at: minutesAgo(10),
        updated_at: minutesAgo(2),
        head: { ref: "feat/waiting-in-queue", sha: "sha950" },
        labels: [{ name: "queue" }, { name: "queued" }],
      },
    ],
    ciRuns: [],
    jobsByRunId: new Map(),
  });

  const live869 = activeRelease(869);
  const rel868 = finishedRelease(868, 30);
  const snapshot = makeSnapshot([live869, rel868], queue);

  const summary = selectFooterSummary(snapshot, NOW);
  assert.equal(summary.kind, "release");
  assert.equal(summary.release.number, 869);
  assert.equal(summary.aheadCount, 1);

  const timeline = buildFooterTimeline(snapshot, NOW);
  assert.deepEqual(
    timeline.entries.map((entry) => entry.key),
    [releaseEntryKey(rel868), releaseEntryKey(live869), prEntryKey({ number: 950 })],
  );
  assert.equal(timeline.defaultIndex, 1);
  assert.equal(timelineNeighborLabel(timeline.entries[0]!, "prev", timeline, 1), "último release");
  assert.equal(timelineCenterLabel(timeline.entries[1]!, timeline.latestFinishedKey), "em andamento");
  assert.equal(timelineNeighborLabel(timeline.entries[2]!, "next", timeline, 1), "fila");

  // Stable selection across polls; falls back to default when item leaves.
  assert.equal(resolveTimelineIndex(timeline, releaseEntryKey(rel868)), 0);
  assert.equal(resolveTimelineIndex(timeline, "pr:99999"), 1);
  assert.equal(resolveTimelineIndex(timeline, null), 1);
});
