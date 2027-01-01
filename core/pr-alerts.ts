// What the session that owns a pull request is woken for: a red `ci-pr`, a conflict, a dequeue it
// must act on. Green checks, comments and merges wake nobody. Pure: the locks that keep each alert
// single, and the delivery, live in the adapter (server/pr-recall.ts).
import { dequeueReasonSummary, primaryDequeueCheck, type MergeQueueSnapshot, type PullRequestStatus } from "./queue-status.ts";
import { CATCH_UP_MS } from "./route.ts";

export interface PrAlert {
  readonly kind: "ci" | "conflict" | "dequeued";
  readonly pr: PullRequestStatus;
  /** One per event: a new head, run attempt or dequeue is another alert. */
  readonly key: string;
}

/** Someone took the PR out on purpose. */
const DELIBERATE = new Set(["MANUAL", "PR_MANUALLY_DEQUEUED"]);
const CONFLICTS = new Set(["CONFLICTS", "PULL_REQUEST_UNMERGEABLE", "UNMERGEABLE", "GITHUB_REBASE_MERGE_REFUSED"]);

function recent(at: string | null | undefined, now: Date): boolean {
  const time = Date.parse(at ?? "");
  return Number.isFinite(time) && now.getTime() - time <= CATCH_UP_MS;
}

function needsOwner(pr: PullRequestStatus): boolean {
  const code = pr.dequeue?.reasonCode;
  if (!code || DELIBERATE.has(code)) return false;
  // Conditions unmet with the label still there: a push restarted `ci-pr`, and green requeues it.
  return code !== "PR_DEQUEUED" || !pr.labels.includes("queue");
}

/** The alert each open PR asks for now, at most one per PR. A PR outside the queue is parked: none. */
export function prAlerts(queue: MergeQueueSnapshot | null | undefined, now: Date): PrAlert[] {
  const alerts: PrAlert[] = [];
  for (const pr of queue?.prs ?? []) {
    if (pr.draft) continue;
    if (pr.stage === "dequeued" && needsOwner(pr) && recent(pr.dequeue?.leftAt ?? pr.updatedAt, now)) {
      alerts.push({ kind: "dequeued", pr, key: `dequeued-${pr.dequeue?.leftAt ?? pr.headSha}` });
    } else if (!pr.labels.includes("queue") || pr.stage === "checking") {
      continue;
    } else if (pr.conflict) {
      alerts.push({ kind: "conflict", pr, key: `conflict-${pr.headSha}` });
    } else if (pr.ciState === "failure" && recent(pr.runCompletedAt, now)) {
      alerts.push({ kind: "ci", pr, key: `ci-${pr.runUrl?.split("/").pop() ?? pr.headSha}-${pr.runAttempt ?? 1}` });
    }
  }
  return alerts;
}

const REBASE =
  "Rode `git fetch origin main && git rebase origin/main`, resolva cada conflito mantendo a intenção dos dois lados e refaça os checks das áreas tocadas.";

function logStep(name: string | null, url: string | null): string {
  const job = /\/job\/(\d+)/.exec(url ?? "")?.[1];
  const read = job ? `Leia o log: \`gh run view --job ${job} --log-failed\`.` : url ? `Leia o log: ${url}.` : "Ache o job que falhou e leia o log.";
  return `${name ? `Job que falhou: ${name}. ` : ""}${read}`;
}

function whatToDo({ kind, pr }: PrAlert): { readonly happened: string; readonly step: string } {
  if (kind === "conflict") return { happened: "está em conflito com a main e não vai entrar na fila", step: REBASE };
  if (kind === "ci") {
    const failed = pr.jobs.find((job) => job.state === "failure" && job.name !== "ci-pr") ?? pr.jobs.find((job) => job.state === "failure");
    return { happened: "falhou no ci-pr", step: `${logStep(failed?.name ?? pr.failedJob, failed?.url ?? pr.runUrl)} Corrija a causa na branch.` };
  }
  const code = pr.dequeue?.reasonCode ?? "";
  const happened = `saiu da fila de merge (${dequeueReasonSummary(pr.dequeue)})`;
  if (CONFLICTS.has(code)) return { happened, step: REBASE };
  if (code === "PR_DEQUEUED") {
    return {
      happened: "saiu da fila de merge porque a label queue foi removida",
      step: "Leia o último comentário do PR. Se a nota de publicação foi recusada, corrija com `scripts/pr/land --note`. Se uma pessoa tirou a label, não recoloque: encerre o turno.",
    };
  }
  const check = primaryDequeueCheck(pr.dequeue);
  return {
    happened,
    step: `${logStep(check?.name ?? null, check?.url ?? pr.dequeue?.runUrl ?? null)} O lote testa vários PRs juntos: se a causa é deste PR, corrija na branch; se o log mostra que não é, não mude nada.`,
  };
}

/** The prompt. `takeover`: a new agent, since the owner was archived. */
export function prAlertText(alert: PrAlert, takeover = false): string {
  const { pr } = alert;
  const { happened, step } = whatToDo(alert);
  const who = takeover
    ? "A sessão que publicou este PR foi arquivada e você assume no lugar dela. Antes de mexer, leia a descrição, os commits e o diff do PR."
    : "Você é a sessão dona deste PR.";
  return [
    `O PR #${pr.number} (${pr.title}) ${happened}.`,
    `${pr.url} · branch ${pr.branch}`,
    "",
    `${who} ${step}`,
    "Depois rode `scripts/pr/land` de novo e encerre o turno, sem acompanhar o PR: se ele falhar outra vez, você é chamada.",
  ].join("\n");
}
