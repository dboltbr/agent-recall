import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startPaseoRecall } from "./server/paseo.ts";
import { releaseRefresh, releaseSnapshot } from "./shared/rpc.ts";

export default function contribute(server: PluginServerContext) {
  const notifications = typeof server.notifications?.send === "function" ? server.notifications : undefined;
  const recall = startPaseoRecall({ notifications });
  const { release } = recall;
  server.handle(releaseSnapshot, () => release.view());
  server.handle(releaseRefresh, () => release.refresh());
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
  const offStarted = server.on("agent.turn_started", ({ agent }) => {
    release.noteAgent(agent.id, { title: agent.title, workspaceId: agent.workspaceId });
  });
  const offEnded = server.on("agent.turn_ended", ({ agent }) => {
    release.noteAgent(agent.id, { title: agent.title, workspaceId: agent.workspaceId });
  });
  return async () => {
    offStarted();
    offEnded();
    offTool();
    await recall.stop();
  };
}
