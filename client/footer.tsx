// Sidebar footer row and its unified timeline popover:
// - Row shows what is happening right now: an active release, else active Mergify queue / CI,
//   else the last finished release for two hours, else "Releases".
// - Popover lets you step left (←) to the latest and prior finished releases, and right (→)
//   through active releases and every PR in the merge queue / running CI.
import type { PluginIconProps, PluginTheme } from "@getpaseo/plugin";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, Loading, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { isPrCiActive, prFooterLabel, prStageBadge, type PullRequestStatus } from "../shared/queue-status.ts";
import { popoverSteps, verdictMark, watchTone } from "../shared/release-copy.ts";
import { footerLabel, isActive } from "../shared/release-status.ts";
import { retryReleases, useNow, useReleaseState } from "./data.ts";
import {
  buildFooterTimeline,
  releaseEntryKey,
  resolveTimelineIndex,
  selectFooterSummary,
  timelineCenterLabel,
  timelineEntryTone,
  timelineNeighborLabel,
  type FooterTimeline,
  type TimelineEntry,
} from "./footer-model.ts";
import { PressText, SegBar, Tint, toneColor } from "./kit.tsx";
import { hopToAgent, RELEASES_SCREEN, type AgentTarget } from "./navigate.ts";
import { QueueBody } from "./queue-popover.tsx";
import { ReleaseBody } from "./release-popover.tsx";

function QueueSegBar({ theme, pr }: { theme: PluginTheme; pr: PullRequestStatus }) {
  const active = isPrCiActive(pr) || pr.stage === "checking";
  if (!active && pr.total <= 0) return null;
  const tone = prStageBadge(pr).tone;
  const fillColor = toneColor(theme, tone);
  const fraction = pr.total > 0 ? Math.max(0.14, Math.min(1, pr.done / pr.total)) : 0.35;
  return (
    <Tint color={theme.colors.foregroundMuted} opacity={0.28} style={{ width: 38, height: 4, borderRadius: 2 }}>
      <View style={{ width: `${fraction * 100}%`, height: 4, backgroundColor: fillColor }} />
    </Tint>
  );
}

function NavButton({
  theme,
  direction,
  neighbor,
  timeline,
  currentIndex,
  onPress,
}: {
  theme: PluginTheme;
  direction: "prev" | "next";
  neighbor: TimelineEntry | null;
  timeline: FooterTimeline;
  currentIndex: number;
  onPress(): void;
}) {
  const arrow = direction === "prev" ? "ChevronLeft" : "ChevronRight";
  if (!neighbor) {
    return (
      <View
        style={{
          width: 24,
          height: 24,
          alignItems: "center",
          justifyContent: "center",
          opacity: 0.25,
        }}
      >
        <Icon name={arrow} size={14} color={theme.colors.foregroundMuted} />
      </View>
    );
  }
  const label = timelineNeighborLabel(neighbor, direction, timeline, currentIndex);
  const tone = timelineEntryTone(neighbor);
  const dotColor = tone !== "muted" ? toneColor(theme, tone) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={direction === "prev" ? `Anterior: ${label}` : `Próximo: ${label}`}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        height: 24,
        paddingHorizontal: 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        maxWidth: 136,
      })}
    >
      {direction === "prev" ? <Icon name="ChevronLeft" size={13} color={theme.colors.foreground} /> : null}
      {dotColor ? <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: dotColor }} /> : null}
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 11.5, flexShrink: 1 }}>
        {label}
      </Text>
      {direction === "next" ? <Icon name="ChevronRight" size={13} color={theme.colors.foreground} /> : null}
    </Pressable>
  );
}

