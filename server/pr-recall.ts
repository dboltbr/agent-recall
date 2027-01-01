// Wakes the Paseo session that owns a pull request when it must act (core/pr-alerts.ts). An archived
// owner is replaced by a new agent, labelled with the PR: later alerts go to it, and a launch that
// timed out after opening it is not repeated.
import type { AgentDirectory } from "./agents.ts";
import type { Delivery } from "./core/deliver.ts";
import { acquireLock, releaseLock } from "./core/host.ts";
import { describe } from "./core/poll.ts";
import { prAlerts, prAlertText, type PrAlert } from "./core/pr-alerts.ts";
import type { MergeQueueSnapshot } from "./core/queue-status.ts";
import type { Clock, Logger, SessionRef } from "./core/types.ts";

export interface PrDelivery {
  readonly send: (target: SessionRef, text: string) => Promise<void>;
  readonly resolveRoot: (target: SessionRef) => Promise<SessionRef>;
  /** A new agent for `pr`, configured as the archived `target`. Returns its id. */
  readonly takeOver: (target: SessionRef, pr: number, text: string, title: string) => Promise<string>;
}

export interface PrRecallOptions {
  readonly delivery: PrDelivery;
  readonly directory: AgentDirectory;
  readonly stateDir: string;
  readonly host: string;
  readonly clock: Clock;
  readonly log: Logger;
}

/** On a replacement agent: the number of the PR it took over. */
export const PR_LABEL = "agent-recall/pr";
/** A delivery that keeps failing is given up after this many tries. */
const MAX_TRIES = 3;

export function createPrRecall(options: PrRecallOptions) {
  const { delivery, directory, stateDir, host, clock, log } = options;
  const tries = new Map<string, number>();
  let running: Promise<void> = Promise.resolve();

  /** The live agent that answers for the PR, or null when it takes a new one. */
  async function liveOwner(pr: number, root: SessionRef): Promise<SessionRef | null> {
    const live = (await directory.all()).filter((agent) => !agent.archivedAt);
    const owner = live.find((agent) => agent.id === root.id) ?? live.find((agent) => agent.labels[PR_LABEL] === String(pr));
    return owner ? { harness: "paseo", host, id: owner.id } : null;
  }

  async function wake(alert: PrAlert, author: SessionRef): Promise<void> {
    const release = `pr-${alert.pr.number}`;
    if (!(await acquireLock(stateDir, release, alert.key))) return;
    const name = `PR #${alert.pr.number} (${alert.key})`;
    try {
      const root = await delivery.resolveRoot(author);
      const owner = await liveOwner(alert.pr.number, root);
      let id: string;
      if (owner) {
        await delivery.send(owner, prAlertText(alert));
        id = owner.id;
      } else {
        id = await delivery.takeOver(root, alert.pr.number, prAlertText(alert, true), `PR #${alert.pr.number}: ${alert.pr.title}`);
      }
      log.info(`${name}: ${owner ? "dona chamada" : "agente novo"} ${id}`);
    } catch (error) {
      const tried = (tries.get(name) ?? 0) + 1;
      tries.set(name, tried);
      if (tried >= MAX_TRIES) {
        log.error(`${name}: ninguém foi chamado, desisto após ${tried} tentativas: ${describe(error)}`);
        return;
      }
      log.warn(`${name}: tentativa ${tried} falhou: ${describe(error)}`);
      await releaseLock(stateDir, release, alert.key);
    }
  }

  async function run(queue: MergeQueueSnapshot | undefined): Promise<void> {
    for (const alert of prAlerts(queue, clock.now())) {
      const author = alert.pr.sessions?.find((session) => session.harness === "paseo" && session.host === host);
      if (author) await wake(alert, author);
    }
  }

  return {
    /** Calls what the queue asks for, one pass at a time. */
    handle(queue: MergeQueueSnapshot | undefined): Promise<void> {
      running = running.then(() => run(queue)).catch((error) => log.error(`PRs: ${describe(error)}`));
      return running;
    },
  };
}
