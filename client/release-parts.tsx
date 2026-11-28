// Building blocks of the release surfaces (mocks p1b/p3/p4a/p4b/p5): header, commit and pusher
// lines, the vertical step list, the horizontal pipe, image chips, the runner queue and the
// watch signals. Copy comes from `shared/release-copy.ts`; nothing here reads the network.
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, Text, View } from "react-native";
import {
  branchMatchesTitle,
  commitUrl,
  deployChips,
  imageChips,
  liveSources,
  pipeMeta,
  popoverSteps,
  pusherLine,
  releaseBadge,
  runnerRows,
  signalOutcome,
  signalText,
  stepDetail,
  supersededGroup,
  stepDurationMs,
  stepLabelOf,
  stepTone,
  verdictMark,
  visibleSteps,
  watchTone,
  shortSha,
  type Tone,
} from "../shared/release-copy.ts";
import {
  activityLabel,
  formatDuration,
  formatShortDuration,
  isActive,
  otherActive,
  RELEASE_REPOSITORY,
  releaseDurationMs,
  releaseLabel,
  releaseMeta,
  watchPhaseLabel,
  type Release,
  type ReleasePr,
  type ReleaseSnapshot,
  type Signal,
  type Step,
} from "../shared/release-status.ts";
import { Badge, MONO, Sha, StepMark, Tint, toneColor } from "./kit.tsx";
import type { OpenAgent, WatchLink } from "./navigate.ts";

const BADGE_ICONS: Partial<Record<Tone, string>> = { ok: "Check", bad: "X", warn: "Undo2" };
const HEAD_ICONS: Partial<Record<Tone, string>> = { ok: "CircleCheck", bad: "CircleX", warn: "Undo2" };

/** Spinning loader (native driver off on web, where it is not supported). */
export function Spin({ color, size = 15 }: { color: string; size?: number }) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(turn, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: Platform.OS !== "web" }),
    );
    loop.start();
    return () => loop.stop();
  }, [turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon name="LoaderCircle" size={size} color={color} />
    </Animated.View>
  );
}

export function ReleaseHeader({
  theme,
  release,
  now,
  icon,
  hideBadge = false,
}: {
  theme: PluginTheme;
  release: Release;
  now: Date;
  icon?: boolean;
  hideBadge?: boolean;
}) {
  const badge = releaseBadge(release);
  const headIcon = icon ? HEAD_ICONS[badge.tone] : undefined;
  const duration = releaseDurationMs(release, now);
  const prs = release.prs ?? [];
  const singlePr = prs.length === 1 ? prs[0]! : null;
  const headline = singlePr ? (singlePr.title?.trim() || release.title) : prs.length > 1 ? `${prs.length} PRs neste release` : release.title;
  const href = singlePr?.url ?? (prs.length === 0 ? commitUrl(RELEASE_REPOSITORY, release.headSha) : null);
  const titleRow = (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0, width: "100%" }}>
      {headIcon ? (
        <View style={{ marginTop: 2 }}>
          <Icon name={headIcon} size={15} color={toneColor(theme, badge.tone)} />
        </View>
      ) : null}
      <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13.5, lineHeight: 19, flex: 1, minWidth: 0 }}>
        {singlePr ? (
          <>
            <Text style={{ fontFamily: MONO, fontSize: 12.5, fontWeight: "600", color: href ? theme.colors.accent : theme.colors.foreground }}>
              {`#${singlePr.number}`}
            </Text>
            {" "}
          </>
        ) : null}
        {headline}
      </Text>
      {href ? (
        <View style={{ marginTop: 3 }}>
          <Icon name="ArrowUpRight" size={13} color={singlePr ? theme.colors.accent : theme.colors.foregroundMuted} />
        </View>
      ) : null}
    </View>
  );
  return (
    <View style={{ gap: 5, minWidth: 0 }}>
      {href ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={singlePr ? `Abrir PR #${singlePr.number}: ${headline}` : `Abrir commit ${shortSha(release.headSha)}`}
          onPress={() => void openExternalUrl(href)}
          hitSlop={4}
          style={({ pressed }) => ({ minWidth: 0, width: "100%", opacity: pressed ? 0.6 : 1 })}
        >
          {titleRow}
        </Pressable>
      ) : (
        titleRow
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
        {!hideBadge ? <Badge theme={theme} tone={badge.tone} label={badge.label} icon={BADGE_ICONS[badge.tone]} /> : null}
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}>
          {releaseMeta(release)}
        </Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
          {formatShortDuration(duration)}
        </Text>
      </View>
    </View>
  );
}