function TimelineNav({
  theme,
  timeline,
  index,
  onSelectKey,
}: {
  theme: PluginTheme;
  timeline: FooterTimeline;
  index: number;
  onSelectKey(key: string | null): void;
}) {
  const current = timeline.entries[index]!;
  const prev = index > 0 ? timeline.entries[index - 1]! : null;
  const next = index < timeline.entries.length - 1 ? timeline.entries[index + 1]! : null;
  const offDefault = index !== timeline.defaultIndex;
  const centerText = timelineCenterLabel(current, timeline.latestFinishedKey);
  const dotColor = toneColor(theme, timelineEntryTone(current));

  const centerContent = (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, minWidth: 0 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dotColor }} />
      <Text numberOfLines={1} style={{ color: offDefault ? theme.colors.accent : theme.colors.foregroundMuted, fontSize: 11.5, fontWeight: "500" }}>
        {centerText}
      </Text>
    </View>
  );

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingBottom: 9,
        marginBottom: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <NavButton
        theme={theme}
        direction="prev"
        neighbor={prev}
        timeline={timeline}
        currentIndex={index}
        onPress={() => {
          if (prev) onSelectKey(prev.key);
        }}
      />
      <View style={{ flex: 1, alignItems: "center", minWidth: 0 }}>
        {offDefault ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${centerText}. Voltar para o estado atual`}
            onPress={() => onSelectKey(null)}
            hitSlop={4}
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, maxWidth: "100%" })}
          >
            {centerContent}
          </Pressable>
        ) : (
          centerContent
        )}
      </View>
      <NavButton
        theme={theme}
        direction="next"
        neighbor={next}
        timeline={timeline}
        currentIndex={index}
        onPress={() => {
          if (next) onSelectKey(next.key);
        }}
      />
    </View>
  );
}

function FooterTimelinePopover({ theme, close, openScreen }: PluginPopoverProps) {
  const { view, error, loading } = useReleaseState();
  const now = useNow(30_000);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const openReleases = () => {
    close();
    openScreen({ screenId: RELEASES_SCREEN });
  };
  const openAgent = (target: AgentTarget) => {
    close();
    hopToAgent(openScreen, target);
  };

  const timeline = useMemo(() => buildFooterTimeline(view?.snapshot, now), [view?.snapshot, now]);
  const index = resolveTimelineIndex(timeline, selectedKey);
  const current = index >= 0 ? timeline.entries[index]! : null;
  const hasNav = timeline.entries.length > 1;

  return (
    <View style={{ padding: 12, width: 410, maxWidth: "100%" }}>
      {loading && !view ? (
        <Loading />
      ) : !view || !view.snapshot ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: error ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12.5 }}>
            {error ?? "Aguardando a primeira leitura do GitHub…"}
          </Text>
          {error ? <PressText theme={theme} label="Tentar de novo" icon="RotateCw" onPress={retryReleases} /> : null}
        </View>
      ) : !current ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12.5 }}>Nenhum release em andamento nem fila ativa.</Text>
          <PressText theme={theme} label="abrir Releases" onPress={openReleases} />
        </View>
      ) : (
        <>
          {hasNav ? (
            <TimelineNav theme={theme} timeline={timeline} index={index} onSelectKey={setSelectedKey} />
          ) : null}
          {current.kind === "release" ? (
            <ReleaseBody
              theme={theme}
              view={view}
              release={current.release}
              openReleases={openReleases}
              openAgent={openAgent}
              onSelect={(other) => setSelectedKey(releaseEntryKey(other))}
              hideStatusBadge={hasNav && current.bucket === "live"}
            />
          ) : (
            <QueueBody
              theme={theme}
              queue={view.snapshot.queue}
              pr={current.pr}
              openReleases={openReleases}
              hideStatusBadge={hasNav}
            />
          )}
          {error ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11.5, marginTop: 8 }}>{error}</Text> : null}
        </>
      )}
    </View>
  );
}

/** The finished release's verdict mark in its color (`Rocket` while one is in flight). */
function useVerdictIcon(theme: PluginTheme, mark: ReturnType<typeof verdictMark> | null) {
  const name = mark?.icon ?? null;
  const tinted = mark && mark.tone !== "muted" ? toneColor(theme, mark.tone) : null;
  return useMemo(() => {
    if (!name) return "Rocket";
    return function VerdictIcon({ size, color }: PluginIconProps) {
      return <Icon name={name} size={size} color={tinted ?? color} />;
    };
  }, [name, tinted]);
}

/** Colored icon for the footer row when showing a merge-queue or CI item. */
function useQueueFooterIcon(theme: PluginTheme, pr: PullRequestStatus | null) {
  const badge = pr ? prStageBadge(pr) : null;
  const name = !pr
    ? null
    : pr.stage === "checking"
      ? pr.ciState === "failure"
        ? "CircleX"
        : "GitMerge"
      : pr.stage === "dequeued"
        ? "CircleAlert"
        : pr.stage === "open"
          ? "CirclePlay"
          : pr.ciState === "failure"
            ? "CircleX"
            : "Clock";
  const tinted = badge && badge.tone !== "muted" ? toneColor(theme, badge.tone) : null;
  return useMemo(() => {
    if (!name) return "GitMerge";
    return function QueueFooterIcon({ size, color }: PluginIconProps) {
      return <Icon name={name} size={size} color={tinted ?? color} />;
    };
  }, [name, tinted]);
}

export function ReleaseFooterItem({ theme, currentScreen, openScreen, openPopover }: PluginSidebarItemProps) {
  const { view } = useReleaseState();
  const now = useNow(30_000);
  const summary = selectFooterSummary(view?.snapshot, now);
  const onScreen = currentScreen?.screenId === RELEASES_SCREEN;

  const release = summary.kind === "release" ? summary.release : null;
  const mark = release && !isActive(release) ? verdictMark(release) : null;
  const verdictIcon = useVerdictIcon(theme, mark);
  const queueIcon = useQueueFooterIcon(theme, summary.kind === "queue" ? summary.pr : null);

  if (summary.kind === "idle") {
    return <SidebarRow icon="Rocket" label="Releases" active={onScreen} onPress={() => openScreen({ screenId: RELEASES_SCREEN })} />;
  }

  if (summary.kind === "queue") {
    return (
      <SidebarRow
        icon={queueIcon}
        label={prFooterLabel(summary.pr, summary.others)}
        active={onScreen}
        onPress={() => openPopover(FooterTimelinePopover)}
        trailing={<QueueSegBar theme={theme} pr={summary.pr} />}
      />
    );
  }

  // `#275 door-form · deploy`, `… · img 4/9`, `… · faltam 7m (+1)` in flight; once finished the
  // icon tells the verdict and the label is just the PR. The popover says the rest.
  const label = footerLabel(summary.release, now, summary.others, false);
  return (
    <SidebarRow
      icon={verdictIcon}
      label={label}
      active={onScreen}
      onPress={() => openPopover(FooterTimelinePopover)}
      trailing={
        <SegBar
          theme={theme}
          steps={popoverSteps(summary.release)}
          watchTone={isActive(summary.release) ? null : watchTone(summary.release)}
        />
      }
    />
  );
}
