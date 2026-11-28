import assert from "node:assert/strict";
import { test } from "node:test";
import {
  branchMatchesTitle,
  freshness,
  imageChips,
  imageLanes,
  pipeMeta,
  pusherLine,
  queueHint,
  releaseBadge,
  releaseTooltip,
  verdictMark,
  releaseRange,
  revertRows,
  runnerRows,
  stepDetail,
  stepDurationMs,
  supersededGroup,
  verdictBanner,
  verdictRows,
  verdictSignals,
  waitingLabel,
  watchSessionLabel,
  watchSessions,
} from "../release-copy.ts";
import { buildRelease, buildSnapshot, stepOf, type GitHubJob, type Release } from "../release-status.ts";
import type { Note } from "../types.ts";
import { NOW } from "./fakes.ts";
import { jobsInput, released, job, midImages, minutesAgo, run, RUNNERS, VERIFY_DONE, type Released } from "./releases.ts";

function active(): Release {
  return buildRelease({ run: run({ run_number: 172 }), jobs: midImages(), note: null, commits: null, now: NOW });
}

function done(number: number, jobs: GitHubJob[] | Released = released("success"), note: Note | null = null, conclusion = "success"): Release {
  return buildRelease({
    run: run({ run_number: number, status: "completed", conclusion, updated_at: minutesAgo(0.5) }),
    ...jobsInput(jobs),
    note,
    commits: null,
    now: NOW,
  });
}

const snapshotOf = (...releases: Release[]) =>
  buildSnapshot({ repository: "dboltbr/dbolt", workflow: "release", releases, runners: RUNNERS, now: NOW });

const reverted = (number: number) =>
  done(number, released("failure"), {
    release: `release-${number}`,
    updatedAt: minutesAgo(1),
    owner: { harness: "opencode", host: "archdev", id: "ses_pusher" },
    rollback: { outcome: "reverted", target: "dbolt-deploy", commit: "d", applied: true, commits: ["a", "b", "c"] },
    verdict: { sources: { errors5xx: { outcome: "red", reason: "errors5xx-ratio" }, sentry: { outcome: "green" } } },
  } as Note);

test("releaseBadge: em andamento, verde, revertido, falhou", () => {
  assert.deepEqual(releaseBadge(active()), { label: "em andamento", tone: "run" });
  assert.deepEqual(releaseBadge(done(171)), { label: "verde", tone: "ok" });
  assert.deepEqual(releaseBadge(reverted(170)), { label: "revertido", tone: "warn" });
  const failed = done(
    4818,
    [job("verify-production / check", "failure", [20, 1])],
    null,
    "failure",
  );
  assert.deepEqual(releaseBadge(failed), { label: "falhou", tone: "bad" });
});

test("pusherLine: agente Paseo com título, sessão OpenCode ou Claude Code pelo host", () => {
  const release = active();
  assert.equal(pusherLine(release, null, NOW), "OpenCode · archdev · há 36 min");
  const paseo = { ...release, pusher: { harness: "paseo" as const, host: "srv", id: "a1b2c3d4e5" } };
  assert.equal(pusherLine(paseo, "Aviso ao morador: push", NOW), "Paseo “Aviso ao morador: push” · há 36 min");
  assert.equal(pusherLine(paseo, null, NOW), "Paseo a1b2c3d4 · há 36 min");
  const claude = { ...release, pusher: { harness: "claude" as const, host: "archdev", id: "86117ef6" } };
  assert.equal(pusherLine(claude, null, NOW), "Claude Code · archdev · há 36 min");
  assert.equal(pusherLine({ ...release, pusher: null }, null, NOW), null);
});

