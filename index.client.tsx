import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startReleaseStore } from "./client/data.ts";
import { startDirectory } from "./client/directory.ts";
import { HopScreen } from "./client/hop-screen.tsx";
import { RELEASES_SCREEN, setClientOpenScreen } from "./client/navigate.ts";
import { startReleasePills } from "./client/pills.tsx";
import { ReleaseTimelineCard } from "./client/timeline-card.tsx";
import { RELEASE_CARD_KIND, RELEASE_CARD_VERSION, ReleaseCardSchema } from "./shared/release-cards.ts";

// One live surface only: the composer pill of the session that owns the release/PR (with its
// popover). The hidden screen exists solely so a pill popover — which gets no `navigation` —
// can still open the linked agent; it renders nothing. The timeline renderer stays registered
// only so cards already appended to old conversations keep rendering; the daemon appends none.
export default function contribute(client: PluginClientContext) {
  const stopStore = startReleaseStore((contract, input) => client.rpc(contract, input));
  const stopDirectory = startDirectory(client);
  const cleanups: Array<() => void | Promise<void>> = [
    setClientOpenScreen((input) => client.openScreen(input)),
    client.addScreen({ id: RELEASES_SCREEN, title: "Releases", Component: HopScreen }),
    client.addTimelineRenderer({
      kind: RELEASE_CARD_KIND,
      version: RELEASE_CARD_VERSION,
      schema: ReleaseCardSchema,
      Component: ReleaseTimelineCard,
    }),
    startReleasePills(client),
  ];
  return async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    stopDirectory();
    stopStore();
  };
}
