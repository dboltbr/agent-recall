import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildMergeQueue,
  ciJobDurationMs,
  ciRunDurationMs,
  dequeueReasonSummary,
  hasActiveQueueWork,
  MergeQueueSnapshotSchema,
  parseBatchName,
  parseBatchPrNumbers,
  parseMergifyDequeue,
  prForBranch,
  prForSession,
  prFooterLabel,
  prPillLabel,
  prRowBadge,
  pipelinePrs,
  queuedPrs,
  prName,
  queueFooterLabel,
  type GitHubCiJob,
  type GitHubCiRun,
  type GitHubIssueComment,
  type GitHubPullRequest,
} from "../queue-status.ts";

function pr(partial: Partial<GitHubPullRequest> & { number: number; ref: string }): GitHubPullRequest {
  return {
    number: partial.number,
    title: partial.title ?? `PR ${partial.number}`,
    html_url: partial.html_url ?? `https://github.com/dboltbr/dbolt/pull/${partial.number}`,
    draft: partial.draft ?? false,
    created_at: partial.created_at ?? "2026-11-20T19:00:00Z",
    updated_at: partial.updated_at ?? "2026-11-20T19:10:00Z",
    body: partial.body ?? null,
    head: partial.head ?? { ref: partial.ref, sha: `sha${partial.number}` },
    labels: partial.labels ?? [],
  };
}

test("parseBatchPrNumbers e parseBatchName leem o PR draft do Mergify", () => {
  assert.deepEqual(parseBatchPrNumbers("merge queue: checking #228, #226 on main (4c05022)"), [228, 226]);
  assert.deepEqual(
    parseBatchPrNumbers("merge queue draft", "Mergify opened it for batch **red-brie-kmu38t** of the `default` queue, to test [#228](/dboltbr/dbolt/pull/228).\n\nOther #999"),
    [228],
  );
  assert.equal(parseBatchName("Mergify opened it for batch **red-brie-kmu38t** of the `default` queue"), "red-brie-kmu38t");
});

test("buildMergeQueue: batch em ci-queue, fila ordenada, ejetado, aguardando e PR aberto", () => {
  const pulls: GitHubPullRequest[] = [
    pr({
      number: 229,
      ref: "mergify/merge-queue/d3f8842323",
      draft: true,
      title: "merge queue: checking #228 on main (4c05022)",
      body: "Mergify opened it for batch **red-brie-kmu38t** of the `default` queue",
    }),
    pr({ number: 228, ref: "mvp/c-historico-handoff", labels: [{ name: "queue" }, { name: "queued" }], updated_at: "2026-11-20T19:05:00Z" }),
    pr({ number: 226, ref: "chore/deps-infra-upgrades", labels: [{ name: "queue" }, { name: "queued" }], updated_at: "2026-11-20T19:08:00Z" }),
    pr({ number: 177, ref: "fix/eng-743-icone", labels: [{ name: "queue" }] }),
    pr({ number: 145, ref: "fix/eng-659", labels: [{ name: "queue" }, { name: "dequeued" }] }),
    pr({ number: 231, ref: "feat/eng-650-falar-portaria", draft: true }),
  ];
  const ciRuns: GitHubCiRun[] = [
    { id: 100, head_branch: "mergify/merge-queue/d3f8842323", head_sha: "sha229", status: "in_progress", conclusion: null, html_url: "https://gh/run/100", created_at: "2026-11-20T19:10:00Z" },
    { id: 101, head_branch: "chore/deps-infra-upgrades", head_sha: "sha226", status: "completed", conclusion: "success", html_url: "https://gh/run/101", created_at: "2026-11-20T19:09:00Z" },
    { id: 102, head_branch: "fix/eng-743-icone", head_sha: "sha177", status: "completed", conclusion: "failure", html_url: "https://gh/run/102", created_at: "2026-11-20T19:02:00Z" },
    { id: 103, head_branch: "feat/eng-650-falar-portaria", head_sha: "sha231", status: "in_progress", conclusion: null, html_url: "https://gh/run/103", created_at: "2026-11-20T19:12:00Z" },
  ];
  const jobsByRunId = new Map<number, GitHubCiJob[]>([
    [
      100,
      [
        { name: "changes", status: "completed", conclusion: "success" },
        { name: "windows (desktop)", status: "completed", conclusion: "success" },
        { name: "tests", status: "in_progress", conclusion: null },
        { name: "ci-pr", status: "completed", conclusion: "skipped" },
      ],
    ],
  ]);

  const queue = buildMergeQueue({ pulls, ciRuns, jobsByRunId });
  assert.deepEqual(MergeQueueSnapshotSchema.parse(JSON.parse(JSON.stringify(queue))), queue);
  assert.equal(queue.batches.length, 1);
  assert.equal(queue.batches[0]!.batchName, "red-brie-kmu38t");
  assert.equal(hasActiveQueueWork(queue), true);

  const checking = prForBranch(queue, "mvp/c-historico-handoff")!;
  assert.equal(checking.stage, "checking");
  assert.equal(checking.position, 1);
  assert.equal(checking.done, 2);
  assert.equal(checking.total, 3);
  assert.deepEqual(checking.runningJobs, ["tests"]);
  assert.deepEqual(prRowBadge(checking), { icon: "GitMerge", label: "queue 2/3", tone: "info" });
  assert.equal(prPillLabel(checking), "#228 c-historico-handoff · queue 2/3");

  const queued = prForBranch(queue, "chore/deps-infra-upgrades")!;
  assert.equal(queued.stage, "queued");
  assert.equal(queued.position, 2);
  assert.deepEqual(prRowBadge(queued), { icon: "Clock", label: "fila #2", tone: "info" });
  assert.equal(prPillLabel(queued), "#226 deps-infra-upgrades · fila #2");

  const waiting = prForBranch(queue, "fix/eng-743-icone")!;
  assert.equal(waiting.stage, "waiting");
  assert.deepEqual(prRowBadge(waiting), { icon: "CircleX", label: "fila · ci falhou", tone: "danger" });

  const dequeued = prForBranch(queue, "fix/eng-659")!;
  assert.equal(dequeued.stage, "dequeued");
  assert.deepEqual(prRowBadge(dequeued), { icon: "CircleAlert", label: "ejetado", tone: "danger" });

  const open = prForBranch(queue, "feat/eng-650-falar-portaria")!;
  assert.equal(open.stage, "open");
  assert.equal(prRowBadge(open), null, "PR fora da fila não duplica os checks nativos da sidebar");
  assert.equal(prPillLabel(open), "#231 eng-650-falar-portaria · ci rodando");

  assert.deepEqual(
    queuedPrs(queue).map((item) => item.number),
    [228, 226, 177, 145],
  );
  assert.equal(queueFooterLabel(queue), "Fila · #228 c-historico-handoff 2/3 +3");
});

