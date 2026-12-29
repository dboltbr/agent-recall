// Popover for a PR / Mergify merge queue item (composer pill and workspace header button).
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  ciJobDurationMs,
  ciRunDurationMs,
  dequeueReasonSummary,
  prStageBadge,
  type CiJob,
  type MergeQueueSnapshot,
  type PullRequestStatus,
} from "../shared/queue-status.ts";
import { branchMatchesTitle } from "../shared/release-copy.ts";
import { formatDuration } from "../shared/release-status.ts";
import type { ReleaseView } from "../shared/rpc.ts";
import { retryReleases, useNow, useReleaseState } from "./data.ts";
import { Badge, LinkText, MONO, PopoverFrame, PressText, Sha, toneColor } from "./kit.tsx";
import { useReachableHosts } from "./hosts.ts";
import { prAgentInfo, type OpenAgent } from "./navigate.ts";
import { QueueLine, SectionLabel, Spin } from "./release-parts.tsx";

const SLOW_RUNNING_JOB_MS = 15 * 60_000;
const SLOW_QUEUED_JOB_MS = 5 * 60_000;
const SLOW_RUN_MS = 25 * 60_000;

function JobRow({ theme, job, now }: { theme: PluginTheme; job: CiJob; now: Date }) {
  const duration = ciJobDurationMs(job, now);
  const slow =
    duration !== null &&
    ((job.state === "running" && duration >= SLOW_RUNNING_JOB_MS) ||
      (job.state === "queued" && duration >= SLOW_QUEUED_JOB_MS));
  const color =
    job.state === "success"
      ? theme.colors.statusSuccess
      : job.state === "failure"
        ? theme.colors.statusDanger
        : slow
          ? theme.colors.statusWarning
          : job.state === "running"
            ? theme.colors.accent
            : theme.colors.foregroundMuted;
  const timing =
    job.state === "queued"
      ? duration !== null
        ? `fila ${formatDuration(duration)}`
        : "na fila"
      : formatDuration(duration);
  const timingColor = slow
    ? theme.colors.statusWarning
    : job.state === "running"
      ? theme.colors.accent
      : theme.colors.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 3 }}>
      {job.state === "running" ? (
        <Spin color={color} size={13} />
      ) : (
        <Icon
          name={job.state === "success" ? "CircleCheck" : job.state === "failure" ? "CircleX" : "Clock"}
          size={13}
          color={color}
        />
      )}
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12.5, flex: 1, minWidth: 0 }}>
        {job.name}
      </Text>
      {timing ? (
        <Text style={{ color: timingColor, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
          {timing}
        </Text>
      ) : null}
      {job.url ? <LinkText theme={theme} href={job.url} label="log" muted /> : null}
    </View>
  );
}

function aheadSummary(queue: MergeQueueSnapshot | undefined, pr: PullRequestStatus): string | null {
  if (pr.stage !== "queued" || !queue?.batches.length) return null;
  const active = queue.batches[0]!;
  const tested = active.prNumbers.map((num) => `#${num}`).join(", ");
  const progress = active.total > 0 ? ` (${active.done}/${active.total})` : "";
  return tested ? `atrás de ${tested} · batch #${active.prNumber}${progress}` : `atrás do batch #${active.prNumber}${progress}`;
}

function PrAgentLine({
  theme,
  label,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  onPress: (() => void) | null;
}) {
  const open = label.indexOf("“");
  const close = label.indexOf("”");
  const content = (
    <>
      <Icon name="Bot" size={12.5} color={onPress ? theme.colors.accent : theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}>
        {open >= 0 && close > open ? (
          <>
            {label.slice(0, open)}
            <Text style={{ color: onPress ? theme.colors.accent : theme.colors.foreground }}>{label.slice(open, close + 1)}</Text>
            {label.slice(close + 1)}
          </>
        ) : onPress ? (
          <Text style={{ color: theme.colors.accent }}>{label}</Text>
        ) : (
          label
        )}
      </Text>
      {onPress ? <Icon name="ArrowUpRight" size={11} color={theme.colors.accent} /> : null}
    </>
  );
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`Abrir agente: ${label}`}
        onPress={onPress}
        hitSlop={4}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 5, minWidth: 0, opacity: pressed ? 0.6 : 1 })}
      >
        {content}
      </Pressable>
    );
  }
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 5, minWidth: 0 }}>{content}</View>;
}

