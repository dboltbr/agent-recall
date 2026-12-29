import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startReleaseStore } from "./client/data.ts";
import { startDirectory } from "./client/directory.ts";
import { HopScreen } from "./client/hop-screen.tsx";
import { RELEASES_SCREEN } from "./client/navigate.ts";
import { startReleasePills } from "./client/pills.tsx";

// One surface only: the composer pill of the session that owns the release/PR (with its
// popover). The hidden screen below exists solely so a pill popover — which gets no
// `navigation` — can still open the linked agent; it renders nothing.
export default function contribute(client: PluginClientContext) {
  const stopStore = startReleaseStore((contract, input) => client.rpc(contract, input));
  const stopDirectory = startDirectory(client);
  const cleanups: Array<() => void | Promise<void>> = [
    client.addScreen({ id: RELEASES_SCREEN, title: "Releases", Component: HopScreen }),
    startReleasePills(client),
  ];
  return async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    stopDirectory();
    stopStore();
  };
}