test("prForSession casa PR pelo trailer Agent-Session do head commit mesmo em outra branch", () => {
  const session = { harness: "paseo" as const, host: "srv_KkHRlgUn9pdj", id: "agent-a" };
  const pulls: GitHubPullRequest[] = [
    pr({ number: 235, ref: "obs/factory-sandbox-probe", labels: [{ name: "queue" }] }),
    pr({ number: 237, ref: "perf/solid-srv-ram-balloon-gradle", labels: [{ name: "queue" }, { name: "queued" }] }),
  ];
  const sessionsBySha = new Map([
    ["sha235", [session]],
    ["sha237", [session]],
  ]);
  const queue = buildMergeQueue({ pulls, ciRuns: [], sessionsBySha });
  assert.deepEqual(MergeQueueSnapshotSchema.parse(JSON.parse(JSON.stringify(queue))), queue);
  assert.equal(prForSession(queue, session)?.number, 237, "prefere PR mais avançado na fila (queued > waiting)");
  assert.equal(prForSession(queue, { harness: "paseo", host: "srv_KkHRlgUn9pdj", id: "other" }), null);
});

test("ciJobDurationMs e ciRunDurationMs calculam duração concluída, em andamento e fila de runner", () => {
  const pulls: GitHubPullRequest[] = [
    pr({
      number: 594,
      ref: "mergify/merge-queue/abc",
      draft: true,
      title: "merge queue: checking #572 on main (49cc5ed)",
      body: "Mergify opened it for batch **viral-rosette** of the `default` queue",
    }),
    pr({ number: 572, ref: "mvp/eng915-2-device-cutover", labels: [{ name: "queue" }, { name: "queued" }] }),
  ];
  const ciRuns: GitHubCiRun[] = [
    {
      id: 200,
      head_branch: "mergify/merge-queue/abc",
      head_sha: "sha594",
      status: "in_progress",
      conclusion: null,
      html_url: "https://gh/run/200",
      created_at: "2026-11-24T13:20:50Z",
      run_started_at: "2026-11-24T13:20:58Z",
    },
  ];
  const jobsByRunId = new Map<number, GitHubCiJob[]>([
    [
      200,
      [
        {
          name: "policy",
          status: "completed",
          conclusion: "success",
          started_at: "2026-11-24T13:20:58Z",
          completed_at: "2026-11-24T13:21:24Z",
        },
        {
          name: "tests",
          status: "in_progress",
          conclusion: null,
          started_at: "2026-11-24T13:20:58Z",
          completed_at: "0001-01-01T00:00:00Z",
        },
        {
          name: "shared-services-tests",
          status: "queued",
          conclusion: null,
          created_at: "2026-11-24T13:26:20Z",
          started_at: null,
          completed_at: null,
        },
      ],
    ],
  ]);

  const queue = buildMergeQueue({ pulls, ciRuns, jobsByRunId });
  assert.deepEqual(MergeQueueSnapshotSchema.parse(JSON.parse(JSON.stringify(queue))), queue);
  const checking = prForBranch(queue, "mvp/eng915-2-device-cutover")!;
  const now = new Date("2026-11-24T13:28:00Z");

  const [policy, tests, shared] = checking.jobs;
  assert.equal(ciJobDurationMs(policy!, now), 26_000);
  assert.equal(ciJobDurationMs(tests!, now), (7 * 60 + 2) * 1000);
  assert.equal(tests!.completedAt, null, "sentinel 0001-01-01 do GitHub vira null");
  assert.equal(ciJobDurationMs(shared!, now), 100_000, "job queued conta o tempo de espera por runner");
  assert.equal(ciRunDurationMs(checking, now), (7 * 60 + 2) * 1000);
});

