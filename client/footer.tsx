// Sidebar footer row (short, resize-safe pipeline summary) and its clickable overview popover:
// - Row shows pipeline status at a glance without long truncated branch slugs.
// - Popover opens to an Overview (Production + Merge Queue + Last Release) where clicking any
//   item drills into its full ReleaseBody / QueueBody with a "← Voltar ao overview" header.
import type { PluginIconProps, PluginTheme } from "@getpaseo/plugin";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, Loading, SidebarFooterIcon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ciRunDurationMs, isPrCiActive, prStageBadge, type PullRequestStatus } from "../shared/queue-status.ts";
import { popoverSteps, releaseBadge, verdictMark, watchTone, type Tone } from "../shared/release-copy.ts";
import { formatShortDuration, isActive, RELEASE_REPOSITORY, releaseDurationMs, type Release } from "../shared/release-status.ts";
import { retryReleases, useNow, useReleaseState } from "./data.ts";
import {
  buildFooterOverview,
  footerBadge,
  formatCompactAgo,
  isPrProblem,
  prEntryKey,
  prShortStage,
  releaseEntryKey,
  releaseOverviewSubtitle,
  releaseShortStage,
  resolveOverviewTarget,
  selectFooterRow,
  type FooterRowModel,
} from "./footer-model.ts";
import { Badge, MONO, PopoverFrame, PressText, SegBar, Tint, toneColor } from "./kit.tsx";
import { hopToAgent, RELEASES_SCREEN, type AgentTarget } from "./navigate.ts";
import { QueueBody } from "./queue-popover.tsx";
import { Spin } from "./release-parts.tsx";
import { ReleaseBody } from "./release-popover.tsx";

const QUEUE_PREVIEW_LIMIT = 6;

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

function OverviewSectionLabel({ theme, label, count }: { theme: PluginTheme; label: string; count?: number }) {
  return (
    <Text
      style={{
        color: theme.colors.foregroundMuted,
        opacity: 0.75,
        fontSize: 10.5,
        fontWeight: "600",
        letterSpacing: 0.6,
        textTransform: "uppercase",
        marginTop: 10,
        marginBottom: 4,
      }}
    >
      {count !== undefined ? `${label} (${count})` : label}
    </Text>
  );
}

function LiveReleaseOverviewRow({
  theme,
  release,
  now,
  onPress,
}: {
  theme: PluginTheme;
  release: Release;
  now: Date;
  onPress(): void;
}) {
  const stage = releaseShortStage(release, now);
  const duration = formatShortDuration(releaseDurationMs(release, now));
  const subtitle = releaseOverviewSubtitle(release);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Release #${release.number}, ${stage}. Abrir detalhes`}
      onPress={onPress}
      style={({ pressed }) => ({
        gap: 3,
        paddingHorizontal: 8,
        paddingVertical: 7,
        borderRadius: 8,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
        {release.status === "queued" ? (
          <Icon name="Clock" size={13} color={theme.colors.foregroundMuted} />
        ) : (
          <Spin color={theme.colors.accent} size={13} />
        )}
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600", flex: 1, minWidth: 0 }}>
          {`release #${release.number} · ${stage}`}
        </Text>
        <SegBar theme={theme} steps={popoverSteps(release)} watchTone={null} />
        {duration ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
            {duration}
          </Text>
        ) : null}
        <Icon name="ChevronRight" size={13} color={theme.colors.foregroundMuted} />
      </View>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, paddingLeft: 20 }}>
        {subtitle}
      </Text>
    </Pressable>
  );
}

function QueueOverviewRow({
  theme,
  pr,
  now,
  onPress,
}: {
  theme: PluginTheme;
  pr: PullRequestStatus;
  now: Date;
  onPress(): void;
}) {
  const stage = prShortStage(pr);
  const stageColor = toneColor(theme, stage.tone);
  const elapsed = formatShortDuration(ciRunDurationMs(pr, now));
  const spinning = (pr.stage === "checking" || pr.stage === "open" || pr.stage === "waiting") && isPrCiActive(pr) && pr.ciState !== "failure";
  const iconName =
    pr.stage === "dequeued" || pr.ciState === "failure"
      ? "CircleX"
      : pr.stage === "open"
        ? "CirclePlay"
        : pr.stage === "queued" || pr.stage === "waiting"
          ? "Clock"
          : "GitMerge";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`PR #${pr.number} ${pr.title}, ${stage.label}. Abrir detalhes`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        paddingHorizontal: 6,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
      })}
    >
      {spinning ? <Spin color={stageColor} size={12.5} /> : <Icon name={iconName} size={12.5} color={stageColor} />}
      <Text
        style={{
          fontFamily: MONO,
          fontSize: 11.5,
          fontWeight: "600",
          color: stage.tone === "bad" ? theme.colors.statusDanger : theme.colors.foreground,
        }}
      >
        {`#${pr.number}`}
      </Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, flex: 1, minWidth: 0 }}>
        {pr.title}
      </Text>
      <Text
        numberOfLines={1}
        style={{
          color: stage.tone === "muted" ? theme.colors.foregroundMuted : stageColor,
          fontSize: 11,
          fontWeight: stage.tone === "bad" || stage.tone === "run" ? "500" : "400",
        }}
      >
        {stage.label}
      </Text>
      {elapsed ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
          {elapsed}
        </Text>
      ) : null}
      <Icon name="ChevronRight" size={12.5} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