/**
 * A finished release on one line (number and time, verdict, commit, duration); pressing it opens
 * the full card. Failures and reverts keep their color on the icon and the badge.
 */
export function ReleaseLine({
  theme,
  release,
  now,
  open,
  onPress,
}: {
  theme: PluginTheme;
  release: Release;
  now: Date;
  open: boolean;
  onPress(): void;
}) {
  const badge = releaseBadge(release);
  const color = toneColor(theme, badge.tone);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${releaseLabel(release)}, ${badge.label}. ${open ? "Recolher" : "Mostrar detalhes"}`}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, opacity: pressed ? 0.6 : 1 })}
    >
      {isActive(release) ? <Spin color={color} size={14} /> : <Icon name={verdictMark(release).icon} size={14} color={color} />}
      <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 12.5 }}>{releaseLabel(release)}</Text>
      <Badge theme={theme} tone={badge.tone} label={badge.label} />
      <Sha theme={theme} sha={shortSha(release.headSha)} />
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1, minWidth: 0 }}>
        {release.title}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
        {formatShortDuration(releaseDurationMs(release, now))}
      </Text>
      <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** `4 lançamentos cancelados  #246–#249`: the line that stands for a streak of superseded runs. */
export function SupersededLine({
  theme,
  releases,
  open,
  onPress,
}: {
  theme: PluginTheme;
  releases: readonly Release[];
  open: boolean;
  onPress(): void;
}) {
  const { title, range } = supersededGroup(releases);
  const icon = releases.every((release) => release.verdict === "none") ? "CircleMinus" : "CircleSlash";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${title} (${range}). ${open ? "Recolher" : "Mostrar"}`}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, opacity: pressed ? 0.6 : 1 })}
    >
      <Icon name={icon} size={14} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 12.5 }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1, minWidth: 0 }}>
        {range}
      </Text>
      <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

const MULTI_PR_COLLAPSE_AFTER = 4;
const MULTI_PR_PREVIEW_COUNT = 3;

function ReleasePrRow({ theme, pr }: { theme: PluginTheme; pr: ReleasePr }) {
  const label = pr.title?.trim() || pr.branch;
  const content = (
    <>
      <Icon name="GitPullRequest" size={11.5} color={pr.url ? theme.colors.accent : theme.colors.foregroundMuted} />
      <Text style={{ fontFamily: MONO, fontSize: 11.5, fontWeight: "600", color: pr.url ? theme.colors.accent : theme.colors.foreground }}>
        {`#${pr.number}`}
      </Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, flex: 1, minWidth: 0 }}>
        {label}
      </Text>
      {pr.url ? <Icon name="ArrowUpRight" size={11} color={theme.colors.foregroundMuted} /> : null}
    </>
  );
  const rowStyle = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 6,
    paddingVertical: 2,
    minWidth: 0,
    width: "100%" as const,
    overflow: "hidden" as const,
  };
  if (!pr.url) return <View style={rowStyle}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Abrir PR #${pr.number}: ${label}`}
      onPress={() => void openExternalUrl(pr.url!)}
      hitSlop={4}
      style={({ pressed }) => ({ ...rowStyle, opacity: pressed ? 0.6 : 1 })}
    >
      {content}
    </Pressable>
  );
}