test("prName: a branch sem prefixo diz o que a PR é; branch vazia cai no título, lote do Mergify fica só no número", () => {
  assert.equal(prName({ number: 901, branch: "door-form-drawer" }), "#901 door-form-drawer");
  assert.equal(prName({ number: 894, branch: "lane-b/4b-search-index" }), "#894 4b-search-index");
  assert.equal(prName({ number: 857, branch: "chore/ci-queue-no-retry-and-paseo-watch" }), "#857 ci-queue-no-retry-and-p…", "corta em 24 caracteres");
  assert.equal(prName({ number: 240, branch: "mergify/merge-queue/d3f8842323", title: "merge queue: embarking #228 and #229" }), "#240", "hash do lote não é nome");
  assert.equal(prName({ number: 813, branch: "", title: "feat(web): short query params" }), "#813 short query params");
  assert.equal(prName({ number: 7, branch: "" }), "#7");
});

test("pipelinePrs e prFooterLabel: inclui PR aberto rodando CI na ordem checking → queued → waiting ativo → open CI → waiting → dequeued", () => {
  const queue = buildMergeQueue({
    pulls: [
      pr({ number: 229, ref: "mergify/merge-queue/abc", draft: true, title: "merge queue: checking #228 on main (abc)" }),
      pr({ number: 228, ref: "feat/in-batch", labels: [{ name: "queue" }, { name: "queued" }] }),
      pr({ number: 227, ref: "feat/queued-next", labels: [{ name: "queue" }, { name: "queued" }] }),
      pr({ number: 226, ref: "feat/waiting-running", labels: [{ name: "queue" }] }),
      pr({ number: 225, ref: "feat/open-ci", draft: false }),
      pr({ number: 224, ref: "feat/waiting-idle", labels: [{ name: "queue" }] }),
      pr({ number: 223, ref: "feat/dequeued-old", labels: [{ name: "queue" }, { name: "dequeued" }] }),
      pr({ number: 222, ref: "feat/open-idle", draft: false }),
    ],
    ciRuns: [
      { id: 1, head_branch: "mergify/merge-queue/abc", head_sha: "sha229", status: "in_progress", conclusion: null, html_url: "https://gh/r/1", created_at: "2026-11-20T19:10:00Z" },
      { id: 2, head_branch: "feat/waiting-running", head_sha: "sha226", status: "in_progress", conclusion: null, html_url: "https://gh/r/2", created_at: "2026-11-20T19:10:00Z" },
      { id: 3, head_branch: "feat/open-ci", head_sha: "sha225", status: "in_progress", conclusion: null, html_url: "https://gh/r/3", created_at: "2026-11-20T19:10:00Z" },
    ],
    jobsByRunId: new Map([
      [1, [{ name: "tests", status: "in_progress", conclusion: null }, { name: "lint", status: "completed", conclusion: "success" }]],
      [2, [{ name: "ci-pr", status: "in_progress", conclusion: null }]],
      [3, [{ name: "ci-pr", status: "in_progress", conclusion: null }, { name: "typecheck", status: "completed", conclusion: "success" }]],
    ]),
  });

  const ordered = pipelinePrs(queue);
  assert.deepEqual(
    ordered.map((item) => item.number),
    [228, 227, 226, 225, 224, 223],
  );
  assert.equal(prFooterLabel(ordered[0]!, 5), "Fila · #228 in-batch 1/2 +5");
  assert.equal(prFooterLabel(ordered[3]!, 0), "CI · #225 open-ci 1/2");
});

