// Hosts this app can open an agent on right now: the configured hosts that are online
// (`useHosts`, Paseo 0.16+). An agent on any other host gets a label, not a link, because opening it
// leaves the app stuck on "Connecting to srv_…".
import * as paseoClient from "@getpaseo/plugin/client";
import { useMemo } from "react";

export type ReachableHosts = ReadonlySet<string>;

const NONE: ReachableHosts = new Set();

// Older apps do not supply `useHosts`; with no way to tell a reachable host, none is.
const useHosts: typeof paseoClient.useHosts | null =
  typeof paseoClient.useHosts === "function" ? paseoClient.useHosts : null;

export function useReachableHosts(): ReachableHosts {
  const hosts = useHosts ? useHosts() : null;
  const key = hosts
    ? hosts
        .filter((host) => host.status === "online")
        .map((host) => host.serverId)
        .sort()
        .join("\n")
    : "";
  return useMemo(() => (key ? new Set(key.split("\n")) : NONE), [key]);
}