/** Lists every PR bundled into a multi-PR release so `+N` is directly inspectable and clickable. */
export function ReleasePrList({ theme, prs }: { theme: PluginTheme; prs: readonly ReleasePr[] }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = prs.length > MULTI_PR_COLLAPSE_AFTER;
  const visible = collapsible && !expanded ? prs.slice(0, MULTI_PR_PREVIEW_COUNT) : prs;
  const hiddenCount = prs.length - visible.length;
  return (
    <View
      style={{
        gap: 2,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: 7,
        backgroundColor: theme.colors.surface2,
        minWidth: 0,
        overflow: "hidden",
      }}
    >
      {visible.map((pr) => (
        <ReleasePrRow key={pr.number} theme={theme} pr={pr} />
      ))}
      {collapsible ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setExpanded((value) => !value)}
          hitSlop={4}
          style={({ pressed }) => ({ paddingTop: 2, opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={{ color: theme.colors.accent, fontSize: 11.5 }}>
            {expanded ? "mostrar menos" : `mostrar mais ${hiddenCount} ${hiddenCount === 1 ? "PR" : "PRs"}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function CommitLine({
  theme,
  release,
  compact = false,
  showTitle = false,
}: {
  theme: PluginTheme;
  release: Release;
  compact?: boolean;
  /** Shows the commit title beside the SHA (for compact table rows without ReleaseHeader). */
  showTitle?: boolean;
}) {
  const prs = release.prs ?? [];
  if (prs.length > 1) {
    return (
      <View style={{ gap: 5, marginTop: compact ? 7 : 6 }}>
        <ReleasePrList theme={theme} prs={prs} />
        {!compact ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
            <Sha theme={theme} sha={shortSha(release.headSha)} />
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
              {release.title}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }
  const singlePr = prs.length === 1 ? prs[0]! : null;
  const headline = singlePr ? (singlePr.title?.trim() || release.title) : release.title;
  const branchText = singlePr && !branchMatchesTitle(singlePr.branch, headline) ? singlePr.branch : null;
  if (compact) {
    if (!branchText) return null;
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 5, minWidth: 0 }}>
        <Icon name="GitBranch" size={11.5} color={theme.colors.foregroundMuted} />
        <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 11, color: theme.colors.foregroundMuted, flexShrink: 1 }}>
          {branchText}
        </Text>
      </View>
    );
  }
  const showCommitTitle = showTitle || (singlePr !== null && release.title.trim() !== headline.trim());
  return (
    <View style={{ gap: 4, marginTop: 6 }}>
      {branchText ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
          <Icon name="GitBranch" size={12} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 11.5, color: theme.colors.foregroundMuted, flexShrink: 1 }}>
            {branchText}
          </Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
        <Sha theme={theme} sha={shortSha(release.headSha)} />
        {showCommitTitle ? (
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
            {release.title}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function PusherLine({
  theme,
  release,
  title,
  now,
  onPress = null,
}: {
  theme: PluginTheme;
  release: Release;
  title: string | null;
  now: Date;
  onPress?: (() => void) | null;
}) {
  const line = pusherLine(release, title, now);
  if (!line) return null;
  // The quoted title (or the agent label before ` · ` when clickable) reads highlighted, the rest muted.
  const open = line.indexOf("“");
  const close = line.indexOf("”");
  const sep = line.indexOf(" · ");
  const content = (
    <>
      <Icon name="Bot" size={12.5} color={onPress ? theme.colors.accent : theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}>
        {open >= 0 && close > open ? (
          <>
            {line.slice(0, open)}
            <Text style={{ color: onPress ? theme.colors.accent : theme.colors.foreground }}>{line.slice(open, close + 1)}</Text>
            {line.slice(close + 1)}
          </>
        ) : onPress ? (
          sep >= 0 ? (
            <>
              <Text style={{ color: theme.colors.accent }}>{line.slice(0, sep)}</Text>
              {line.slice(sep)}
            </>
          ) : (
            <Text style={{ color: theme.colors.accent }}>{line}</Text>
          )
        ) : (
          line
        )}
      </Text>
      {onPress ? <Icon name="ArrowUpRight" size={11} color={theme.colors.accent} /> : null}
    </>
  );
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Abrir agente: ${line}`}
        onPress={onPress}
        hitSlop={4}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 5, minWidth: 0, opacity: pressed ? 0.6 : 1 })}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 5, minWidth: 0 }}>
      {content}
    </View>
  );
}