test("parseMergifyDequeue extrai o último comentário de ejeção do Mergify, prioriza o job específico e alimenta buildMergeQueue", () => {
  const olderBody = `<!---
DO NOT EDIT
-*- Mergify Payload -*-
{"version": 1, "state": "dequeued", "left_at": "2026-11-26T23:04:43.133893+00:00", "dequeue_reason": {"code": "CHECKS_FAILED", "label": "checks failed", "message": "The merge conditions cannot be satisfied due to failing checks", "checks": ["ci-queue", "policy"], "checks_count": 2}}
-*- Mergify Payload End -*-
-->

- ❌ **Checks failed** · draft [#865](/dboltbr/dbolt/pull/865)

Failing checks:
- ❌ [\`ci-queue\`](https://github.com/dboltbr/dbolt/actions/runs/45907594292/job/140211462263) ([job log](https://github.com/dboltbr/dbolt/actions/runs/45907594292/job/140211462263))
- ❌ [\`policy\`](https://github.com/dboltbr/dbolt/actions/runs/45907594292/job/140207961752) ([job log](https://github.com/dboltbr/dbolt/actions/runs/45907594292/job/140207961752))`;

  const latestBody = `<!---
DO NOT EDIT
-*- Mergify Payload -*-
{"version": 1, "state": "dequeued", "left_at": "2026-11-29T01:30:52.314884+00:00", "dequeue_reason": {"code": "CHECKS_FAILED", "label": "checks failed", "message": "The merge conditions cannot be satisfied due to failing checks", "checks": ["ci-queue", "browser-tests (3)"], "checks_count": 2}}
-*- Mergify Payload End -*-
-->

- ❌ **Checks failed** · draft [#1025](/dboltbr/dbolt/pull/1025)

Failing checks:
- ❌ [\`ci-queue\`](https://github.com/dboltbr/dbolt/actions/runs/46210521662/job/141185951809) ([job log](https://github.com/dboltbr/dbolt/actions/runs/46210521662/job/141185951809))
- ❌ [\`browser-tests (3)\`](https://github.com/dboltbr/dbolt/actions/runs/46210521662/job/141183028050) ([job log](https://github.com/dboltbr/dbolt/actions/runs/46210521662/job/141183028050))`;

  const comments: GitHubIssueComment[] = [
    { id: 1, user: { login: "mergify[bot]" }, body: olderBody },
    { id: 2, user: { login: "mergify[bot]" }, body: latestBody },
    { id: 3, user: { login: "fidelix" }, body: "@mergifyio queue" },
    { id: 4, user: { login: "someone" }, body: olderBody },
  ];

  const info = parseMergifyDequeue(comments)!;
  assert.equal(info.reasonCode, "CHECKS_FAILED");
  assert.equal(info.draftPrNumber, 1025);
  assert.equal(info.draftPrUrl, "https://github.com/dboltbr/dbolt/pull/1025");
  assert.equal(info.runUrl, "https://github.com/dboltbr/dbolt/actions/runs/46210521662");
  assert.deepEqual(info.failedChecks, [
    { name: "browser-tests (3)", url: "https://github.com/dboltbr/dbolt/actions/runs/46210521662/job/141183028050" },
    { name: "ci-queue", url: "https://github.com/dboltbr/dbolt/actions/runs/46210521662/job/141185951809" },
  ]);
  assert.equal(dequeueReasonSummary(info), "Falhou no ci-queue (batch #1025)");
  assert.equal(
    dequeueReasonSummary({ ...info, reasonCode: "CONFLICTS", draftPrNumber: null }),
    "Conflito com a main",
  );

  const queue = buildMergeQueue({
    pulls: [pr({ number: 746, ref: "feat/site-agent", labels: [{ name: "queue" }, { name: "dequeued" }] })],
    ciRuns: [
      { id: 500, head_branch: "feat/site-agent", head_sha: "sha746", status: "completed", conclusion: "success", html_url: "https://gh/pr-run/500", created_at: "2026-11-29T01:10:00Z" },
    ],
    jobsByRunId: new Map([[500, [{ name: "lint", status: "completed", conclusion: "success" }]]]),
    dequeueByPr: new Map([[746, info]]),
  });
  assert.deepEqual(MergeQueueSnapshotSchema.parse(JSON.parse(JSON.stringify(queue))), queue);
  const item = prForBranch(queue, "feat/site-agent")!;
  assert.equal(item.stage, "dequeued");
  assert.equal(item.failedJob, "browser-tests (3)");
  assert.equal(item.dequeue?.draftPrNumber, 1025);
});
