import type { PluginServerContext } from "@getpaseo/plugin/server";
import { startPaseoRecall } from "./server/paseo.ts";
import { releaseRefresh, releaseSnapshot } from "./shared/rpc.ts";
import { searchReleaseStatus } from "./shared/status-source.ts";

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
  server.handle(searchReleaseStatus, (input, { paseo }) => {
    release.attach(paseo);
    return release.searchStatus(input.query);
  });
  // The `release_status` tool rides every interactive open the provider can deliver tools to
  // (background subagents and history reads keep their own context clean).
  const offTool = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive") return;
    if (!request.capabilities.tools) return;
    if (request.capabilities.disabledTools.includes("release_status")) return;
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