export function SectionLabel({ theme, children, trailing }: { theme: PluginTheme; children: ReactNode; trailing?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12, marginBottom: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, opacity: 0.75, fontSize: 11, fontWeight: "500", letterSpacing: 0.6, textTransform: "uppercase" }}>
        {children}
      </Text>
      {trailing ? <View style={{ flex: 1 }} /> : null}
      {trailing}
    </View>
  );
}

/** `6 na fila — runner solid-srv ocupado`, in the warning color. */
export function QueueLine({ theme, text, style }: { theme: PluginTheme; text: string; style?: object }) {
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 }, style]}>
      <Icon name="Clock" size={13} color={theme.colors.statusWarning} />
      <Text style={{ color: theme.colors.statusWarning, fontSize: 12, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

/**
 * "Também em andamento": the other releases in flight, one line each (`#349 01/11 18:53 · na fila ·
 * atrás de #348`); pressing one puts it in focus.
 */
export function OtherReleases({
  theme,
  snapshot,
  release,
  onSelect,
}: {
  theme: PluginTheme;
  snapshot: ReleaseSnapshot;
  release: Release;
  onSelect(release: Release): void;
}) {
  const others = otherActive(snapshot, release);
  if (!others.length) return null;
  return (
    <View>
      <SectionLabel theme={theme}>Também em andamento</SectionLabel>
      {others.map((other) => (
        <Pressable
          key={other.runId}
          accessibilityRole="button"
          accessibilityLabel={`${releaseLabel(other)}, ${activityLabel(snapshot, other)}. Mostrar esta release`}
          onPress={() => onSelect(other)}
          hitSlop={4}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 3, minWidth: 0, opacity: pressed ? 0.6 : 1 })}
        >
          {other.status === "queued" ? (
            <Icon name="Clock" size={13} color={theme.colors.foregroundMuted} />
          ) : (
            <Spin color={theme.colors.accent} size={13} />
          )}
          <Text style={{ color: theme.colors.foreground, fontWeight: "500", fontSize: 12.5 }}>{releaseLabel(other)}</Text>
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1, minWidth: 0 }}>
            {activityLabel(snapshot, other)}
          </Text>
          <Icon name="ChevronRight" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      ))}
    </View>
  );
}

function Chip({ theme, children, tone, queued }: { theme: PluginTheme; children: ReactNode; tone?: Tone; queued?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 22,
        paddingHorizontal: 8,
        borderRadius: 6,
        backgroundColor: queued ? "transparent" : theme.colors.surface2,
        borderWidth: queued || tone === "run" ? 1 : 0,
        borderStyle: queued ? "dashed" : "solid",
        borderColor: tone === "run" ? theme.colors.accent : theme.colors.border,
      }}
    >
      {children}
    </View>
  );
}

/** Published and building images, then `+N na fila` (mock p1b/p4a). */
export function ImageChips({ theme, release, limit }: { theme: PluginTheme; release: Release; limit?: number }) {
  const { chips, hidden, queued } = imageChips(release, limit);
  if (!chips.length && !queued) return null;
  const text = { fontFamily: MONO, fontSize: 11.5 } as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
      {hidden ? (
        <Chip theme={theme} queued>
          <Text style={[text, { color: theme.colors.foregroundMuted }]}>+{hidden}</Text>
        </Chip>
      ) : null}
      {chips.map((chip) => {
        const tone: Tone =
          chip.state === "success" ? "ok" : chip.state === "failure" ? "bad" : chip.state === "running" ? "run" : "muted";
        const icon = tone === "ok" ? "Check" : tone === "bad" ? "X" : null;
        return (
          <Chip key={chip.name} theme={theme} tone={tone}>
            {icon ? <Icon name={icon} size={11} color={toneColor(theme, tone)} /> : null}
            <Text style={[text, { color: tone === "muted" ? theme.colors.foregroundMuted : theme.colors.foreground }]}>{chip.name}</Text>
          </Chip>
        );
      })}
      {queued ? (
        <Chip theme={theme} queued>
          <Text style={[text, { color: theme.colors.foregroundMuted }]}>+{queued} na fila</Text>
        </Chip>
      ) : null}
    </View>
  );
}

