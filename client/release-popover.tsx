// The popover of the composer pill and of the sidebar footer row (mocks p1b and p3): header,
// commit, pusher, the step list, the runner queue while a run is in flight, the verdict banner
// once it ended, and the links. Both read the client store; neither calls the daemon itself.
// Paseo's popover is a bounded canvas with no host scroll wrapper: PopoverFrame (kit.tsx) owns
// the ScrollView, with the back-to-picked-release row pinned above it.
import type { PluginTheme } from "@getpaseo/plugin";
import { Loading } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { runnerAlert, verdictBanner, verdictMark, watchUrl } from "../shared/release-copy.ts";
import { isActive, queueSummary, releaseLabel, waitingFor, type Release } from "../shared/release-status.ts";
import type { ReleaseView } from "../shared/rpc.ts";
import { agentTitle, retryReleases, useNow, useReleaseState } from "./data.ts";
import { Banner, LinkText, PopoverFrame, PressText } from "./kit.tsx";
import { useReachableHosts } from "./hosts.ts";
import { agentTarget, incidentLinks, localAgent, type OpenAgent } from "./navigate.ts";
import { CommitLine, OtherReleases, PusherLine, QueueLine, ReleaseHeader, SectionLabel, Signals, StepList } from "./release-parts.tsx";

/** Title of the pusher when it is an agent of this daemon. */
export function pusherTitle(view: ReleaseView, release: Release): string | null {
  const agentId = release.pusher ? localAgent(view, release.pusher) : null;
  return agentId ? agentTitle(view, agentId) : null;
}

/** The finished release's banner with its link (ver log / ver sinais). */
export function VerdictBanner({ theme, release }: { theme: PluginTheme; release: Release }) {
  const banner = verdictBanner(release);
  if (!banner) return null;
  const href = banner.link === "log" ? (release.failedJob?.url ?? release.url) : banner.link === "signals" ? (watchUrl(release) ?? release.url) : null;
  return (
    <Banner
      theme={theme}
      tone={banner.tone}
      icon={verdictMark(release).icon}
      text={banner.text}
      link={href ? { label: banner.link === "log" ? "ver log" : "ver sinais", href } : null}
    />
  );
}

export function ReleaseBody({
  theme,
  view,
  release,
  openReleases,
  openAgent,
  onSelect = null,
  hideStatusBadge = false,
}: {
  theme: PluginTheme;
  view: ReleaseView;
  release: Release;
  openReleases: (() => void) | null;
  openAgent: OpenAgent | null;
  /** Puts another release in flight in focus; null hides the "também em andamento" list. */
  onSelect?: ((release: Release) => void) | null;
  /** Hides the header status pill when the surrounding TimelineNav already displays the same status. */
  hideStatusBadge?: boolean;
}) {
  const now = useNow();
  const snapshot = view.snapshot!;
  const active = isActive(release);
  const held = waitingFor(snapshot, release);
  const hosts = useReachableHosts();
  const pusherTarget = release.pusher ? agentTarget(view, release.pusher, hosts) : null;
  const watch = openAgent ? { links: incidentLinks(view, release, hosts), open: openAgent } : null;
  const runnerProblem = active ? runnerAlert(snapshot) : null;
  return (
    <View>
      <ReleaseHeader theme={theme} release={release} now={now} hideBadge={hideStatusBadge} />
      <CommitLine theme={theme} release={release} compact />
      <PusherLine
        theme={theme}
        release={release}
        title={pusherTitle(view, release)}
        now={now}
        onPress={openAgent && pusherTarget ? () => openAgent(pusherTarget) : null}
      />
      {held ? <QueueLine theme={theme} text={held} /> : null}
      <SectionLabel theme={theme}>Etapas</SectionLabel>
      <StepList theme={theme} release={release} queue={active ? queueSummary(snapshot) : null} now={now} watch={watch} waiting={held} />
      {runnerProblem ? (
        <Banner
          theme={theme}
          tone={runnerProblem.tone}
          icon={runnerProblem.tone === "bad" ? "CircleX" : "Clock"}
          text={runnerProblem.text}
        />
      ) : null}
      <VerdictBanner theme={theme} release={release} />
      {release.verdict === "reverted" || release.verdict === "red" ? <Signals theme={theme} release={release} /> : null}
      {onSelect ? <OtherReleases theme={theme} snapshot={snapshot} release={release} onSelect={onSelect} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <LinkText theme={theme} href={release.url} icon="ExternalLink" label="ver run" />
        <View style={{ flex: 1 }} />
        {openReleases ? <PressText theme={theme} label="abrir Releases" onPress={openReleases} muted /> : null}
      </View>
    </View>
  );
}

/** Popover frame: store states (B11) around the body of the chosen release. */
export function ReleasePopover({
  theme,
  pick,
  openReleases,
  openAgent,
}: {
  theme: PluginTheme;
  pick: (view: ReleaseView) => Release | null;
  openReleases: (() => void) | null;
  openAgent: OpenAgent | null;
}) {
  const { view, error, loading } = useReleaseState();
  // A release picked from "também em andamento"; it falls back to `pick` once it leaves the snapshot.
  const [focus, setFocus] = useState<number | null>(null);
  const picked = view?.snapshot ? pick(view) : null;
  const focused = focus === null ? null : (view?.snapshot?.releases.find((release) => release.runId === focus) ?? null);
  const release = focused ?? picked;
  const backRow =
    focused && picked && focused.runId !== picked.runId ? (
      <View style={{ marginBottom: 6 }}>
        <PressText theme={theme} label={`← voltar para ${releaseLabel(picked)}`} onPress={() => setFocus(null)} muted />
      </View>
    ) : null;
  return (
    <PopoverFrame header={backRow} scrollKey={release ? String(release.runId) : "none"}>
      {loading && !view ? (
        <Loading />
      ) : !view || !view.snapshot ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: error ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12.5 }}>
            {error ?? "Aguardando a primeira leitura do GitHub…"}
          </Text>
          {error ? <PressText theme={theme} label="Tentar de novo" icon="RotateCw" onPress={retryReleases} /> : null}
        </View>
      ) : !release ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12.5 }}>Nenhum release em andamento nem veredito recente.</Text>
          {openReleases ? <PressText theme={theme} label="abrir Releases" onPress={openReleases} /> : null}
        </View>
      ) : (
        <>
          <ReleaseBody
            theme={theme}
            view={view}
            release={release}
            openReleases={openReleases}
            openAgent={openAgent}
            onSelect={(other) => setFocus(other.runId)}
          />
          {error ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11.5, marginTop: 8 }}>{error}</Text> : null}
        </>
      )}
    </PopoverFrame>
  );
}