test("stepDetail e pipeMeta: as linhas do mock p1b/p4a", () => {
  const release = active();
  assert.equal(stepDetail(release, stepOf(release, "verify")), "scanners · check");
  assert.equal(stepDetail(release, stepOf(release, "deploy")), "produção");
  assert.equal(stepDetail(release, stepOf(release, "tag")), "release-172");
  assert.equal(stepDetail(release, stepOf(release, "watch")), "aguardando deploy");
  assert.equal(pipeMeta(release, stepOf(release, "verify"), NOW), "23m 30s");
  assert.equal(pipeMeta(release, stepOf(release, "images"), NOW), "3/9 · 11m");
  assert.equal(pipeMeta(release, stepOf(release, "deploy"), NOW), "");
  assert.equal(pipeMeta(release, stepOf(release, "tag"), NOW), "release-172");
  assert.equal(pipeMeta(release, stepOf(release, "watch"), NOW), "");
  const green = done(171);
  assert.equal(pipeMeta(green, stepOf(green, "watch"), NOW), "verde");
  assert.equal(pipeMeta(green, stepOf(green, "tag"), NOW), "release-171");
});

test("pipeMeta: run que falhou marca a etapa e apaga as seguintes", () => {
  const failed = done(4818, [...VERIFY_DONE.slice(0, 4), job("verify-production / check", "failure", [20, 1])], null, "failure");
  assert.equal(pipeMeta(failed, stepOf(failed, "verify"), NOW), "check falhou");
  assert.equal(pipeMeta(failed, stepOf(failed, "images"), NOW), "—");
  assert.equal(pipeMeta(failed, stepOf(failed, "watch"), NOW), "—");
  assert.deepEqual(verdictBanner(failed), { tone: "bad", text: "verify-production / check falhou", link: "log" });
});

test("stepDurationMs: etapa em andamento conta do início até agora", () => {
  const release = active();
  const images = stepOf(release, "images");
  const later = new Date(NOW.getTime() + 60_000);
  assert.equal(stepDurationMs(images, later), images.durationMs! + 60_000);
  assert.equal(stepDurationMs(stepOf(release, "verify"), later), stepOf(release, "verify").durationMs);
  assert.equal(stepDurationMs(stepOf(release, "deploy"), later), null);
});

test("imageChips: publicadas e em build, depois a contagem da fila", () => {
  const { chips, hidden, queued } = imageChips(active(), 3);
  assert.deepEqual(
    chips.map((chip) => `${chip.name}:${chip.state}`),
    ["rtpengine:success", "fs-bridge:success", "vms-client-gateway:running"],
  );
  assert.equal(hidden, 1);
  assert.equal(queued, 5);
});

test("imageLanes: barras no eixo do tempo das imagens; fila tracejada", () => {
  const lanes = imageLanes(active(), NOW);
  assert.equal(lanes.length, 9);
  assert.equal(lanes[0]!.name, "api");
  assert.equal(lanes[0]!.left, 0);
  assert.equal(lanes[0]!.label, "4m 24s");
  const queued = lanes.filter((lane) => lane.state === "queued");
  assert.equal(queued.length, 5);
  assert.ok(queued.every((lane) => lane.label === "na fila" && lane.width === 12));
  assert.ok(lanes.every((lane) => lane.left >= 0 && lane.left + lane.width <= 100.0001));
});

test("imageLanes: imagens concluídas não esticam o eixo até agora", () => {
  const release = done(171);
  const lanes = imageLanes(release, new Date(NOW.getTime() + 60 * 60 * 1000));
  assert.ok(lanes.length > 0);
  assert.ok(lanes.every((lane) => lane.state === "success"));
  assert.ok(Math.max(...lanes.map((lane) => lane.left + lane.width)) > 99);
});

test("fila de runners: linhas, contagem e a dica do label", () => {
  const snapshot = snapshotOf(active());
  assert.deepEqual(
    runnerRows(snapshot.runners).map((row) => [row.name, row.detail, row.status]),
    [
      ["solid-srv", "build-push (vms-client-gateway, vms/client-gateway/Dockerfile, 48b64c18…)", "ocupado"],
      ["solid-srv-light", "", "ocioso"],
      ["unraid-amd64-dboltbr", "", "ocioso"],
    ],
  );
  assert.equal(waitingLabel(snapshot), "5 jobs aguardando");
  assert.equal(queueHint(snapshot), "Os 5 jobs restantes exigem o label solid-srv; os runners ociosos não pegam esses jobs.");
  assert.equal(queueHint(snapshotOf(done(171))), null);
});

