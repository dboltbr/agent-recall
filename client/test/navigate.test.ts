import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRelease } from "../../shared/release-status.ts";
import type { ReleaseView } from "../../shared/rpc.ts";
import { NOW } from "../../core/test/fakes.ts";
import { released, minutesAgo, run } from "../../core/test/releases.ts";
import type { Note } from "../../shared/types.ts";
import { agentTarget, hopToAgent, localAgent, prAgentInfo, RELEASES_SCREEN, sessionsOfAgent, takeHop, watchLinks } from "../navigate.ts";

const HOST = "srv_X";
/** Hosts the app has online: `srv_other` is reachable, `srv_unknown` is not. */
const HOSTS: ReadonlySet<string> = new Set([HOST, "srv_other"]);

function redRelease() {
  return buildRelease({
    run: run({
      run_number: 190,
      status: "completed",
      conclusion: "failure",
      head_commit: { message: "fix: x\n\nAgent-Session: paseo/srv_X/agent-pusher\n" },
    }),
    ...released("failure"),
    note: { release: "release-190", updatedAt: minutesAgo(1), owner: { harness: "paseo", host: HOST, id: "agent-gone" } } satisfies Note,
    commits: null,
    handoffs: [
      { role: "notified", session: { harness: "paseo", host: HOST, id: "agent-notified" }, at: minutesAgo(3) },
      { role: "notified", session: { harness: "opencode", host: "archdev", id: "ses_fix" }, at: minutesAgo(2) },
      { role: "owner", session: { harness: "paseo", host: "srv_other", id: "agent-elsewhere" }, at: minutesAgo(1) },
    ],
    now: NOW,
  });
}

function viewOf(agents: string[], openCode: Record<string, string> = {}): ReleaseView {
  return {
    host: HOST,
    snapshot: null,
    agents: agents.map((id) => ({ id, title: id === "agent-pusher" ? "Aviso" : null, workspaceId: "w", openCodeSession: openCode[id] ?? null })),
  };
}

test("watchLinks: agentes locais existentes + agentes Paseo de outro host com serverId; o agente do cartão conta como existente", () => {
  const release = redRelease();
  assert.deepEqual(watchLinks(viewOf(["agent-pusher", "agent-notified"]), release, HOSTS), [
    { agentId: "agent-pusher", label: "push · “Aviso”" },
    { agentId: "agent-notified", label: "avisada · agente agent-no" },
    { agentId: "agent-elsewhere", serverId: "srv_other", label: "dona · agente agent-el" },
  ]);
  assert.deepEqual(
    watchLinks(null, release, HOSTS, ["agent-pusher"]).map((link) => link.agentId),
    ["agent-pusher"],
    "sem view: só o agente conhecido",
  );
  assert.equal(agentTarget(viewOf(["agent-pusher"]), { harness: "paseo", host: HOST, id: "agent-gone" }, HOSTS), null);
  assert.deepEqual(agentTarget(viewOf(["agent-pusher"]), { harness: "paseo", host: "srv_other", id: "agent-elsewhere" }, HOSTS), {
    agentId: "agent-elsewhere",
    serverId: "srv_other",
  });
});

test("watchLinks: sessão OpenCode que um agente Paseo deste daemon roda vira link para o agente", () => {
  const release = redRelease();
  const view = viewOf(["agent-pusher", "agent-oc"], { "agent-oc": "ses_fix" });
  assert.deepEqual(
    watchLinks(view, release, HOSTS).map((link) => ({ agentId: link.agentId, ...(link.serverId ? { serverId: link.serverId } : {}) })),
    [{ agentId: "agent-pusher" }, { agentId: "agent-oc" }, { agentId: "agent-elsewhere", serverId: "srv_other" }],
  );
  assert.equal(localAgent(view, { harness: "opencode", host: "archdev", id: "ses_fix" }), "agent-oc");
  assert.equal(localAgent(viewOf(["agent-oc"]), { harness: "opencode", host: "archdev", id: "ses_fix" }), null, "sem agente que rode a sessão, sem link");
});

