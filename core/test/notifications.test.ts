import assert from "node:assert/strict";
import { test } from "node:test";
import { noticeKey, noticeText, releaseNotices } from "../notifications.ts";
import type { PullRequestStatus } from "../queue-status.ts";
import { buildRelease, buildSnapshot, type Release, type ReleaseSnapshot } from "../release-status.ts";
import { NOW } from "./fakes.ts";
import { minutesAgo, run, RUNNERS } from "./releases.ts";

function release(number: number, verdict: Release["verdict"], status: Release["status"]): Release {
  const built = buildRelease({ run: run({ run_number: number }), jobs: [], note: null, commits: null, now: NOW });
  return {
    ...built,
    verdict,
    status,
    completedAt: status === "completed" ? minutesAgo(1) : null,
    prs: [{ number: 5298, branch: "feat/ramais", title: "Ramais em lote", url: "https://github.com/dboltbr/dbolt/pull/5298" }],
  };
}

function snapshot(...releases: Release[]): ReleaseSnapshot {
  return buildSnapshot({ repository: "dboltbr/dbolt", workflow: "release", releases, runners: RUNNERS, now: NOW });
}

function pr(stage: PullRequestStatus["stage"], extra: Partial<PullRequestStatus> = {}): PullRequestStatus {
  return {
    number: 5298,
    title: "Ramais das unidades criados e excluídos em lote",
    branch: "feat/eng-2053-ramais-lote",
    headSha: "b2a0865deadbeef",
    url: "https://github.com/dboltbr/dbolt/pull/5298",
    draft: false,
    labels: [],
    stage,
    position: null,
    batchPrNumber: null,
    ciState: "failure",
    runUrl: null,
    done: 3,
    total: 14,
    runningJobs: [],
    failedJob: "browser-tests (3)",
    jobs: [],
    updatedAt: minutesAgo(1),
    ...extra,
  };
}

function withQueue(base: ReleaseSnapshot, prs: PullRequestStatus[]): ReleaseSnapshot {
  return { ...base, queue: { batches: [], prs } };
}

test("releaseNotices: release ativa que termina vermelha, revertida ou falhada avisa uma vez", () => {
  for (const verdict of ["red", "reverted", "failed"] as const) {
    const notices = releaseNotices(snapshot(release(5298, null, "running")), snapshot(release(5298, verdict, "completed")));
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.kind, "release");
    assert.equal(noticeKey(notices[0]!), `release-5298-${verdict}`);
  }
  const [notice] = releaseNotices(snapshot(release(5298, null, "running")), snapshot(release(5298, "red", "completed")));
  assert.deepEqual(noticeText(notice!), {
    title: "Release #5298 vermelha",
    body: "5298aaa test(api): teste do push do aviso ao morador · PRs #5298",
  });
});

test("releaseNotices: sem aviso para verde, primeira vista, já terminada ou snapshot com erro", () => {
  const running = snapshot(release(5298, null, "running"));
  assert.deepEqual(releaseNotices(running, snapshot(release(5298, "green", "completed"))), []);
  assert.deepEqual(releaseNotices(running, snapshot(release(5298, "inconclusive", "completed"))), []);
  // Cold start / reload: o release já terminou quando é visto pela primeira vez.
  assert.deepEqual(releaseNotices(null, snapshot(release(5298, "red", "completed"))), []);
  assert.deepEqual(releaseNotices(snapshot(), snapshot(release(5298, "red", "completed"))), []);
  // Já estava terminada no snapshot anterior: a transição não se repete.
  const finished = snapshot(release(5298, "red", "completed"));
  assert.deepEqual(releaseNotices(finished, finished), []);
  assert.deepEqual(releaseNotices(running, { ...snapshot(release(5298, "red", "completed")), error: "GitHub caiu" }), []);
  assert.deepEqual(releaseNotices(running, null), []);
});

test("releaseNotices: PR que entra em dequeued avisa uma vez; reenfileirar e ejetar de novo avisa outra", () => {
  const base = snapshot();
  const queued = withQueue(base, [pr("queued")]);
  const out = withQueue(base, [
    pr("dequeued", {
      dequeue: {
        reasonCode: "CHECKS_FAILED",
        reasonLabel: "checks failed",
        reasonMessage: null,
        leftAt: minutesAgo(1),
        draftPrNumber: null,
        draftPrUrl: null,
        runUrl: "https://github.com/dboltbr/dbolt/actions/runs/1",
        failedChecks: [{ name: "browser-tests (3)", url: null }],
      },
    }),
  ]);
  const notices = releaseNotices(queued, out);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.kind, "dequeued");
  assert.match(noticeKey(notices[0]!), /^pr-5298-dequeued-/);
  assert.equal(noticeText(notices[0]!).title, "PR #5298 fora da fila");
  assert.match(noticeText(notices[0]!).body, /Falhou no ci-queue/);
  // Continua ejetado no snapshot seguinte: sem novo aviso.
  assert.deepEqual(releaseNotices(out, out), []);
  // Primeira vista já ejetado (reload): silêncio.
  assert.deepEqual(releaseNotices(base, out), []);
  assert.deepEqual(releaseNotices(null, out), []);
});