test("vereditos e reversões: só runs terminados com palavra do vigia", () => {
  const cancelled = done(180, [job("trigger", "success", [3, 2])], null, "cancelled");
  const snapshot = snapshotOf(active(), done(171), reverted(170), cancelled);
  assert.deepEqual(
    verdictRows(snapshot).map((release) => release.number),
    [171, 170],
  );
  assert.deepEqual(
    revertRows(snapshot).map((release) => release.number),
    [170],
  );
  assert.deepEqual(verdictBanner(reverted(170)), {
    tone: "warn",
    text: "vigia reverteu no dbolt-deploy · main congelada · dona ses_push",
    link: "signals",
  });
  const blocked = { ...reverted(170), verdict: "red" as const, rollback: { outcome: "blocked", target: "dbolt-deploy", frozen: true } };
  assert.deepEqual(verdictBanner(blocked), { tone: "bad", text: "vigia vermelho · 5xx · rollback impedido · main congelada", link: "signals" });
  assert.equal(verdictBanner(active()), null);
});

test("freshness: idade do snapshot e a falha do GitHub", () => {
  const snapshot = snapshotOf(active());
  assert.deepEqual(freshness(snapshot, NOW), { text: "atualizado agora", stale: false });
  const later = new Date(NOW.getTime() + 15 * 60_000);
  assert.equal(freshness(snapshot, later).stale, true);
  assert.deepEqual(freshness({ ...snapshot, error: "tempo esgotado" }, later), {
    text: "GitHub indisponível (tempo esgotado) · dados de há 15 min",
    stale: true,
  });
});

test("inconclusivo: etapa, banner e tabela dizem o que faltou, nunca o texto de etapa aberta", () => {
  const release = {
    ...done(380, released("failure", 380)),
    signals: [
      { source: "deployment", label: "implantação", outcome: "inconclusive", reason: "pod x preso terminando no nó fdx-krl-vm" },
      { source: "sentry", label: "Sentry", outcome: "inconclusive", reason: "sentry-window-open" },
    ],
  };
  const missing = "implantação (pod x preso terminando no nó fdx-krl-vm) · Sentry (a janela do Sentry não fechou)";
  assert.equal(release.verdict, "inconclusive");
  assert.equal(stepDetail(release, stepOf(release, "watch")), `faltou ${missing}`);
  assert.equal(pipeMeta(release, stepOf(release, "watch"), NOW), "sem veredito");
  assert.deepEqual(verdictBanner(release), { tone: "muted", text: `vigia sem veredito · faltou ${missing}`, link: "signals" });
  assert.deepEqual(verdictSignals(release), { text: `faltou ${missing}`, tone: "muted" });
  const unknown = { ...release, signals: [] };
  assert.equal(stepDetail(unknown, stepOf(unknown, "watch")), "sem veredito");
  assert.deepEqual(verdictBanner(unknown), { tone: "muted", text: "vigia sem veredito", link: "signals" });
});

test("verdictSignals: a célula de sinais da tabela de vereditos", () => {
  assert.deepEqual(verdictSignals(reverted(170)), { text: "vigia reverteu no dbolt-deploy · main congelada · dona ses_push", tone: "warn" });
  assert.deepEqual(verdictSignals(done(171)), { text: "sem regressão", tone: "muted" });
  const failed = done(4818, [job("verify-production / check", "failure", [20, 1])], null, "failure");
  assert.deepEqual(verdictSignals(failed), { text: "verify-production / check falhou", tone: "bad" });
  assert.deepEqual(verdictSignals({ ...reverted(170), verdict: "red", rollback: null }), { text: "5xx · errors5xx-ratio", tone: "bad" });
  assert.deepEqual(verdictSignals({ ...reverted(170), verdict: "red", rollback: { outcome: "failed", target: "dbolt-deploy", frozen: true } }), {
    text: "5xx · errors5xx-ratio · rollback falhou · main congelada",
    tone: "bad",
  });
  assert.deepEqual(verdictSignals({ ...reverted(170), verdict: "green" }), { text: "1/2 sinais ok", tone: "muted" });
});

