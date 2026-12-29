import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMergeQueue, EMPTY_MERGE_QUEUE, type MergeQueueSnapshot } from "../../shared/queue-status.ts";
import { buildRelease, buildSnapshot, type Release } from "../../shared/release-status.ts";
import { NOW } from "../../core/test/fakes.ts";
import { commit, job, midImages, minutesAgo, run, RUNNERS } from "../../core/test/releases.ts";
import {
  buildFooterOverview,
  footerBadge,
  formatCompactAgo,
  prEntryKey,
  prShortStage,
  releaseEntryKey,
  resolveOverviewTarget,
  selectFooterRow,
} from "../footer-model.ts";

function makeSnapshot(releases: Release[], queue: MergeQueueSnapshot = EMPTY_MERGE_QUEUE) {
  return buildSnapshot({
    repository: "dboltbr/dbolt",
    workflow: "release",
    releases,
    runners: RUNNERS,
    queue,
    now: NOW,
  });
}

function finishedRelease(runNumber: number, endedMinutesAgo: number, conclusion: "success" | "failure" = "success") {
  return buildRelease({
    run: run({
      id: 1000 + runNumber,
      run_number: runNumber,
      status: "completed",
      conclusion,
      created_at: minutesAgo(endedMinutesAgo + 15),
      updated_at: minutesAgo(endedMinutesAgo),
    }),
    jobs:
      conclusion === "failure"
        ? [job("images / shard 0", "failure", [endedMinutesAgo + 10, endedMinutesAgo])]
        : [
            job("images / shard 0", "success", [endedMinutesAgo + 10, endedMinutesAgo + 5]),
            job("pins", "success", [endedMinutesAgo + 5, endedMinutesAgo + 3]),
            job("release-tag", "success", [endedMinutesAgo + 3, endedMinutesAgo]),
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

test("footer-model: release ativo + fila mostra resumo curto sem truncar slug e contador da fila", () => {
  const queue = buildMergeQueue({
    pulls: [
      {
        number: 950,
        title: "feat: waiting in queue",
        html_url: "https://gh/pr/950",
        draft: false,
        created_at: minutesAgo(10),
        updated_at: minutesAgo(2),
        head: { ref: "feat/very-long-branch-slug-that-never-fits-in-sidebar", sha: "sha950" },
        labels: [{ name: "queue" }, { name: "queued" }],
      },
    ],
    ciRuns: [],
    jobsByRunId: new Map(),
  });

  const live869 = activeRelease(869);
  const rel868 = finishedRelease(868, 30);
  const snapshot = makeSnapshot([live869, rel868], queue);

  const row = selectFooterRow(snapshot, NOW);
  assert.equal(row.label, "Release · img 3/9");
  assert.equal(row.icon, "Rocket");
  assert.equal(row.iconTone, "run");
  assert.deepEqual(row.trailing, { kind: "text", text: "1 fila", tone: "muted" });
  assert.equal(row.hasPopover, true);

  const overview = buildFooterOverview(snapshot);
  assert.deepEqual(overview.liveReleases.map((r) => r.number), [869]);
  assert.deepEqual(overview.queuePrs.map((pr) => pr.number), [950]);
  assert.equal(overview.latestFinished?.number, 868);

  // Drill-down resolves live, queue, and past releases, returning null if item leaves.
  assert.equal(resolveOverviewTarget(overview, releaseEntryKey(live869))?.kind, "release");
  assert.equal(resolveOverviewTarget(overview, prEntryKey({ number: 950 }))?.kind, "queue");
  assert.equal(resolveOverviewTarget(overview, releaseEntryKey(rel868))?.kind, "release");
  assert.equal(resolveOverviewTarget(overview, "pr:99999"), null);
});

test("footer-model: prod ok recente + fila ativa mostra Produção · ok · Xm e contador da fila", () => {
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
  const snapshot = makeSnapshot([rel868], queue);

  const row = selectFooterRow(snapshot, NOW);
  assert.equal(row.label, "Produção · ok · 22m");
  assert.equal(row.icon, "CircleCheck");
  assert.equal(row.iconTone, "ok");
  assert.deepEqual(row.trailing, { kind: "text", text: "2 fila", tone: "run" });

  // When last release is >2h old, queue takes the short label directly.
  const oldSnapshot = makeSnapshot([finishedRelease(867, 180)], queue);
  const oldRow = selectFooterRow(oldSnapshot, NOW);
  assert.equal(oldRow.label, "Fila · testando");
  assert.deepEqual(oldRow.trailing, { kind: "text", text: "2 fila", tone: "run" });
});

test("footer-model: falha na fila vence com alerta curto; ejetado mais velho que release verde não rouba alerta", () => {
  const dequeuedRecent = buildMergeQueue({
    pulls: [
      {
        number: 960,
        title: "fix: broken test",
        html_url: "https://gh/pr/960",
        draft: false,
        created_at: minutesAgo(20),
        updated_at: minutesAgo(3),
        head: { ref: "fix/broken-test", sha: "sha960" },
        labels: [{ name: "queue" }, { name: "dequeued" }],
      },
      {
        number: 961,
        title: "feat: queued behind",
        html_url: "https://gh/pr/961",
        draft: false,
        created_at: minutesAgo(10),
        updated_at: minutesAgo(2),
        head: { ref: "feat/queued-behind", sha: "sha961" },
        labels: [{ name: "queue" }, { name: "queued" }],
      },
    ],
    ciRuns: [],
    jobsByRunId: new Map(),
  });

  const rel868 = finishedRelease(868, 15);
  const alertRow = selectFooterRow(makeSnapshot([rel868], dequeuedRecent), NOW);
  assert.equal(alertRow.icon, "TriangleAlert");
  assert.equal(alertRow.iconTone, "bad");
  assert.equal(alertRow.label, "1 falhou · 2 fila");
  assert.equal(prShortStage(dequeuedRecent.prs[0]!).label, "ejetado");

  // Stale dequeued (older than latest green release) stays in overview without hijacking sidebar alert.
  const staleDequeued = buildMergeQueue({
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
  const calmRow = selectFooterRow(makeSnapshot([rel868], staleDequeued), NOW);
  assert.equal(calmRow.label, "Produção · ok · 15m");
  assert.equal(calmRow.trailing?.kind, "segbar");
});

test("footer-model: tudo quieto há mais de 2h mostra 'Último release há {idade}' e abre popover", () => {
  const twoDaysAgo = finishedRelease(850, 2 * 24 * 60 + 30);
  const row = selectFooterRow(makeSnapshot([twoDaysAgo]), NOW);
  assert.equal(row.icon, "Rocket");
  assert.equal(row.iconTone, null);
  assert.equal(row.label, "Último release há 2d");
  assert.equal(row.trailing, null);
  assert.equal(row.hasPopover, true);

  const fiveHoursAgo = finishedRelease(851, 5 * 60 + 10);
  assert.equal(selectFooterRow(makeSnapshot([fiveHoursAgo]), NOW).label, "Último release há 5h");

  // Empty snapshot falls back to Releases link without popover.
  assert.equal(selectFooterRow(makeSnapshot([]), NOW).label, "Releases");
  assert.equal(selectFooterRow(makeSnapshot([]), NOW).hasPopover, false);
  assert.equal(formatCompactAgo(minutesAgo(12), NOW), "12m");
});

test("footer-model: release recente falho destaca problema na sidebar", () => {
  const broken = finishedRelease(870, 10, "failure");
  const row = selectFooterRow(makeSnapshot([broken]), NOW);
  assert.equal(row.label, "Release falhou");
  assert.equal(row.iconTone, "bad");
  assert.equal(row.trailing?.kind, "segbar");
});

test("footer-model: overview coloca PRs falhos/ejetados sempre no topo da fila", () => {
  const pulls = [
    ...Array.from({ length: 8 }, (_, index) => ({
      number: 970 + index,
      title: `feat: queued ${index}`,
      html_url: `https://gh/pr/${970 + index}`,
      draft: false,
      created_at: minutesAgo(30 - index),
      updated_at: minutesAgo(5),
      head: { ref: `feat/queued-${index}`, sha: `sha${970 + index}` },
      labels: [{ name: "queue" }, { name: "queued" }],
    })),
    {
      number: 999,
      title: "fix: failed ci in queue",
      html_url: "https://gh/pr/999",
      draft: false,
      created_at: minutesAgo(10),
      updated_at: minutesAgo(1),
      head: { ref: "fix/failed-ci", sha: "sha999" },
      labels: [{ name: "queue" }, { name: "dequeued" }],
    },
  ];
  const queue = buildMergeQueue({ pulls, ciRuns: [], jobsByRunId: new Map() });
  const snapshot = makeSnapshot([finishedRelease(868, 20)], queue);

  const row = selectFooterRow(snapshot, NOW);
  assert.equal(row.label, "1 falhou · 9 fila");

  const overview = buildFooterOverview(snapshot);
  assert.equal(overview.queuePrs[0]?.number, 999);
});

test("footer-model: badge do ícone conta PRs problema e release ruim recente", () => {
  assert.equal(footerBadge(null, NOW), null);
  assert.equal(footerBadge(makeSnapshot([finishedRelease(868, 15)]), NOW), null);
  // Release recente falho: 1.
  assert.deepEqual(footerBadge(makeSnapshot([finishedRelease(870, 10, "failure")]), NOW), { text: "1", tone: "danger" });
  // Ejetado na fila soma com o release ruim.
  const queue = buildMergeQueue({
    pulls: [
      {
        number: 960,
        title: "fix: broken test",
        html_url: "https://gh/pr/960",
        draft: false,
        created_at: minutesAgo(20),
        updated_at: minutesAgo(3),
        head: { ref: "fix/broken-test", sha: "sha960" },
        labels: [{ name: "queue" }, { name: "dequeued" }],
      },
    ],
    ciRuns: [],
    jobsByRunId: new Map(),
  });
  assert.deepEqual(footerBadge(makeSnapshot([finishedRelease(870, 10, "failure")], queue), NOW), { text: "2", tone: "danger" });
  // Release ruim fora da janela recente (2h) não entra.
  assert.equal(footerBadge(makeSnapshot([finishedRelease(870, 180, "failure")]), NOW), null);
  // Ejetado velho atrás de release verde recente não rouba o badge (mesma regra da row).
  const staleQueue = buildMergeQueue({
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
  assert.equal(footerBadge(makeSnapshot([finishedRelease(868, 15)], staleQueue), NOW), null);
});