function LastReleaseOverviewRow({
  theme,
  release,
  now,
  onPress,
}: {
  theme: PluginTheme;
  release: Release;
  now: Date;
  onPress(): void;
}) {
  const badge = releaseBadge(release);
  const mark = verdictMark(release);
  const color = toneColor(theme, mark.tone);
  const ago = formatCompactAgo(release.completedAt ?? release.updatedAt, now);
  const subtitle = releaseOverviewSubtitle(release);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Último release #${release.number}, ${badge.label}. Abrir detalhes`}
      onPress={onPress}
      style={({ pressed }) => ({
        gap: 2,
        paddingHorizontal: 6,
        paddingVertical: 6,
        borderRadius: 7,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
        <Icon name={mark.icon} size={13} color={color} />
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500", flex: 1, minWidth: 0 }}>
          {`release #${release.number} · ${badge.label}${ago ? (ago === "agora" ? " · agora" : ` · há ${ago}`) : ""}`}
        </Text>
        <Icon name="ChevronRight" size={13} color={theme.colors.foregroundMuted} />
      </View>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, paddingLeft: 20 }}>
        {subtitle}
      </Text>
    </Pressable>
  );
}

function DrilldownHeader({
  theme,
  badge,
  onBack,
}: {
  theme: PluginTheme;
  badge: { readonly label: string; readonly tone: Tone };
  onBack(): void;
}) {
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Voltar ao overview"
        onPress={onBack}
        hitSlop={4}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <Icon name="ChevronLeft" size={14} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "500" }}>Voltar ao overview</Text>
      </Pressable>
      <View style={{ flex: 1 }} />
      <Badge theme={theme} tone={badge.tone} label={badge.label} />
    </View>
  );
}

export function FooterOverviewPopover({ theme, close, openScreen }: PluginPopoverProps) {
  const { view, error, loading } = useReleaseState();
  const now = useNow(15_000);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showAllQueue, setShowAllQueue] = useState(false);

  const openReleases = () => {
    close();
    openScreen({ screenId: RELEASES_SCREEN });
  };
  const openAgent = (target: AgentTarget) => {
    close();
    hopToAgent(openScreen, target);
  };

  const overview = useMemo(() => buildFooterOverview(view?.snapshot), [view?.snapshot]);
  const target = useMemo(() => resolveOverviewTarget(overview, selectedKey), [overview, selectedKey]);
  const repository = view?.snapshot?.repository ?? RELEASE_REPOSITORY;

  const problemCount = overview.queuePrs.filter(isPrProblem).length;
  const previewLimit = Math.max(QUEUE_PREVIEW_LIMIT, problemCount);
  const visibleQueue = showAllQueue ? overview.queuePrs : overview.queuePrs.slice(0, previewLimit);
  const hiddenQueueCount = overview.queuePrs.length - visibleQueue.length;
  const empty = overview.liveReleases.length === 0 && overview.queuePrs.length === 0 && !overview.latestFinished;

  // Pinned above the scroll body: the drilldown back row, or the overview column header.
  const header = target ? (
    <DrilldownHeader
      theme={theme}
      badge={target.kind === "release" ? releaseBadge(target.release) : prStageBadge(target.pr)}
      onBack={() => setSelectedKey(null)}
    />
  ) : !loading && view?.snapshot && !empty ? (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingBottom: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 11,
          fontWeight: "600",
          letterSpacing: 0.5,
          flex: 1,
          minWidth: 0,
        }}
      >
        {`PIPELINE · ${repository}`}
      </Text>
      <PressText theme={theme} label="Releases" icon="ArrowUpRight" onPress={openReleases} muted />
    </View>
  ) : null;

  return (
    <PopoverFrame header={header} scrollKey={selectedKey ?? "overview"}>
      {loading && !view ? (
        <Loading />
      ) : !view || !view.snapshot ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: error ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12.5 }}>
            {error ?? "Aguardando a primeira leitura do GitHub…"}
          </Text>
          {error ? <PressText theme={theme} label="Tentar de novo" icon="RotateCw" onPress={retryReleases} /> : null}
        </View>
      ) : target ? (
        <>
          {target.kind === "release" ? (
            <ReleaseBody
              theme={theme}
              view={view}
              release={target.release}
              openReleases={openReleases}
              openAgent={openAgent}
              onSelect={(other) => setSelectedKey(releaseEntryKey(other))}
              hideStatusBadge
            />
          ) : (
            <QueueBody
              theme={theme}
              view={view}
              queue={view.snapshot.queue}
              pr={target.pr}
              openReleases={openReleases}
              openAgent={openAgent}
              hideStatusBadge
            />
          )}
          {error ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11.5, marginTop: 8 }}>{error}</Text> : null}
        </>
      ) : empty ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12.5 }}>Nenhum release nem fila ativa.</Text>
          <PressText theme={theme} label="abrir Releases" onPress={openReleases} />
        </View>
      ) : (
        <View style={{ minWidth: 0 }}>
          {overview.liveReleases.length > 0 ? (
            <>
              <OverviewSectionLabel theme={theme} label="Produção" />
              <View style={{ gap: 6 }}>
                {overview.liveReleases.map((release) => (
                  <LiveReleaseOverviewRow
                    key={release.runId}
                    theme={theme}
                    release={release}
                    now={now}
                    onPress={() => setSelectedKey(releaseEntryKey(release))}
                  />
                ))}
              </View>
            </>
          ) : null}

          {overview.queuePrs.length > 0 ? (
            <>
              <OverviewSectionLabel theme={theme} label="Fila de merge" count={overview.queuePrs.length} />
              <View style={{ gap: 1 }}>
                {visibleQueue.map((pr) => (
                  <QueueOverviewRow
                    key={pr.number}
                    theme={theme}
                    pr={pr}
                    now={now}
                    onPress={() => setSelectedKey(prEntryKey(pr))}
                  />
                ))}
                {hiddenQueueCount > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllQueue(true)}
                    hitSlop={4}
                    style={({ pressed }) => ({ paddingHorizontal: 6, paddingVertical: 4, opacity: pressed ? 0.6 : 1 })}
                  >
                    <Text style={{ color: theme.colors.accent, fontSize: 11.5 }}>
                      {`mostrar mais ${hiddenQueueCount} ${hiddenQueueCount === 1 ? "PR" : "PRs"}`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </>
          ) : null}

          {overview.latestFinished ? (
            <>
              <OverviewSectionLabel theme={theme} label="Último release" />
              <LastReleaseOverviewRow
                theme={theme}
                release={overview.latestFinished}
                now={now}
                onPress={() => setSelectedKey(releaseEntryKey(overview.latestFinished!))}
              />
            </>
          ) : null}

          {error ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11.5, marginTop: 8 }}>{error}</Text> : null}
        </View>
      )}
    </PopoverFrame>
  );
}