/** Sessions behind the vigia step and how to open one. */
export interface WatchTargets {
  readonly links: readonly WatchLink[];
  readonly open: OpenAgent;
}

/** `push + dona · “title”` / `avisada · “title”` rows under the vigia step. */
export function WatchLinks({ theme, watch, style }: { theme: PluginTheme; watch: WatchTargets; style?: object }) {
  if (!watch.links.length) return null;
  return (
    <View style={[{ gap: 2, marginTop: 3 }, style]}>
      {watch.links.map((link) => (
        <Pressable
          key={`${link.serverId ?? ""}:${link.agentId}`}
          accessibilityRole="link"
          accessibilityLabel={`Abrir ${link.label}`}
          onPress={() => watch.open(link.serverId ? { agentId: link.agentId, serverId: link.serverId } : { agentId: link.agentId })}
          hitSlop={4}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 5, opacity: pressed ? 0.6 : 1, minWidth: 0 })}
        >
          <Icon name="Bot" size={12} color={theme.colors.accent} />
          <Text numberOfLines={1} style={{ color: theme.colors.accent, fontSize: 11.5, flexShrink: 1 }}>
            {link.label}
          </Text>
          <Icon name="ArrowUpRight" size={11} color={theme.colors.accent} />
        </Pressable>
      ))}
    </View>
  );
}

function stepMarkTone(release: Release, step: Step): Tone | undefined {
  return step.id === "watch" && !isActive(release) ? (watchTone(release) ?? undefined) : undefined;
}

/** Per-target deploy chips (`✓ pins`, `✓ marketing`, `⟳ console`) so stuck/failed targets stand out. */
export function DeployChips({ theme, release }: { theme: PluginTheme; release: Release }) {
  const chips = deployChips(release);
  if (!chips.length) return null;
  const text = { fontFamily: MONO, fontSize: 11 } as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 5 }}>
      {chips.map((chip) => {
        const tone: Tone =
          chip.state === "success" ? "ok" : chip.state === "failure" ? "bad" : chip.state === "running" ? "run" : "muted";
        const icon = tone === "ok" ? "Check" : tone === "bad" ? "X" : null;
        return (
          <Chip key={chip.name} theme={theme} tone={tone} queued={chip.state === "queued" || chip.state === "waiting"}>
            {tone === "run" ? <Spin color={toneColor(theme, "run")} size={10} /> : icon ? <Icon name={icon} size={11} color={toneColor(theme, tone)} /> : null}
            <Text style={[text, { color: tone === "muted" ? theme.colors.foregroundMuted : theme.colors.foreground }]}>{chip.name}</Text>
          </Chip>
        );
      })}
    </View>
  );
}