export function QueueBody({
  theme,
  view = null,
  queue,
  pr,
  openReleases,
  openAgent = null,
  hideStatusBadge = false,
}: {
  theme: PluginTheme;
  view?: ReleaseView | null;
  queue: MergeQueueSnapshot | undefined;
  pr: PullRequestStatus;
  openReleases: (() => void) | null;
  openAgent?: OpenAgent | null;
  /** Hides the header stage badge when the surrounding TimelineNav already shows it. */
  hideStatusBadge?: boolean;
}) {
  const active =
    pr.ciState === "running" ||
    pr.ciState === "queued" ||
    pr.jobs.some((job) => job.state === "running" || job.state === "queued");
  const now = useNow(active ? 1_000 : 15_000);
  const hosts = useReachableHosts();
  const badge = prStageBadge(pr);
  const ahead = aheadSummary(queue, pr);
  const batch = pr.batchPrNumber ? (queue?.batches.find((item) => item.prNumber === pr.batchPrNumber) ?? null) : null;
  const dequeue = pr.stage === "dequeued" ? (pr.dequeue ?? null) : null;
  const dequeueFailedJobs: CiJob[] = dequeue
    ? dequeue.failedChecks.map((check) => ({ name: check.name, state: "failure", url: check.url }))
    : [];
  const jobsTitle =
    pr.stage === "checking"
      ? "Jobs do ci-queue"
      : pr.stage === "dequeued"
        ? pr.total > 0
          ? `Jobs do ci-pr (branch) · ${pr.done}/${pr.total}`
          : "Jobs do ci-pr (branch)"
        : "Jobs do CI";
  const showHeaderJobCount = pr.total > 0 && !(pr.stage === "dequeued" && pr.ciState === "success");
  const primaryRunUrl = dequeue?.runUrl ?? pr.runUrl;
  const primaryRunLabel = dequeue?.runUrl ? "ver ci-queue" : "ver CI";
  const secondaryPrRunUrl = dequeue?.runUrl && pr.runUrl && pr.runUrl !== dequeue.runUrl ? pr.runUrl : null;
  const runElapsed = ciRunDurationMs(pr, now);
  const runSlow = active && runElapsed !== null && runElapsed >= SLOW_RUN_MS;
  const runElapsedText = formatDuration(runElapsed);
  const showBranch = !branchMatchesTitle(pr.branch, pr.title);
  const agent = prAgentInfo(view, pr, hosts);
  const titleRow = (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0, width: "100%" }}>
      <View style={{ marginTop: 2.5 }}>
        <Icon name={pr.stage === "open" ? "GitPullRequest" : "GitMerge"} size={14} color={toneColor(theme, badge.tone)} />
      </View>
      <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13.5, lineHeight: 19, flex: 1, minWidth: 0 }}>
        <Text style={{ fontFamily: MONO, fontSize: 12.5, fontWeight: "600", color: pr.url ? theme.colors.accent : theme.colors.foreground }}>
          {`#${pr.number}`}
        </Text>
        {" "}
        {pr.title}
      </Text>
      {pr.url ? (
        <View style={{ marginTop: 3 }}>
          <Icon name="ArrowUpRight" size={13} color={theme.colors.accent} />
        </View>
      ) : null}
    </View>
  );
  return (
    <View style={{ minWidth: 0 }}>
      {pr.url ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Abrir PR #${pr.number}: ${pr.title}`}
          onPress={() => void openExternalUrl(pr.url)}
          hitSlop={4}
          style={({ pressed }) => ({ minWidth: 0, width: "100%", opacity: pressed ? 0.6 : 1 })}
        >
          {titleRow}
        </Pressable>
      ) : (
        titleRow
      )}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 5, minWidth: 0 }}>
        {!hideStatusBadge ? <Badge theme={theme} tone={badge.tone} label={badge.label} /> : null}
        <Sha theme={theme} sha={pr.headSha.slice(0, 7)} />
        <View style={{ flex: 1 }} />
        {runElapsedText ? (
          <Text
            style={{
              color: runSlow ? theme.colors.statusWarning : theme.colors.foregroundMuted,
              fontSize: 11.5,
              fontVariant: ["tabular-nums"],
            }}
          >
            {runElapsedText}
          </Text>
        ) : null}
        {showHeaderJobCount ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
            {`${pr.done}/${pr.total}`}
          </Text>
        ) : null}
      </View>

      {showBranch ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 5, minWidth: 0 }}>
          <Icon name="GitBranch" size={11.5} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 11, color: theme.colors.foregroundMuted, flexShrink: 1 }}>
            {pr.branch}
          </Text>
        </View>
      ) : null}

      {agent ? (
        <PrAgentLine
          theme={theme}
          label={agent.label}
          onPress={openAgent && agent.target ? () => openAgent(agent.target!) : null}
        />
      ) : null}

      {batch ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 }}>
          <Icon name="Layers" size={12} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1 }}>
            {batch.batchName ? `Batch ${batch.batchName} (#${batch.prNumber})` : `Batch #${batch.prNumber}`}
            {batch.prNumbers.length > 1 ? ` · ${batch.prNumbers.map((num) => `#${num}`).join(", ")}` : ""}
          </Text>
          <LinkText theme={theme} href={batch.url} label="ver batch" muted />
        </View>
      ) : null}

      {ahead ? <QueueLine theme={theme} text={ahead} /> : null}
      {pr.stage === "dequeued" ? (
        dequeue ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, minWidth: 0 }}>
            <Icon name="CircleAlert" size={12} color={theme.colors.statusDanger} />
            <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1, minWidth: 0 }}>
              {dequeueReasonSummary(dequeue)}
            </Text>
            {dequeue.draftPrUrl ? <LinkText theme={theme} href={dequeue.draftPrUrl} label="ver batch" muted /> : null}
          </View>
        ) : (
          <QueueLine theme={theme} text={dequeueReasonSummary(null)} />
        )
      ) : null}

      {dequeueFailedJobs.length > 0 ? (
        <>
          <SectionLabel theme={theme}>Falhou no ci-queue</SectionLabel>
          <View>
            {dequeueFailedJobs.map((job) => (
              <JobRow key={`dequeue:${job.name}`} theme={theme} job={job} now={now} />
            ))}
          </View>
        </>
      ) : null}

      {pr.jobs.length > 0 ? (
        <>
          <SectionLabel theme={theme}>{jobsTitle}</SectionLabel>
          <View>
            {pr.jobs.map((job) => (
              <JobRow key={job.name} theme={theme} job={job} now={now} />
            ))}
          </View>
        </>
      ) : pr.stage === "checking" || pr.ciState === "running" || pr.ciState === "queued" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginTop: 10 }}>
          <Spin color={theme.colors.accent} size={13} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {pr.stage === "checking" ? "Executando ci-queue…" : "Executando CI…"}
          </Text>
        </View>
      ) : null}

      {primaryRunUrl || openReleases ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14, marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
          {primaryRunUrl ? <LinkText theme={theme} href={primaryRunUrl} icon="Play" label={primaryRunLabel} /> : null}
          {secondaryPrRunUrl ? <LinkText theme={theme} href={secondaryPrRunUrl} label="ver ci-pr" muted /> : null}
          <View style={{ flex: 1 }} />
          {openReleases ? <PressText theme={theme} label="abrir Releases" onPress={openReleases} muted /> : null}
        </View>
      ) : null}
    </View>
  );
}

