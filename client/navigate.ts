// Opening a Paseo agent from the pill popovers. Only screens get `navigation.openAgent`;
// button popovers have none, so they hop through the (invisible) hop screen with
// `?open=<agent>&nonce=<ms>`, and it opens the agent once per nonce.
import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";
import type { PullRequestStatus } from "../shared/queue-status.ts";
import { watchSessionLabel, watchSessions } from "../shared/release-copy.ts";
import type { Release, Session } from "../shared/release-status.ts";
import type { ReleaseView } from "../shared/rpc.ts";
import { agentTitle } from "./data.ts";
import type { ReachableHosts } from "./hosts.ts";

export const RELEASES_SCREEN = "releases";
/** A hop older than this is a reload or a history entry, not a click. */
const HOP_TTL_MS = 30_000;

export interface AgentTarget {
  readonly agentId: string;
  readonly serverId?: string;
}

export type OpenAgent = (target: AgentTarget) => void;
type OpenScreen = (input: PluginOpenScreenInput) => void;

export interface WatchLink {
  readonly agentId: string;
  readonly serverId?: string;
  readonly label: string;
}

export interface PrAgentLink {
  readonly label: string;
  readonly target: AgentTarget | null;
}

/**
 * Author agent of a PR from its head commit's `Agent-Session` trailer(s), matching `PusherLine`'s
 * label format and resolving a clickable target whenever Paseo can open that session.
 */
export function prAgentInfo(
  view: ReleaseView | null,
  pr: Pick<PullRequestStatus, "sessions">,
  hosts: ReachableHosts,
): PrAgentLink | null {
  const sessions = pr.sessions;
  if (!sessions?.length) return null;
  let chosen = sessions[0]!;
  let target = agentTarget(view, chosen, hosts);
  if (!target) {
    for (let index = 1; index < sessions.length; index++) {
      const candidate = sessions[index]!;
      const resolved = agentTarget(view, candidate, hosts);
      if (resolved) {
        chosen = candidate;
        target = resolved;
        break;
      }
    }
  }
  const title = target && !target.serverId ? agentTitle(view, target.agentId) : null;
  const harness = chosen.harness === "claude" ? "Claude Code" : "OpenCode";
  const label =
    chosen.harness === "paseo"
      ? title
        ? `Paseo “${title}”`
        : `Paseo ${chosen.id.slice(0, 8)}`
      : title
        ? `${harness} “${title}”`
        : `${harness} · ${chosen.host}`;
  return { label, target };
}

/**
 * Vigia links the app can open: local Paseo agents that exist, Paseo agents on other reachable hosts
 * (`serverId: session.host`), and OpenCode sessions run by a local Paseo agent. `known` adds
 * local agents that exist for sure, such as the agent a timeline card lives in.
 */
export function watchLinks(
  view: ReleaseView | null,
  release: Release,
  hosts: ReachableHosts,
  known: readonly string[] = [],
): WatchLink[] {
  const links: WatchLink[] = [];
  for (const entry of watchSessions(release)) {
    const target = agentTarget(view, entry.session, hosts, known);
    if (!target || links.some((link) => link.agentId === target.agentId && link.serverId === target.serverId)) continue;
    const title = target.serverId ? null : agentTitle(view, target.agentId);
    links.push({
      agentId: target.agentId,
      ...(target.serverId ? { serverId: target.serverId } : {}),
      label: watchSessionLabel(entry, title),
    });
  }
  return links;
}

/** Only incident handoff links (`owner`, `notified`, `blocked`) — avoids repeating the pusher shown in the header. */
export function incidentLinks(
  view: ReleaseView | null,
  release: Release,
  hosts: ReachableHosts,
  known: readonly string[] = [],
): WatchLink[] {
  const links: WatchLink[] = [];
  for (const entry of watchSessions(release)) {
    if (!entry.kinds.some((kind) => kind !== "push")) continue;
    const target = agentTarget(view, entry.session, hosts, known);
    if (!target || links.some((link) => link.agentId === target.agentId && link.serverId === target.serverId)) continue;
    const title = target.serverId ? null : agentTitle(view, target.agentId);
    links.push({
      agentId: target.agentId,
      ...(target.serverId ? { serverId: target.serverId } : {}),
      label: watchSessionLabel(entry, title),
    });
  }
  return links;
}

