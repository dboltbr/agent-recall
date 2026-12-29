import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMergeQueue } from "../queue-status.ts";
import { buildRelease, buildSnapshot, type Release, type ReleaseSnapshot } from "../release-status.ts";
import { formatPrStatus, formatSnapshotStatus, searchStatusItems } from "../status-text.ts";
import { NOW } from "./fakes.ts";
import { minutesAgo, run, RUNNERS } from "./releases.ts";

function release(number: number, verdict: Release["verdict"], status: Release["status"]): Release {
  const built = buildRelease({ run: run({ run_number: number }), jobs: [], note: null, commits: null, now: NOW });
  return {
    ...built,
    verdict,
    status,
    completedAt: status === "completed" ? minutesAgo(12) : null,
    failedJob: verdict === "red" ? { name: "browser-tests (3)", url: "https://github.com/dboltbr/dbolt/actions/runs/1" } : null,
    prs: [{ number: 5298, branch: "feat/ramais", title: "Ramais em lote", url: "https://github.com/dboltbr/dbolt/pull/5298" }],
  };
}

const queue = () =>
  buildMergeQueue({
    pulls: [
      {
        number: 5298,
        title: "Ramais das unidades criados e excluídos em lote",
        html_url: "https://github.com/dboltbr/dbolt/pull/5298",
        draft: false,
        created_at: minutesAgo(30),
        updated_at: minutesAgo(2),
        head: { ref: "feat/eng-2053-ramais-lote", sha: "b2a0865deadbeefcafe" },
        labels: [{ name: "queue" }],
      },
    ],
    ciRuns: [],
    jobsByRunId: new Map(),
  });

function snapshot(...releases: Release[]): ReleaseSnapshot {
  return buildSnapshot({ repository: "dboltbr/dbolt", workflow: "release", releases, runners: RUNNERS, queue: queue(), now: NOW });
}

test("status-text: PR por número traz estágio, branch e CI; release traz veredito e o que falhou", () => {
  const withQueue = snapshot(release(768, null, "running"));
  const prText = formatSnapshotStatus(withQueue, { prNumber: 5298 }, NOW);
  assert.match(prText, /PR #5298 — Ramais das unidades/);
  assert.match(prText, /feat\/eng-2053-ramais-lote · b2a0865/);
  assert.match(prText, /https:\/\/github\.com\/dboltbr\/dbolt\/pull\/5298/);
  assert.equal(formatPrStatus(withQueue.queue!.prs[0]!, NOW), prText);

  const red = snapshot(release(768, "red", "completed"));
  const relText = formatSnapshotStatus(red, { releaseNumber: 768 }, NOW);
  assert.match(relText, /Release #768 \(release-768\) — vermelho/);
  assert.match(relText, /Falhou: browser-tests \(3\)/);
  assert.match(relText, /PRs: #5298/);
});

test("status-text: sem alvo, o panorama lista ativo e fila; número ausente diz o que há", () => {
  const snap = snapshot(release(768, null, "running"));
  const overview = formatSnapshotStatus(snap, {}, NOW);
  assert.match(overview, /Release #768/);
  assert.match(overview, /Fila de merge \(1\):/);
  assert.match(overview, /- PR #5298/);
  assert.match(formatSnapshotStatus(snap, { prNumber: 1 }, NOW), /PR #1 não está aberta/);
  assert.match(formatSnapshotStatus(snap, { releaseNumber: 1 }, NOW), /Release #1 não está no histórico/);
  assert.match(formatSnapshotStatus(null, {}, NOW), /Nenhum snapshot/);
  assert.match(formatSnapshotStatus(buildSnapshot({ repository: "dboltbr/dbolt", workflow: "release", releases: [], runners: RUNNERS, now: NOW }), {}, NOW), /Nenhum release ativo/);
});

test("status-text: busca do attachment casa número, título e branch, com teto de itens", () => {
  const snap = snapshot(release(768, "green", "completed"));
  const byNumber = searchStatusItems(snap, "#5298", NOW);
  assert.equal(byNumber[0]!.id, "pr-5298");
  assert.equal(byNumber[0]!.identifier, "#5298");
  assert.equal(byNumber[0]!.resourceType, "pull-request");
  assert.match(byNumber[0]!.text, /PR #5298/);
  const byBranch = searchStatusItems(snap, "ramais-lote", NOW);
  assert.ok(byBranch.some((item) => item.id === "pr-5298"));
  const byTitle = searchStatusItems(snap, "morador", NOW);
  assert.ok(byTitle.some((item) => item.id === "release-768"));
  assert.deepEqual(searchStatusItems(snap, "nada-a-ver", NOW), []);
  assert.deepEqual(searchStatusItems(null, "5298", NOW), []);
  const all = searchStatusItems(snap, "", NOW);
  assert.equal(all.length, 2);
});
