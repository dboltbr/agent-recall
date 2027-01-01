import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentDirectory, type AgentRecord } from "../../server/agents.ts";
import { createDelivery } from "../../server/paseo.ts";
import { createPrRecall } from "../../server/pr-recall.ts";
import { prAlerts, prAlertText } from "../pr-alerts.ts";
import { parseMergifyDequeueComment, type DequeueInfo, type PullRequestStatus } from "../queue-status.ts";
import type { Exec } from "../types.ts";
import { NOW, tempState } from "./fakes.ts";
import { minutesAgo } from "./releases.ts";

const HOST = "srv_X";
const silent = { info() {}, warn() {}, error() {} };

function pr(extra: Partial<PullRequestStatus> = {}): PullRequestStatus {
  return {
    number: 10, title: "Ramais", branch: "feat/ramais", headSha: "aaa", url: "https://github.com/dboltbr/dbolt/pull/10", draft: false,
    labels: ["queue"], stage: "waiting", position: null, batchPrNumber: null, ciState: "success", runUrl: "https://github.com/x/actions/runs/77",
    runCompletedAt: minutesAgo(2), done: 1, total: 1, runningJobs: [], failedJob: null, jobs: [],
    sessions: [{ harness: "paseo", host: HOST, id: "dona" }], updatedAt: minutesAgo(1), ...extra,
  };
}
const dequeue = (reasonCode: string, leftAt = minutesAgo(3)): DequeueInfo => ({
  reasonCode, reasonLabel: null, reasonMessage: null, leftAt, draftPrNumber: 11, draftPrUrl: null, runUrl: null,
  failedChecks: [{ name: "tests (2)", url: "https://github.com/x/actions/runs/5/job/99" }],
});
const keys = (...prs: PullRequestStatus[]) => prAlerts({ batches: [], prs }, NOW).map((alert) => alert.key);
const queueOf = (...prs: PullRequestStatus[]) => ({ batches: [], prs });

test("prAlerts: falha, conflito e saída da fila chamam; verde, parado, rascunho e antigo não", () => {
  assert.deepEqual(keys(pr({ ciState: "failure" })), ["ci-77-1"]);
  assert.deepEqual(keys(pr({ ciState: "failure", runAttempt: 2 })), ["ci-77-2"], "reexecução que falha é outro aviso");
  assert.deepEqual(keys(pr({ conflict: true })), ["conflict-aaa"]);
  assert.deepEqual(keys(pr({ stage: "dequeued", dequeue: dequeue("CHECKS_FAILED") })), [`dequeued-${minutesAgo(3)}`]);
  assert.deepEqual(keys(pr(), pr({ ciState: "running" }), pr({ ciState: "cancelled" })), []);
  assert.deepEqual(keys(pr({ ciState: "failure", labels: [] }), pr({ conflict: true, labels: [] })), [], "PR fora da fila está parado");
  assert.deepEqual(keys(pr({ ciState: "failure", draft: true })), []);
  assert.deepEqual(keys(pr({ ciState: "failure", stage: "checking" })), [], "lote ainda em divisão: o Mergify decide quem sai");
  assert.deepEqual(keys(pr({ ciState: "failure", runCompletedAt: minutesAgo(9 * 60) })), []);
  assert.deepEqual(keys(pr({ stage: "dequeued", dequeue: dequeue("CHECKS_FAILED", minutesAgo(9 * 60)) })), []);
});

test("prAlerts: retirada de propósito não chama; PR_DEQUEUED só quando a label sumiu", () => {
  const out = (code: string, labels = ["queue", "dequeued"]) => keys(pr({ stage: "dequeued", labels, dequeue: dequeue(code) })).length;
  assert.equal(out("PR_MANUALLY_DEQUEUED"), 0);
  assert.equal(out("PR_DEQUEUED"), 0, "push novo: volta à fila quando o ci-pr ficar verde");
  assert.equal(out("PR_DEQUEUED", ["dequeued"]), 1);
  assert.equal(out("GITHUB_REBASE_MERGE_REFUSED"), 1);
});

test("prAlertText: traz o job, o comando do log e o próximo passo", () => {
  const text = (status: PullRequestStatus, takeover = false) => prAlertText(prAlerts(queueOf(status), NOW)[0]!, takeover);
  const ejected = text(pr({ stage: "dequeued", dequeue: dequeue("CHECKS_FAILED") }));
  assert.match(ejected, /tests \(2\).*gh run view --job 99 --log-failed/);
  assert.match(ejected, /scripts\/pr\/land/);
  assert.match(text(pr({ conflict: true })), /git rebase origin\/main/);
  assert.match(text(pr({ stage: "dequeued", labels: [], dequeue: dequeue("PR_DEQUEUED") })), /não recoloque/);
  assert.match(text(pr({ conflict: true }), true), /arquivada e você assume/);
});

test("comentário do Mergify: o job que falhou, com link, sem os que ele cancelou", () => {
  const url = "https://github.com/dboltbr/dbolt/actions/runs/53144638385/job/";
  const info = parseMergifyDequeueComment(
    `<!---
-*- Mergify Payload -*-
{"state": "dequeued", "left_at": "2027-01-01T13:32:41.900922+00:00", "dequeue_reason": {"code": "CHECKS_FAILED", "checks": ["ci-queue", "browser-tests (5)", "browser-tests (1)"]}}
-*- Mergify Payload End -*-
-->
<!-- mergify:report {"failing_checks": [{"name": "ci-queue", "result": "failure · Um job da fila falhou", "url": "https://github.com/dboltbr/dbolt/runs/1"}, {"name": "browser-tests (5)", "result": "failure", "url": "${url}52"}, {"name": "browser-tests (1)", "result": "cancelled", "url": "${url}86"}]} -->`,
  );
  assert.deepEqual(info?.failedChecks.map((check) => check.name), ["browser-tests (5)", "ci-queue"]);
  assert.match(prAlertText({ kind: "dequeued", key: "k", pr: pr({ stage: "dequeued", dequeue: info }) }), /browser-tests \(5\)\. Leia o log: `gh run view --job 52 --log-failed`/);
});