test("sessionsOfAgent: o agente vale pelo ref paseo e pela sessão OpenCode que roda", () => {
  const release = buildRelease({
    run: run({ run_number: 191, head_commit: { message: "fix: y\n\nAgent-Session: opencode/felipe-win/ses_oc\n" } }),
    ...released("success"),
    note: null,
    commits: null,
    handoffs: [],
    now: NOW,
  });
  const view = { ...viewOf(["agent-oc"], { "agent-oc": "ses_oc" }), snapshot: { releases: [release] } as unknown as ReleaseView["snapshot"] };
  assert.deepEqual(sessionsOfAgent(view, "agent-oc"), [
    { harness: "paseo", host: HOST, id: "agent-oc" },
    { harness: "opencode", host: "felipe-win", id: "ses_oc" },
  ]);
  assert.equal(watchLinks(view, release, HOSTS)[0]?.agentId, "agent-oc");
});

test("salto pela tela: abre uma vez por nonce, preserva serverId de outro host e ignora salto velho", () => {
  const opened: unknown[] = [];
  hopToAgent((input) => opened.push(input), { agentId: "agent-1" });
  const input = opened[0] as { screenId: string; params: Record<string, string> };
  assert.equal(input.screenId, RELEASES_SCREEN);
  assert.equal(input.params["open"], "agent-1");
  assert.equal(input.params["host"], undefined);
  const now = Number(input.params["nonce"]);
  assert.deepEqual(takeHop(input.params, now + 1000), { agentId: "agent-1" });
  assert.equal(takeHop(input.params, now + 1000), null, "mesmo nonce não abre de novo");
  assert.equal(takeHop({ open: "agent-2", nonce: String(now - 60_000) }, now), null, "salto de 1 min atrás é recarga");
  assert.equal(takeHop({}, now), null);

  hopToAgent((input2) => opened.push(input2), { agentId: "agent-remote", serverId: "srv_other" });
  const remote = opened[1] as { screenId: string; params: Record<string, string> };
  assert.equal(remote.params["open"], "agent-remote");
  assert.equal(remote.params["host"], "srv_other");
  assert.deepEqual(takeHop(remote.params, Number(remote.params["nonce"]) + 500), {
    agentId: "agent-remote",
    serverId: "srv_other",
  });
});

test("prAgentInfo: resolve agente Paseo local, remoto, OpenCode em agente local e fallback mudo", () => {
  const view = viewOf(["agent-pusher", "agent-oc"], { "agent-oc": "ses_fix" });
  assert.equal(prAgentInfo(view, { sessions: undefined }, HOSTS), null);
  assert.deepEqual(
    prAgentInfo(view, { sessions: [{ harness: "paseo", host: HOST, id: "agent-pusher" }] }, HOSTS),
    { label: "Paseo “Aviso”", target: { agentId: "agent-pusher" } },
  );
  assert.deepEqual(
    prAgentInfo(view, { sessions: [{ harness: "paseo", host: "srv_other", id: "agent-elsewhere" }] }, HOSTS),
    { label: "Paseo agent-el", target: { agentId: "agent-elsewhere", serverId: "srv_other" } },
  );
  assert.deepEqual(
    prAgentInfo(view, { sessions: [{ harness: "opencode", host: "archdev", id: "ses_fix" }] }, HOSTS),
    { label: "OpenCode · archdev", target: { agentId: "agent-oc" } },
  );
  assert.deepEqual(
    prAgentInfo(view, { sessions: [{ harness: "claude", host: "mac", id: "ses_claude" }] }, HOSTS),
    { label: "Claude Code · mac", target: null },
  );
});

test("agente Paseo em host que o app não tem online: rótulo sem link, nunca serverId inalcançável", () => {
  const view = viewOf(["agent-pusher"]);
  const remote = { harness: "paseo", host: "srv_unknown", id: "95331e71-agent" } as const;
  assert.equal(agentTarget(view, remote, HOSTS), null, "host não configurado");
  assert.equal(agentTarget(view, { ...remote, host: "srv_other" }, new Set([HOST])), null, "host configurado mas offline");
  assert.deepEqual(prAgentInfo(view, { sessions: [remote] }, HOSTS), { label: "Paseo 95331e71", target: null });
  assert.deepEqual(
    prAgentInfo(view, { sessions: [remote, { harness: "paseo", host: "srv_other", id: "agent-elsewhere" }] }, HOSTS),
    { label: "Paseo agent-el", target: { agentId: "agent-elsewhere", serverId: "srv_other" } },
    "prefere a sessão que o app consegue abrir",
  );
  assert.deepEqual(
    watchLinks(view, redRelease(), new Set([HOST])).map((link) => link.agentId),
    ["agent-pusher"],
    "dona em srv_other some quando o host não está online",
  );
});