export function QueuePopover({
  theme,
  pick,
  openReleases,
  openAgent = null,
}: {
  theme: PluginTheme;
  pick: (view: ReleaseView) => PullRequestStatus | null;
  openReleases: (() => void) | null;
  openAgent?: OpenAgent | null;
}) {
  const { view, error, loading } = useReleaseState();
  const pr = view?.snapshot ? pick(view) : null;
  return (
    <PopoverFrame width={390} scrollKey={pr ? `${pr.number}:${pr.headSha}` : "none"}>
      {loading && !view ? (
        <Loading />
      ) : !view || !view.snapshot ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: error ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12.5 }}>
            {error ?? "Aguardando a primeira leitura do GitHub…"}
          </Text>
          {error ? <PressText theme={theme} label="Tentar de novo" icon="RotateCw" onPress={retryReleases} /> : null}
        </View>
      ) : !pr ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12.5 }}>Nenhum PR aberto para esta branch.</Text>
          {openReleases ? <PressText theme={theme} label="abrir Releases" onPress={openReleases} /> : null}
        </View>
      ) : (
        <>
          <QueueBody theme={theme} view={view} queue={view.snapshot.queue} pr={pr} openReleases={openReleases} openAgent={openAgent} />
          {error ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11.5, marginTop: 8 }}>{error}</Text> : null}
        </>
      )}
    </PopoverFrame>
  );
}
