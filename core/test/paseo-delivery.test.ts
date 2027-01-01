// The Paseo delivery's lease checks (server/paseo.ts): the root a lane stands in for, and whether
// an agent works, lanes included. The agents come from `paseo ls`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentDirectory, listAgents, type AgentRecord } from "../../server/agents.ts";
import { createDelivery } from "../../server/paseo.ts";
import type { Exec, ExecResult } from "../types.ts";
import { tempState } from "./fakes.ts";

const SERVER = "srv_here";

/** The rows `paseo ls --json` prints for `records`. */
const rows = (records: Record<string, Partial<AgentRecord>>) =>
  Object.entries(records).map(([id, record]) => ({
    id, name: null, workspaceId: null, provider: "pi", thinking: null, status: "idle", labels: {}, updatedAt: "2026-01-01T00:00:00.000Z", archivedAt: null, ...record,
  }));

const directoryOf = (records: Record<string, Partial<AgentRecord>>) => createAgentDirectory(async () => rows(records));

/** `paseo inspect` answers `inspect[id]`; anything else fails (lanes come from the records). */
function fakePaseo(inspect: Record<string, { Status: string; UpdatedAt: string }>) {
  const calls: string[] = [];
  const exec: Exec = async (command, args): Promise<ExecResult> => {
    calls.push([command, ...args].join(" "));
    if (args[0] === "inspect") return { code: 0, stdout: JSON.stringify(inspect[args[1]!] ?? {}), stderr: "" };
    return { code: 1, stdout: "", stderr: "?" };
  };
  return { exec, calls };
}

const ref = (id: string) => ({ harness: "paseo" as const, host: SERVER, id });
const parent = (id: string) => ({ "paseo.parent-agent-id": id });

test("Paseo resolveRoot: sobe pelos pais deste daemon; para no pai de outro servidor, sem registro ou arquivado", async () => {
  const directory = directoryOf({
    lane: { labels: { ...parent("mid"), "paseo.parent-server-id": SERVER } },
    mid: { labels: parent("root") },
    root: { labels: {} },
    remote_lane: { labels: { ...parent("root"), "paseo.parent-server-id": "srv_other" } },
    orphan_lane: { labels: parent("gone") },
    under_archived: { labels: parent("archived_mid") },
    archived_mid: { labels: parent("root"), archivedAt: "2026-11-01T00:00:00.000Z" },
  });
  const delivery = createDelivery(fakePaseo({}).exec, await tempState(), SERVER, directory);
  assert.deepEqual(await delivery.resolveRoot!(ref("lane")), ref("root"));
  assert.deepEqual(await delivery.resolveRoot!(ref("remote_lane")), ref("remote_lane"), "pai em outro daemon");
  assert.deepEqual(await delivery.resolveRoot!(ref("orphan_lane")), ref("orphan_lane"), "pai sem registro aqui");
  assert.deepEqual(await delivery.resolveRoot!(ref("under_archived")), ref("under_archived"), "pai arquivado não é chamável");
});

test("Paseo isWorking: em turno, ativo há menos de 10 min, ou com lane viva trabalhando abaixo; um só inspect", async () => {
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  const fresh = new Date().toISOString();
  const { exec, calls } = fakePaseo({
    busy: { Status: "running", UpdatedAt: old },
    recent: { Status: "idle", UpdatedAt: fresh },
    orchestrator: { Status: "idle", UpdatedAt: old },
    recent_lane: { Status: "idle", UpdatedAt: old },
    quiet: { Status: "idle", UpdatedAt: old },
    cyclic: { Status: "idle", UpdatedAt: old },
  });
  const directory = directoryOf({
    lane1: { labels: parent("orchestrator"), status: "idle", updatedAt: old },
    sub: { labels: parent("lane1"), status: "running", updatedAt: old },
    talker: { labels: parent("recent_lane"), status: "idle", updatedAt: fresh },
    // Archived while its record still says running: it works no more.
    zombie: { labels: parent("quiet"), status: "running", updatedAt: fresh, archivedAt: old },
    done: { labels: parent("quiet"), status: "closed", updatedAt: old },
    loop_a: { labels: parent("cyclic"), status: "idle", updatedAt: old },
    loop_b: { labels: parent("loop_a"), status: "idle", updatedAt: old },
    cyclic: { labels: parent("loop_b"), status: "idle", updatedAt: old },
  });
  const delivery = createDelivery(exec, await tempState(), SERVER, directory);
  assert.equal(await delivery.isWorking!(ref("busy")), true);
  assert.equal(await delivery.isWorking!(ref("recent")), true);
  assert.equal(await delivery.isWorking!(ref("orchestrator")), true, "a lane da lane roda");
  assert.equal(await delivery.isWorking!(ref("recent_lane")), true, "a lane mexeu há menos de 10 min");
  assert.equal(await delivery.isWorking!(ref("quiet")), false, "lane arquivada e lane fechada antiga não contam");
  assert.equal(await delivery.isWorking!(ref("cyclic")), false, "ciclo nos registros termina");
  assert.deepEqual(
    calls.map((call) => call.split(" ")[1]),
    ["inspect", "inspect", "inspect", "inspect", "inspect", "inspect"],
    "nenhuma chamada do CLI por lane",
  );
});

test("Paseo fallback: agente novo no workspace da original, com o mesmo modelo, modo e esforço", async () => {
  const calls: string[][] = [];
  const exec: Exec = async (_command, args) => {
    calls.push([...args]);
    return { code: 0, stdout: JSON.stringify(args[0] === "inspect" ? { Mode: "default" } : { agentId: "novo" }), stderr: "" };
  };
  const directory = directoryOf({ gone: { workspaceId: "wks_1", provider: "pi/agw-claude/opus", thinking: "high" } });
  const delivery = createDelivery(exec, await tempState(), SERVER, directory);
  assert.equal(await delivery.fallback(ref("gone"), "texto", "título", {} as never), "novo");
  const run = calls.find((args) => args[0] === "run")!.join(" ");
  assert.match(run, /--workspace wks_1 --title título --provider pi\/agw-claude\/opus --mode default --thinking high texto/);
  await assert.rejects(async () => delivery.fallback(ref("missing"), "texto", "título", {} as never), /sem registro de workspace/);
});

test("Paseo diretório: pede todos os agentes, uma leitura por rajada; falha não fica guardada", async () => {
  let now = 0;
  let fail = false;
  const calls: string[] = [];
  const directory = createAgentDirectory(
    () =>
      listAgents(async (args) => {
        calls.push(args.join(" "));
        if (fail) throw new Error("daemon fora");
        return JSON.stringify(rows({ a: { name: "-", thinking: "auto" }, b: { archivedAt: "2026-11-01T00:00:00.000Z" } }));
      }),
    () => now,
  );
  assert.deepEqual((await Promise.all([directory.get("a"), directory.get("b"), directory.get("c")])).map((agent) => agent?.id), ["a", "b", undefined]);
  assert.deepEqual(calls, ["ls --global --all --json"]);
  const unset = await directory.get("a");
  assert.deepEqual([unset?.name, unset?.thinking], [null, null], "`-` e `auto` do CLI são ausência");
  now = 2_000;
  fail = true;
  await assert.rejects(directory.all(), /daemon fora/);
  fail = false;
  assert.equal((await directory.all()).length, 2, "a falha não fica guardada");
});