/** "Etapas": the vertical list with a connector line (mock p1b). */
export function StepList({
  theme,
  release,
  queue,
  now,
  watch,
  waiting = null,
}: {
  theme: PluginTheme;
  release: Release;
  queue: string | null;
  now: Date;
  watch?: WatchTargets | null;
  /** What holds the release (`waitingFor`): the deploy step says it while pending. */
  waiting?: string | null;
}) {
  const steps = popoverSteps(release);
  return (
    <View>
      {steps.map((step, index) => {
        const pending = step.state === "pending" || step.state === "skipped";
        const duration = stepDurationMs(step, now);
        const detail = stepDetail(release, step, waiting, now);
        const markTone = stepMarkTone(release, step);
        const showDeployChips = step.id === "deploy" && (step.state === "running" || step.state === "failed" || step.state === "done") && deployChips(release).length > 0;
        return (
          <View key={step.id} style={{ flexDirection: "row", gap: 10, paddingVertical: 4, alignItems: "flex-start" }}>
            {index < steps.length - 1 ? (
              <View style={{ position: "absolute", left: 8.5, top: 23, bottom: -3, width: 1, backgroundColor: theme.colors.border }} />
            ) : null}
            {step.state === "running" ? (
              <View style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}>
                <Spin color={theme.colors.accent} />
              </View>
            ) : (
              <StepMark theme={theme} state={step.state} tone={markTone} />
            )}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: pending ? theme.colors.foregroundMuted : theme.colors.foreground, fontWeight: pending ? "400" : "500", fontSize: 13 }}>
                {stepLabelOf(step)}
                {step.id === "images" && step.total ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontWeight: "400" }}>{` ${step.done ?? 0}/${step.total}`}</Text>
                ) : null}
              </Text>
              {step.id === "images" && (step.state === "running" || step.state === "failed") ? (
                <>
                  <ImageChips theme={theme} release={release} />
                  {queue && step.state === "running" ? <QueueLine theme={theme} text={queue} style={{ marginTop: 6 }} /> : null}
                </>
              ) : showDeployChips ? (
                <DeployChips theme={theme} release={release} />
              ) : detail ? (
                <Text
                  style={{
                    color: markTone ? toneColor(theme, markTone) : step.state === "failed" ? theme.colors.statusDanger : theme.colors.foregroundMuted,
                    fontSize: 11.5,
                    marginTop: 1,
                    fontFamily: step.id === "tag" ? MONO : undefined,
                  }}
                >
                  {detail}
                </Text>
              ) : null}
              {step.id === "watch" ? <SignalRows theme={theme} signals={liveSources(release)} live /> : null}
              {step.id === "watch" && watch ? <WatchLinks theme={theme} watch={watch} /> : null}
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
              {pending ? "" : formatDuration(duration)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** The compact horizontal pipe of the timeline card and the screen (mock p4a). */
export function Pipe({
  theme,
  release,
  now,
  compact,
  watch,
}: {
  theme: PluginTheme;
  release: Release;
  now: Date;
  compact: boolean;
  watch?: WatchTargets | null;
}) {
  // One session: the vigia node itself opens it. More: the links go under the pipe.
  const single = watch && watch.links.length === 1 ? watch.links[0]! : null;
  const steps = visibleSteps(release);
  const pipe = (
    <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
      {steps.map((step, index) => {
        const markTone = stepMarkTone(release, step);
        const tone = markTone ?? stepTone(step.state);
        const color = toneColor(theme, tone);
        const last = index === steps.length - 1;
        const muted = tone === "muted";
        const link = step.id === "watch" ? single : null;
        const node = (
          <View key={step.id} style={{ flex: 1, minWidth: 0, paddingTop: 22 }}>
            {!last ? (
              <Tint
                color={step.state === "done" ? theme.colors.statusSuccess : theme.colors.border}
                opacity={step.state === "done" ? 0.55 : 1}
                style={{ position: "absolute", top: 7.5, left: 20, right: 4, height: 1 }}
              />
            ) : null}
            <Tint
              color={muted ? theme.colors.surface2 : color}
              opacity={muted ? 1 : 0.2}
              style={{ position: "absolute", top: 0, left: 0, width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center" }}
            >
              {markTone === "warn" ? (
                <Icon name="Undo2" size={10} color={color} />
              ) : markTone === "muted" ? (
                <Icon name="CircleDashed" size={10} color={color} />
              ) : step.state === "done" ? (
                <Icon name="Check" size={10} color={color} />
              ) : step.state === "failed" ? (
                <Icon name="X" size={10} color={color} />
              ) : (
                <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: color }} />
              )}
            </Tint>
            <Text
              numberOfLines={1}
              style={{
                color: muted ? theme.colors.foregroundMuted : theme.colors.foreground,
                fontWeight: muted ? "400" : "500",
                fontSize: compact ? 11.5 : 12.5,
              }}
            >
              {stepLabelOf(step)}
            </Text>
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: compact ? 10.5 : 11.5, marginTop: 1 }}>
              {pipeMeta(release, step, now)}
            </Text>
            {link ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginTop: 1, minWidth: 0 }}>
                <Icon name="Bot" size={11} color={theme.colors.accent} />
                <Text numberOfLines={1} style={{ color: theme.colors.accent, fontSize: compact ? 10.5 : 11.5, flexShrink: 1 }}>
                  {link.label.split(" · ")[0]}
                </Text>
              </View>
            ) : null}
          </View>
        );
        if (!link || !watch) return node;
        return (
          <Pressable
            key={step.id}
            accessibilityRole="link"
            accessibilityLabel={`Abrir ${link.label}`}
            onPress={() => watch.open(link.serverId ? { agentId: link.agentId, serverId: link.serverId } : { agentId: link.agentId })}
            style={({ pressed }) => ({ flex: 1, minWidth: 0, opacity: pressed ? 0.6 : 1 })}
          >
            {node}
          </Pressable>
        );
      })}
    </View>
  );
  if (!watch || watch.links.length < 2) return pipe;
  return (
    <View>
      {pipe}
      <WatchLinks theme={theme} watch={watch} style={{ marginTop: 8 }} />
    </View>
  );
}