function useRowIcon(theme: PluginTheme, icon: string, tone: Tone | null) {
  const tinted = tone && tone !== "muted" ? toneColor(theme, tone) : null;
  return useMemo(() => {
    if (!tinted) return icon;
    return function TintedFooterIcon({ size, color }: PluginIconProps) {
      return <Icon name={icon} size={size} color={tinted ?? color} />;
    };
  }, [icon, tinted]);
}

function renderTrailing(theme: PluginTheme, trailing: FooterRowModel["trailing"]) {
  if (!trailing) return undefined;
  if (trailing.kind === "segbar") {
    return (
      <SegBar
        theme={theme}
        steps={popoverSteps(trailing.release)}
        watchTone={isActive(trailing.release) ? null : watchTone(trailing.release)}
      />
    );
  }
  if (trailing.kind === "queuebar") {
    return <QueueSegBar theme={theme} pr={trailing.pr} />;
  }
  const color = trailing.tone === "muted" ? theme.colors.foregroundMuted : toneColor(theme, trailing.tone);
  return (
    <Text
      numberOfLines={1}
      style={{
        color,
        fontSize: 11,
        fontWeight: trailing.tone === "bad" ? "600" : "500",
        fontVariant: ["tabular-nums"],
      }}
    >
      {trailing.text}
    </Text>
  );
}

/**
 * Compact footer icon (Paseo >= 0.22.2) beside the release row: same popover, with a badge
 * counting the problems that need attention (dequeued/failed PRs, a recent bad release).
 */
export function ReleaseFooterIcon({ currentScreen, openScreen, openPopover }: PluginSidebarItemProps) {
  const { view } = useReleaseState();
  const now = useNow(30_000);
  const row = selectFooterRow(view?.snapshot, now);
  const badge = footerBadge(view?.snapshot, now);
  const onScreen = currentScreen?.screenId === RELEASES_SCREEN;
  return (
    <SidebarFooterIcon
      icon="Rocket"
      label={row.label}
      active={onScreen}
      badge={badge ?? undefined}
      onPress={row.hasPopover ? () => openPopover(FooterOverviewPopover) : () => openScreen({ screenId: RELEASES_SCREEN })}
    />
  );
}

export function ReleaseFooterItem({ theme, currentScreen, openScreen, openPopover }: PluginSidebarItemProps) {
  const { view } = useReleaseState();
  const now = useNow(30_000);
  const row = selectFooterRow(view?.snapshot, now);
  const onScreen = currentScreen?.screenId === RELEASES_SCREEN;
  const icon = useRowIcon(theme, row.icon, row.iconTone);

  return (
    <SidebarRow
      icon={icon}
      label={row.label}
      active={onScreen}
      onPress={row.hasPopover ? () => openPopover(FooterOverviewPopover) : () => openScreen({ screenId: RELEASES_SCREEN })}
      trailing={renderTrailing(theme, row.trailing)}
    />
  );
}
