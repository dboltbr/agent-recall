// Popover for a PR / Mergify merge queue item (composer pill and workspace header button).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Loading } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import {
  ciJobDurationMs,
  ciRunDurationMs,
  prStageBadge,
  type CiJob,
  type MergeQueueSnapshot,
  type PullRequestStatus,
} from "../shared/queue-status.ts";
import { formatDuration } from "../shared/release-status.ts";
import type { ReleaseView } from "../shared/rpc.ts";
import { retryReleases, useNow, useReleaseState } from "./data.ts";
import { Badge, LinkText, PressText, Sha, toneColor } from "./kit.tsx";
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

export function QueueBody({
  theme,
  queue,
  pr,
  openReleases,
}: {
  theme: PluginTheme;
  queue: MergeQueueSnapshot | undefined;
  pr: PullRequestStatus;
  openReleases: (() => void) | null;
}) {
  const active =
    pr.ciState === "running" ||
    pr.ciState === "queued" ||
    pr.jobs.some((job) => job.state === "running" || job.state === "queued");
  const now = useNow(active ? 1_000 : 15_000);
  const badge = prStageBadge(pr);
  const ahead = aheadSummary(queue, pr);
  const batch = pr.batchPrNumber ? (queue?.batches.find((item) => item.prNumber === pr.batchPrNumber) ?? null) : null;
  const jobsTitle = pr.stage === "checking" ? "Jobs do ci-queue" : "Jobs do CI";
  const runElapsed = ciRunDurationMs(pr, now);
  const runSlow = active && runElapsed !== null && runElapsed >= SLOW_RUN_MS;
  const runElapsedText = formatDuration(runElapsed);
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name={pr.stage === "open" ? "GitPullRequest" : "GitMerge"} size={14} color={toneColor(theme, badge.tone)} />
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13.5 }}>{`PR #${pr.number}`}</Text>
        <Badge theme={theme} tone={badge.tone} label={badge.label} />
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
        {pr.total > 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
            {`${pr.done}/${pr.total}`}
          </Text>
        ) : null}
      </View>

      <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: 12.5, marginTop: 6 }}>
        {pr.title}
      </Text>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginTop: 5, minWidth: 0 }}>
        <Sha theme={theme} sha={pr.branch} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>{pr.headSha.slice(0, 7)}</Text>
      </View>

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
        <QueueLine theme={theme} text="Removido da fila pelo Mergify; corrija o CI ou conflitos e recoloque o label queue." />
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

      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <LinkText theme={theme} href={pr.url} icon="ExternalLink" label="ver PR" />
        {pr.runUrl ? <LinkText theme={theme} href={pr.runUrl} icon="Play" label="ver CI" muted /> : null}
        <View style={{ flex: 1 }} />
        {openReleases ? <PressText theme={theme} label="abrir Releases" onPress={openReleases} muted /> : null}
      </View>
    </View>
  );
}

export function QueuePopover({
  theme,
  pick,
  openReleases,
}: {
  theme: PluginTheme;
  pick: (view: ReleaseView) => PullRequestStatus | null;
  openReleases: (() => void) | null;
}) {
  const { view, error, loading } = useReleaseState();
  const pr = view?.snapshot ? pick(view) : null;
  return (
    <View style={{ padding: 12, width: 390, maxWidth: "100%" }}>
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
          <QueueBody theme={theme} queue={view.snapshot.queue} pr={pr} openReleases={openReleases} />
          {error ? <Text style={{ color: theme.colors.statusWarning, fontSize: 11.5, marginTop: 8 }}>{error}</Text> : null}
        </>
      )}
    </View>
  );
}
