// Release status in the Paseo daemon: the tracker the watcher ticks (one poller), the view the
// RPCs serve, and the timeline cards appended to the agent that pushed. The daemon API (`paseo`)
// only exists inside handler and hook calls, so the plugin entry hands it over with `attach`.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineAgentTool, type AgentToolDefinition, type PluginHandlerContext, type PluginNotificationSendInput, type PluginNotifications } from "@getpaseo/plugin/server";
import { z } from "zod";
import { readHandoffs } from "./core/host.ts";
import { noticeKey, noticeText, releaseNotices, type ReleaseNotice } from "./core/notifications.ts";
import { createCardPublisher, pusherAgent, type CardAppend, type CardPublisher, type CardStore } from "./core/release-cards.ts";
import { createReleaseSource, createReleaseTracker, type ReleaseTracker } from "./core/release-fetch.ts";
import { formatSnapshotStatus, snapshotSessions } from "./core/status-text.ts";
import type { ReleaseSnapshot, Session } from "./core/release-status.ts";
import { describe } from "./core/poll.ts";
import type { Clock, Fetch, Logger } from "./core/types.ts";
import type { AgentInfo, ReleaseView } from "../shared/rpc.ts";

type PaseoApi = PluginHandlerContext["paseo"];

/** A missing agent record is looked up again after this long (the agent may be new). */
const MISS_RETRY_MS = 5 * 60 * 1000;

export interface AgentDirectoryEntry {
  readonly title: string | null;
  readonly workspaceId: string | null;
}

export interface ReleaseServiceOptions {
  readonly fetch: Fetch;
  readonly clock: Clock;
  readonly log: Logger;
  readonly stateDir: string;
  /** The daemon's record of one agent, or null. */
  readonly agent: (id: string) => Promise<AgentDirectoryEntry | null>;
  /** The id of the agent of this daemon running the OpenCode session `sessionId`, or null. */
  readonly agentOfSession: (sessionId: string) => Promise<string | null>;
  /** Host push notifications (absent on daemons without them): bad releases and dequeued PRs. */
  readonly notifications?: PluginNotifications;
}

export interface ReleaseService {
  readonly tracker: ReleaseTracker;
  /** The daemon's server id, once read: local agents are `paseo/<host>/…`. */
  setHost(host: string): void;
  /** Hands over the daemon API; the first one publishes the cards waiting for it. */
  attach(paseo: PaseoApi): void;
  /** Fresh title from a lifecycle hook (cheaper than re-reading the record). */
  noteAgent(id: string, entry: AgentDirectoryEntry): void;
  view(): Promise<ReleaseView>;
  refresh(): Promise<{ refreshed: boolean; view: ReleaseView }>;
  /** The tracker's current snapshot (the agent tool reads it). */
  snapshot(): ReleaseSnapshot | null;
  /** True when the snapshot already ties an agent of this daemon to a release or a queue PR. */
  statusRelevant(agentId: string): Promise<boolean>;
  /** The `release_status` agent tool, attached by `agent.open.before` to linked sessions only. */
  readonly statusTool: AgentToolDefinition;
}