/** "Fila de runners": one row per self-hosted runner (mock p5). */
export function RunnerQueue({ theme, snapshot }: { theme: PluginTheme; snapshot: ReleaseSnapshot }) {
  const rows = runnerRows(snapshot.runners);
  if (!rows.length) return <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Nenhum runner self-hosted registrado.</Text>;
  return (
    <View style={{ gap: 2 }}>
      {rows.map((row) => (
        <View key={row.name} style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 5 }}>
          <Icon name="Server" size={13} color={theme.colors.foregroundMuted} />
          <Text style={{ fontFamily: MONO, fontSize: 11.5, color: theme.colors.foreground }}>{row.name}</Text>
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1, minWidth: 0 }}>
            {row.detail}
          </Text>
          <Badge theme={theme} tone={row.tone} label={row.status} />
        </View>
      ))}
    </View>
  );
}

/** One row per health source; `live`: the open watch's sources, still being measured. */
export function SignalRows({ theme, signals, live = false }: { theme: PluginTheme; signals: readonly Signal[]; live?: boolean }) {
  if (!signals.length) return null;
  return (
    <View style={live ? { marginTop: 3 } : undefined}>
      {signals.map((signal) => {
        const outcome = signalOutcome(signal, live);
        const color = toneColor(theme, outcome.tone);
        return (
          <View key={signal.source} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: live ? 2 : 3 }}>
            {outcome.tone === "run" ? (
              <Spin color={color} size={13} />
            ) : (
              <Icon name={outcome.tone === "bad" ? "CircleX" : outcome.tone === "ok" ? "CircleCheck" : "CircleDashed"} size={13} color={color} />
            )}
            <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: live ? 11.5 : 12, flex: 1 }}>
              {signalText(signal)}
            </Text>
            <Text style={{ color: outcome.tone === "bad" || outcome.tone === "run" ? color : theme.colors.foregroundMuted, fontSize: live ? 11.5 : 12 }}>
              {outcome.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** "Sinais do blast radius" (mock p4b revert card). */
export function Signals({ theme, release }: { theme: PluginTheme; release: Release }) {
  if (!release.signals.length) return null;
  return (
    <View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, marginTop: 10, marginBottom: 2 }}>Sinais do blast radius</Text>
      <SignalRows theme={theme} signals={release.signals} />
    </View>
  );
}

/** The open watch under the pipe: its phase (`observando · faltam 7m`) and each source as it is measured. */
export function LiveWatch({ theme, release, now }: { theme: PluginTheme; release: Release; now: Date }) {
  const sources = liveSources(release);
  const phase = watchPhaseLabel(release, now);
  if (!phase) return null;
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, marginBottom: 2 }}>{`Vigia · ${phase}`}</Text>
      <SignalRows theme={theme} signals={sources} live />
    </View>
  );
}
