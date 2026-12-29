import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startPaseoRecall } from "./server/paseo.ts";
import { releaseRefresh, releaseSnapshot } from "./shared/rpc.ts";

export default function contribute(server: PluginServerContext) {
  const notifications = typeof server.notifications?.send === "function" ? server.notifications : undefined;
  const recall = startPaseoRecall({ notifications });
  const { release } = recall;
  // The daemon API exists only inside handlers and hooks: the first one hands it to the release
  // cards, which wait for it.
  server.handle(releaseSnapshot, (_input, { paseo }) => {
    release.attach(paseo);
    return release.view();
  });
  server.handle(releaseRefresh, (_input, { paseo }) => {
    release.attach(paseo);
    return release.refresh();
  });
  // The `release_status` tool rides only linked interactive opens: a session the snapshot ties
  // to a release/PR (or one labelled in), never every agent on the daemon. Background subagents
  // and history reads keep their own context clean either way.
  const offTool = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive") return;
    if (!request.capabilities.tools) return;
    if (request.capabilities.disabledTools.includes("release_status")) return;
    const linked =
      request.labels["agent-recall/release-status"] === "true" ||
      (await release.statusRelevant(request.agentId).catch(() => false));
    if (!linked) return;
    return { ...request, tools: [...request.tools, release.statusTool] };
  });
  const offStarted = server.on("agent.turn_started", ({ agent }, { paseo }) => {
    release.attach(paseo);
    release.noteAgent(agent.id, { title: agent.title, workspaceId: agent.workspaceId });
  });
  const offEnded = server.on("agent.turn_ended", ({ agent }, { paseo }) => {
    release.attach(paseo);
    release.noteAgent(agent.id, { title: agent.title, workspaceId: agent.workspaceId });
  });
  return async () => {
    offStarted();
    offEnded();
    offTool();
    await recall.stop();
  };
}
