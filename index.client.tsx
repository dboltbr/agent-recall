import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startReleaseStore } from "./client/data.ts";
import { startDirectory } from "./client/directory.ts";
import { ReleaseFooterIcon } from "./client/footer.tsx";
import { RELEASES_SCREEN } from "./client/navigate.ts";
import { startReleasePills } from "./client/pills.tsx";
import { ReleasesScreen } from "./client/screen.tsx";

export default function contribute(client: PluginClientContext) {
  const stopStore = startReleaseStore((contract, input) => client.rpc(contract, input));
  const stopDirectory = startDirectory(client);
  const cleanups: Array<() => void | Promise<void>> = [
    client.addScreen({ id: RELEASES_SCREEN, title: "Releases", Component: ReleasesScreen }),
    startReleasePills(client),
  ];
  if (client.addSidebarFooterIcon) {
    cleanups.push(
      client.addSidebarFooterIcon({ id: "release-status-icon", title: "Release", Component: ReleaseFooterIcon }),
    );
  }
  return async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    stopDirectory();
    stopStore();
  };
}