async function setup(agents: Record<string, Partial<AgentRecord>>, failures = 0, takeOverTimesOut = false) {
  const calls: string[] = [];
  const stateDir = await tempState();
  const attempt = (what: string) => {
    calls.push(what);
    if (failures-- > 0) throw new Error("daemon fora");
  };
  const records = Object.entries(agents).map(([id, extra]) => ({
    id, name: null, workspaceId: "wks", provider: "pi", thinking: null, labels: {}, status: "idle", updatedAt: minutesAgo(1), archivedAt: null, ...extra,
  }));
  const create = () =>
    createPrRecall({
      delivery: {
        send: async (target) => attempt(`send ${target.id}`),
        resolveRoot: async (target) => (target.id === "lane" ? { ...target, id: "dona" } : target),
        takeOver: async (target, number) => {
          attempt(`novo ${target.id} #${number}`);
          records.push({ ...records[0]!, id: "nova", archivedAt: null, labels: { "agent-recall/pr": String(number) } });
          if (takeOverTimesOut) throw new Error("prazo");
          return "nova";
        },
      },
      directory: { all: async () => records, get: async (id) => records.find((agent) => agent.id === id) ?? null },
      stateDir, host: HOST, clock: { now: () => NOW }, log: silent,
    });
  return { calls, create };
}

test("PR recall: uma chamada por falha, também depois de reiniciar; falha nova chama de novo", async () => {
  const { calls, create } = await setup({ dona: {} });
  const recall = create();
  await Promise.all([recall.handle(queueOf(pr({ conflict: true }))), recall.handle(queueOf(pr({ conflict: true })))]);
  await create().handle(queueOf(pr({ conflict: true })));
  assert.deepEqual(calls, ["send dona"]);
  await create().handle(queueOf(pr({ conflict: true, headSha: "bbb" })));
  assert.deepEqual(calls, ["send dona", "send dona"]);
});

test("PR recall: lane chama a sessão-mãe; PR de outro host ou sem sessão não chama ninguém", async () => {
  const { calls, create } = await setup({ dona: {}, lane: {} });
  const of = (host: string, id: string) => [{ harness: "paseo" as const, host, id }];
  await create().handle(queueOf(
    pr({ number: 1, conflict: true, sessions: of(HOST, "lane") }),
    pr({ number: 2, conflict: true, sessions: of("srv_Y", "outra") }),
    pr({ number: 3, conflict: true, sessions: undefined }),
  ));
  assert.deepEqual(calls, ["send dona"]);
});

test("PR recall: dona arquivada abre um agente, e a falha seguinte vai para ele", async () => {
  const { calls, create } = await setup({ dona: { archivedAt: minutesAgo(60) } });
  await create().handle(queueOf(pr({ conflict: true })));
  await create().handle(queueOf(pr({ conflict: true, headSha: "bbb" })));
  assert.deepEqual(calls, ["novo dona #10", "send nova"]);
});

test("PR recall: agente aberto depois do prazo não é aberto de novo", async () => {
  const { calls, create } = await setup({ dona: { archivedAt: minutesAgo(60) } }, 0, true);
  const recall = create();
  for (let i = 0; i < 3; i++) await recall.handle(queueOf(pr({ conflict: true })));
  assert.deepEqual(calls, ["novo dona #10", "send nova"]);
});

test("PR recall: entrega recusada tenta de novo, no máximo três vezes", async () => {
  const once = await setup({ dona: {} }, 1);
  const recall = once.create();
  for (let i = 0; i < 3; i++) await recall.handle(queueOf(pr({ conflict: true })));
  assert.equal(once.calls.length, 2, "a segunda entrou");
  const never = await setup({ dona: {} }, 99);
  const failing = never.create();
  for (let i = 0; i < 6; i++) await failing.handle(queueOf(pr({ conflict: true })));
  assert.equal(never.calls.length, 3);
});

test("takeOver: usa o workspace da dona se ainda existe; senão abre uma worktree do PR", async () => {
  const runs: string[] = [];
  const exec: Exec = async (_command, args) => {
    if (args[0] === "run") runs.push(args.join(" "));
    const out =
      args[0] === "inspect" ? { Mode: "default" }
      : args[0] === "workspace" ? [{ workspaceId: "wks_vivo", project: "dbolt", isolation: "local", cwd: "/repo" }]
      : { agentId: "novo" };
    return { code: 0, stdout: JSON.stringify(out), stderr: "" };
  };
  const row = (id: string, workspaceId: string): AgentRecord => ({
    id, name: null, workspaceId, provider: "pi/agw-claude/opus", thinking: "high", labels: {}, status: "idle", updatedAt: minutesAgo(1), archivedAt: minutesAgo(1),
  });
  const delivery = createDelivery(exec, await tempState(), HOST, createAgentDirectory(async () => [row("a", "wks_vivo"), row("b", "wks_arquivado")]));
  for (const id of ["a", "b"]) assert.equal(await delivery.takeOver({ harness: "paseo", host: HOST, id }, 10, "texto", "título"), "novo");
  assert.match(runs[0]!, /--workspace wks_vivo --title título --label agent-recall\/pr=10 --provider pi\/agw-claude\/opus --mode default --thinking high texto/);
  assert.match(runs[1]!, /--cwd \/repo --new-workspace worktree --worktree-mode checkout-pr --pr-number 10 --title título/);
});
