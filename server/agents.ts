// The daemon's agents, listed with the CLI. Paseo keeps them in its own database, so no file under
// `$PASEO_HOME` is read for them.

export interface AgentRecord {
  readonly id: string;
  readonly name: string | null;
  readonly workspaceId: string | null;
  /** `<provider>/<model>`, as `paseo run --provider` takes it. */
  readonly provider: string;
  readonly thinking: string | null;
  readonly labels: Readonly<Record<string, string>>;
  /** `running` while in a turn. */
  readonly status: string;
  readonly updatedAt: string;
  /** Set once archived: the agent cannot be called and works no more. */
  readonly archivedAt: string | null;
}

export interface AgentDirectory {
  all(): Promise<readonly AgentRecord[]>;
  get(id: string): Promise<AgentRecord | null>;
}

/** One poll asks about several agents in a row: they share one listing. */
const FRESH_MS = 2_000;

/** Every agent of the daemon, archived and background ones included. */
export async function listAgents(paseo: (args: readonly string[]) => Promise<string>): Promise<AgentRecord[]> {
  const rows = JSON.parse(await paseo(["ls", "--global", "--all", "--json"])) as AgentRecord[];
  // The CLI prints `-` for an untitled agent and `auto` for an unset thinking level.
  return rows.map((row) => ({ ...row, name: row.name === "-" ? null : row.name, thinking: row.thinking === "auto" ? null : row.thinking }));
}

export function createAgentDirectory(list: () => Promise<readonly AgentRecord[]>, now: () => number = Date.now): AgentDirectory {
  let held: { readonly at: number; readonly agents: Promise<readonly AgentRecord[]> } | null = null;
  function all(): Promise<readonly AgentRecord[]> {
    if (held && now() - held.at < FRESH_MS) return held.agents;
    const mine = { at: now(), agents: list() };
    held = mine;
    mine.agents.catch(() => {
      if (held === mine) held = null;
    });
    return mine.agents;
  }
  return {
    all,
    get: async (id) => (await all()).find((agent) => agent.id === id) ?? null,
  };
}
