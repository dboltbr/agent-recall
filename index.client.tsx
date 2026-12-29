import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startReleaseStore } from "./client/data.ts";
import { startDirectory } from "./client/directory.ts";
import { ReleaseChatFooter } from "./client/chat-footer.tsx";
import { ReleaseFooterIcon, ReleaseFooterItem } from "./client/footer.tsx";
import { startWorkspaceHeaderButtons } from "./client/header-buttons.tsx";
import { RELEASES_SCREEN, setClientOpenScreen } from "./client/navigate.ts";
import { startReleasePills } from "./client/pills.tsx";
import { ReleasesScreen } from "./client/screen.tsx";
import { ReleaseTimelineCard } from "./client/timeline-card.tsx";
import { WorkspacePipelineBadge } from "./client/workspace-badge.tsx";
import { RELEASE_CARD_KIND, RELEASE_CARD_VERSION, ReleaseCardSchema } from "./shared/release-cards.ts";
import { releaseStatusAttachmentSource } from "./shared/status-source.ts";

export default function contribute(client: PluginClientContext) {
  const stopStore = startReleaseStore((contract, input) => client.rpc(contract, input));
  const stopDirectory = startDirectory(client);
  const cleanups: Array<() => void | Promise<void>> = [
    setClientOpenScreen((input) => client.openScreen(input)),
    client.addScreen({ id: RELEASES_SCREEN, title: "Releases", Component: ReleasesScreen }),
    client.addSidebarFooterItem({ id: "release-status", title: "Release", Component: ReleaseFooterItem }),
    client.addCommandCenterItem({
      id: "open-releases",
      title: "Abrir Releases",
      icon: "Rocket",
      keywords: ["release", "deploy", "vigia", "github actions", "queue", "fila", "mergify"],
      context: "global",
      onSelect: (context) => context.openScreen({ screenId: RELEASES_SCREEN }),
    }),
    client.addTimelineRenderer({
      kind: RELEASE_CARD_KIND,
      version: RELEASE_CARD_VERSION,
      schema: ReleaseCardSchema,
      Component: ReleaseTimelineCard,
    }),
    startReleasePills(client),
    startWorkspaceHeaderButtons(client),
  ];
  // "@" in the composer attaches a PR/release status snapshot to the prompt.
  if (client.addAttachmentSource) {
    cleanups.push(client.addAttachmentSource(releaseStatusAttachmentSource));
  }
  // Paseo >= 0.20.3 pins a chat footer card at the bottom of the pushing agent's chat.
  if (client.addChatFooterItem) {
    cleanups.push(client.addChatFooterItem({ id: "release-status", Component: ReleaseChatFooter }));
  }
  // Paseo >= 0.22.2 adds compact footer icons with badges; older apps keep only the row above.
  if (client.addSidebarFooterIcon) {
    cleanups.push(
      client.addSidebarFooterIcon({ id: "release-status-icon", title: "Release (ícone)", Component: ReleaseFooterIcon }),
    );
  }
  // "Abrir Releases" as a rebindable shortcut (Settings → Shortcuts) and Command Center action.
  if (client.addAction && client.addKeybinding) {
    cleanups.push(
      client.addAction({
        id: "show-releases",
        title: "Abrir Releases",
        icon: "Rocket",
        context: "global",
        run: (context) => context.openScreen({ screenId: RELEASES_SCREEN }),
      }),
      client.addKeybinding({ action: "show-releases", combo: "Mod+Alt+R" }),
    );
  }
  // Paseo 0.16+ adds badges directly to each workspace's sidebar meta line; older apps omit it.
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({
        id: "pipeline",
        title: "Queue & Release",
        icon: "Rocket",
        Component: WorkspacePipelineBadge,
      }),
    );
  }
  return async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    stopDirectory();
    stopStore();
  };
}