test("watchSessions: quem fez o push e para onde o incidente foi, uma entrada por sessão", () => {
  const red: Note = { release: "release-172", updatedAt: minutesAgo(1), owner: { harness: "opencode", host: "archdev", id: "ses_pusher" }, notified: [] };
  const release = buildRelease({
    run: run({ run_number: 172, status: "completed", conclusion: "failure" }),
    ...released("failure"),
    note: red,
    commits: null,
    handoffs: [{ role: "notified", session: { harness: "paseo", host: "srv_X", id: "agent-notified-1" }, at: minutesAgo(3) }],
    now: NOW,
  });
  const entries = watchSessions(release);
  assert.deepEqual(
    entries.map((entry) => [entry.session.id, entry.kinds]),
    [
      ["ses_pusher", ["push", "owner"]],
      ["agent-notified-1", ["notified"]],
    ],
  );
  assert.equal(watchSessionLabel(entries[0]!, "Aviso ao morador"), "push + dona · “Aviso ao morador”");
  assert.equal(watchSessionLabel(entries[1]!, null), "avisada · agente agent-no");
  assert.deepEqual(
    watchSessions(active()).map((entry) => entry.kinds),
    [["push"]],
  );
});

test("verdictMark: verde é check com círculo, sem veredito é check cinza sem círculo, falha e revert inconfundíveis", () => {
  assert.deepEqual(verdictMark(active()), { icon: "LoaderCircle", tone: "run" });
  assert.deepEqual(verdictMark(done(180)), { icon: "CircleCheck", tone: "ok" });
  assert.deepEqual(verdictMark(done(181, [...VERIFY_DONE, job("images-command / build-push-api", "failure", [5, 4])], null, "failure")), { icon: "CircleX", tone: "bad" });
  assert.deepEqual(verdictMark(done(184, released("failure"), null, "failure")), { icon: "Check", tone: "muted" }, "vigia sem veredito");
  assert.deepEqual(verdictMark(done(182, released("cancelled"), null, "cancelled")), { icon: "CircleSlash", tone: "muted" });
  assert.deepEqual(verdictMark(done(183, [job("trigger", "success", [3, 2.9])])), { icon: "CircleMinus", tone: "muted" });
});

test("releaseTooltip: em andamento repete o rótulo; terminada diz o veredito que o ícone mostra", () => {
  assert.equal(releaseTooltip(active(), NOW), "Release: r172 · img 3/9");
  assert.equal(releaseTooltip(done(184, released("failure"), null, "failure"), NOW), "Release r184 — vigia sem veredito");
  assert.equal(releaseTooltip(done(180), NOW), "Release r180 — vigia: sem regressão");
});

test("releaseRange: contíguo vira faixa, poucos espalhados viram lista", () => {
  assert.equal(releaseRange([249, 247, 248]), "#247–#249");
  assert.equal(releaseRange([246, 248]), "#246, #248");
  assert.equal(releaseRange([240, 242, 244, 246, 248]), "#240–#248");
  assert.equal(releaseRange([250]), "#250");
});

test("supersededGroup: conta e diz o que foi descartado", () => {
  const cancelled = (number: number) => done(number, released("cancelled"), null, "cancelled");
  const noop = (number: number) => done(number, [job("trigger", "success", [3, 2.9])]);
  assert.deepEqual(supersededGroup([cancelled(246), cancelled(247), cancelled(248), cancelled(249)]), {
    title: "4 lançamentos cancelados",
    range: "#246–#249",
  });
  assert.equal(supersededGroup([noop(250), noop(251)]).title, "2 lançamentos sem publicação");
  assert.equal(supersededGroup([cancelled(250), noop(251)]).title, "2 lançamentos cancelados ou sem publicação");
});

test("branchMatchesTitle: oculta branch redundante quando o título do PR apenas repete o slug", () => {
  assert.equal(branchMatchesTitle("feat/canonical-slug-urls-admin-cutover", "feat/canonical slug urls admin cutover"), true);
  assert.equal(branchMatchesTitle("feat/canonical-slug-urls-admin-cutover", "canonical-slug-urls-admin-cutover"), true);
  assert.equal(branchMatchesTitle("fix/admin_unit_detail", "fix: admin unit detail"), true);
  assert.equal(branchMatchesTitle("perf/ci-scope-and-elastic-runners", "perf(ci): gate PR/queue scopes"), false);
  assert.equal(branchMatchesTitle("", "qualquer título"), false);
});