function fileStore(path: string): CardStore {
  return {
    async load() {
      const raw = await readFile(path, "utf8").catch(() => null);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
    },
    async save(fingerprints) {
      await mkdir(join(path, ".."), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(fingerprints)}\n`, "utf8");
      await rename(tmp, path);
    },
  };
}

export function createReleaseService(options: ReleaseServiceOptions): ReleaseService {
  const { log, clock } = options;
  let host: string | null = null;
  let paseo: PaseoApi | null = null;
  let publisher: CardPublisher | null = null;
  const directory = new Map<string, { entry: AgentDirectoryEntry | null; at: number }>();
  const sessions = new Map<string, { agentId: string | null; at: number }>();
  const store = fileStore(join(options.stateDir, "release-cards.json"));

  async function lookup(id: string): Promise<AgentDirectoryEntry | null> {
    const known = directory.get(id);
    const now = clock.now().getTime();
    if (known && (known.entry || now - known.at < MISS_RETRY_MS)) return known.entry;
    const entry = await options.agent(id).catch((error) => {
      log.warn(`registro do agente ${id}: ${describe(error)}`);
      return null;
    });
    directory.set(id, { entry, at: now });
    return entry;
  }

  /** A Paseo agent on the OpenCode provider whose commit carries `opencode/<instance>/<ses_…>`. */
  async function resolve(session: Session): Promise<string | null> {
    if (session.harness !== "opencode") return null;
    const known = sessions.get(session.id);
    const now = clock.now().getTime();
    if (known && (known.agentId || now - known.at < MISS_RETRY_MS)) return known.agentId;
    const agentId = await options.agentOfSession(session.id).catch((error) => {
      log.warn(`agente da sessão ${session.id}: ${describe(error)}`);
      return null;
    });
    sessions.set(session.id, { agentId, at: now });
    return agentId;
  }

  const append: CardAppend = async (agentId, item) => {
    await paseo!.agents.ref(agentId).timeline.append(item);
  };

  const snapshotPath = join(options.stateDir, "snapshot.json");

  async function saveSnapshot(snapshot: ReleaseSnapshot | null): Promise<void> {
    if (!snapshot) return;
    try {
      await mkdir(options.stateDir, { recursive: true });
      const tmp = `${snapshotPath}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(snapshot)}\n`, "utf8");
      await rename(tmp, snapshotPath);
    } catch (error) {
      log.warn(`snapshot.json: ${describe(error)}`);
    }
  }

  /** The local agent a notice opens on tap: the release pusher, or a PR's author session. */
  async function noticeAgent(notice: ReleaseNotice): Promise<string | null> {
    if (notice.kind === "release") {
      return notice.release.pusher ? pusherAgent(notice.release.pusher, "paseo", host ?? "", resolve) : null;
    }
    for (const session of notice.pr.sessions ?? []) {
      const agentId = await pusherAgent(session, "paseo", host ?? "", resolve);
      if (agentId) return agentId;
    }
    return null;
  }

  async function notifyNotices(snapshot: ReleaseSnapshot, previous: ReleaseSnapshot | null): Promise<void> {
    const notifications = options.notifications;
    if (!notifications) return;
    for (const notice of releaseNotices(previous, snapshot)) {
      const agentId = await noticeAgent(notice).catch(() => null);
      const { title, body } = noticeText(notice);
      const input: PluginNotificationSendInput = {
        title,
        body,
        key: noticeKey(notice),
        // "releases" is RELEASES_SCREEN (client/navigate.ts); the server bundle cannot import client/.
        open: agentId ? { type: "agent", agentId } : { type: "screen", screenId: "releases" },
      };
      try {
        const result = await notifications.send(input);
        if (result.status === "sent") log.info(`notificação: ${title}`);
        else if (result.status !== "suppressed") log.warn(`notificação ${title}: ${result.status}`);
      } catch (error) {
        log.warn(`notificação ${title}: ${describe(error)}`);
      }
    }
  }

  async function publish(snapshot: ReleaseSnapshot | null, previous: ReleaseSnapshot | null = null): Promise<void> {
    void saveSnapshot(snapshot);
    if (!snapshot || !publisher) return;
    try {
      const count = await publisher.publish(snapshot, paseo ? append : null);
      if (count) log.info(`release: ${count} cartão(ões) na timeline`);
    } catch (error) {
      log.warn(`cartões: ${describe(error)}`);
    }
    await notifyNotices(snapshot, previous).catch((error) => log.warn(`notificações: ${describe(error)}`));
  }

  const source = createReleaseSource({
    fetch: options.fetch,
    clock,
    log,
    handoffs: (release) => readHandoffs(options.stateDir, release),
  });
  const tracker = createReleaseTracker({ source, clock, log, onSnapshot: (next, previous) => publish(next, previous) });

  const statusTool = defineAgentTool({
    name: "release_status",
    title: "Status da release/fila",
    description:
      "Status das releases do dboltbr/dbolt e da fila de merge (snapshot atual). prNumber/releaseNumber opcionais para detalhe; sem argumentos, panorama.",
    input: z.object({
      prNumber: z.number().int().positive().optional().describe("PR aberta na fila/CI, ex. 5298"),
      releaseNumber: z.number().int().positive().optional().describe("Release pelo número, ex. 768"),
    }),
    execute: ({ prNumber, releaseNumber }) => ({
      text: formatSnapshotStatus(tracker.current(), { prNumber, releaseNumber }, clock.now()),
    }),
  });

  async function view(): Promise<ReleaseView> {
    const snapshot = tracker.current();
    const ids = new Map<string, string | null>();
    const openCode = new Map<string, Session>();
    for (const release of snapshot?.releases ?? []) {
      for (const session of [...release.sessions, ...release.handoffs.map((handoff) => handoff.session)]) {
        if (session.harness === "paseo" && session.host === host) ids.set(session.id, ids.get(session.id) ?? null);
        if (session.harness === "opencode") openCode.set(session.id, session);
      }
    }
    for (const pr of snapshot?.queue?.prs ?? []) {
      for (const session of pr.sessions ?? []) {
        if (session.harness === "paseo" && session.host === host) ids.set(session.id, ids.get(session.id) ?? null);
        if (session.harness === "opencode") openCode.set(session.id, session);
      }
    }
    for (const session of openCode.values()) {
      const agentId = await resolve(session);
      if (agentId) ids.set(agentId, session.id);
    }
    // Only agents this daemon knows: the client links exactly the ids listed here.
    const found = await Promise.all(
      [...ids].map(async ([id, openCodeSession]): Promise<AgentInfo | null> => {
        const entry = await lookup(id);
        return entry ? { id, title: entry.title, workspaceId: entry.workspaceId, openCodeSession } : null;
      }),
    );
    const agents = found.filter((agent): agent is AgentInfo => agent !== null);
    return { host, snapshot, agents };
  }

  return {
    tracker,
    setHost(next) {
      host = next;
      publisher = createCardPublisher({
        harness: "paseo",
        host: next,
        store,
        log,
        now: () => clock.now(),
        title: async (id) => (await lookup(id))?.title ?? null,
        resolve,
      });
      void publish(tracker.current());
    },
    attach(next) {
      if (paseo) return;
      paseo = next;
      void publish(tracker.current());
    },
    noteAgent(id, entry) {
      directory.set(id, { entry, at: clock.now().getTime() });
    },
    view,
    snapshot: () => tracker.current(),
    async statusRelevant(agentId) {
      const snapshot = tracker.current();
      if (!snapshot) return false;
      for (const session of snapshotSessions(snapshot)) {
        if (session.harness === "paseo" && session.id === agentId) return true;
        if (session.harness === "opencode" && (await resolve(session).catch(() => null)) === agentId) return true;
      }
      return false;
    },
    statusTool,
    async refresh() {
      const refreshed = await tracker.refresh();
      return { refreshed, view: await view() };
    },
  };
}