/**
 * Navigation target for a session, or null when the app cannot open it:
 * - local Paseo agent that exists on this daemon (or is in `known`),
 * - remote Paseo agent on another host this app has online in `hosts` (passes `serverId` so the
 *   Paseo client routes to it); a host the app does not have would hang on "Connecting to srv_…",
 * - local Paseo agent running the OpenCode session.
 */
export function agentTarget(
  view: ReleaseView | null,
  session: Session,
  hosts: ReachableHosts,
  known: readonly string[] = [],
): AgentTarget | null {
  if (session.harness === "opencode") {
    const id = view?.agents.find((agent) => agent.openCodeSession === session.id)?.id ?? null;
    return id ? { agentId: id } : null;
  }
  if (session.harness !== "paseo") return null;
  if (known.includes(session.id)) return { agentId: session.id };
  if (!view?.host) return null;
  if (session.host === view.host) {
    return view.agents.some((agent) => agent.id === session.id) ? { agentId: session.id } : null;
  }
  return session.host && hosts.has(session.host) ? { agentId: session.id, serverId: session.host } : null;
}

/**
 * The Paseo agent of this daemon behind `session`, or null: a `paseo/<host>/…` agent of this host,
 * or the agent on the OpenCode provider running the `opencode/…/<ses_…>` session.
 */
export function localAgent(view: ReleaseView | null, session: Session, known: readonly string[] = []): string | null {
  if (session.harness === "opencode") return view?.agents.find((agent) => agent.openCodeSession === session.id)?.id ?? null;
  if (session.harness !== "paseo") return null;
  const local = !!view?.host && session.host === view.host && view.agents.some((agent) => agent.id === session.id);
  return local || known.includes(session.id) ? session.id : null;
}

/** Sessions that mean `agentId` in the snapshot: its `paseo/<host>/…` ref and the OpenCode session it runs. */
export function sessionsOfAgent(view: ReleaseView, agentId: string): Session[] {
  const refs: Session[] = view.host ? [{ harness: "paseo", host: view.host, id: agentId }] : [];
  const openCode = view.agents.find((agent) => agent.id === agentId)?.openCodeSession;
  if (!openCode) return refs;
  for (const release of view.snapshot?.releases ?? []) {
    const session = release.sessions.find((known) => known.harness === "opencode" && known.id === openCode);
    if (session && !refs.some((known) => known.harness === session.harness && known.host === session.host)) refs.push(session);
  }
  for (const pr of view.snapshot?.queue?.prs ?? []) {
    const session = pr.sessions?.find((known) => known.harness === "opencode" && known.id === openCode);
    if (session && !refs.some((known) => known.harness === session.harness && known.host === session.host)) refs.push(session);
  }
  return refs;
}

let lastNonce = 0;

/** Opens `target` through the Releases screen (for surfaces without `navigation`). */
export function hopToAgent(openScreen: OpenScreen, target: AgentTarget): void {
  lastNonce = Math.max(Date.now(), lastNonce + 1);
  const params: Record<string, string> = { open: target.agentId, nonce: String(lastNonce) };
  if (target.serverId) params["host"] = target.serverId;
  openScreen({ screenId: RELEASES_SCREEN, params });
}

const consumed = new Set<string>();

/** The agent target a fresh hop asks the screen to open, once per nonce; null otherwise. */
export function takeHop(params: Readonly<Record<string, string>>, now = Date.now()): AgentTarget | null {
  const agentId = params["open"];
  const nonce = params["nonce"];
  if (!agentId || !nonce || consumed.has(nonce)) return null;
  consumed.add(nonce);
  const at = Number(nonce);
  if (!Number.isFinite(at) || now - at > HOP_TTL_MS) return null;
  const serverId = params["host"]?.trim() || undefined;
  return serverId ? { agentId, serverId } : { agentId };
}

let clientOpenScreen: OpenScreen | null = null;

/** The client's `openScreen`, for the historical timeline cards (their props carry no navigation). */
export function setClientOpenScreen(openScreen: OpenScreen): () => void {
  clientOpenScreen = openScreen;
  return () => {
    if (clientOpenScreen === openScreen) clientOpenScreen = null;
  };
}

export function clientHop(): OpenAgent | null {
  const openScreen = clientOpenScreen;
  return openScreen ? (target) => hopToAgent(openScreen, target) : null;
}

