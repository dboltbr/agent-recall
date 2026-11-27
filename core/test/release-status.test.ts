import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRelease,
  buildSnapshot,
  classifyJob,
  footerLabel,
  footerRelease,
  formatAgo,
  formatDuration,
  imageName,
  pillLabel,
  progress,
  queueSummary,
  releaseForSession,
  releaseHandoffs,
  releaseIdLabel,
  releaseNumberLabel,
  releaseLabel,
  releaseMeta,
  releaseStamp,
  releaseTime,
  ReleaseSnapshotSchema,
  revertSummary,
  stepJobNames,
  stepOf,
  parseWatchProgress,
  trippedSignals,
  verdictDetail,
  type GitHubJob,
  type Release,
} from "../release-status.ts";
import type { Note } from "../types.ts";
import { NOW } from "./fakes.ts";
import { commit, jobsInput, released, job, midImages, minutesAgo, run, RUNNERS, VERIFY_DONE, type Released } from "./releases.ts";

const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function completed(number: number, jobs: GitHubJob[] | Released = released("success"), note: Note | null = null, partial = {}): Release {
  return buildRelease({
    run: run({ run_number: number, status: "completed", conclusion: "success", updated_at: minutesAgo(0.5), ...partial }),
    ...jobsInput(jobs),
    note,
    commits: null,
    now: NOW,
  });
}

function redNote(partial: Record<string, unknown> = {}): Note {
  return {
    release: "release-172",
    updatedAt: minutesAgo(1),
    owner: { harness: "opencode", host: "archdev", id: "ses_culprit", commits: ["c0ffee1"] },
    notified: [],
    verdict: {
      verdict: "red",
      missing: [],
      at: minutesAgo(2),
      sources: {
        deployment: { outcome: "green", reason: "deployment-converged" },
        errors5xx: { outcome: "red", reason: "errors5xx-ratio", value: 0.042 },
        sentry: { outcome: "pending", reason: "sentry-window-open" },
      },
    },
    ...partial,
  } as Note;
}

test("classifyJob: o mapeamento job → etapa do workflow release", () => {
  const cases: Array<[string, string | null]> = [
    ["plan", null],
    ["summary", null],
    ["verify-production / check", "verify"],
    ["verify-production / scanners", "verify"],
    ["images-command / changes", null],
    ["images-vms / announcement", null],
    ["images-fs-bridge / build-push", "images"],
    ["images-command / build-push-api", "images"],
    ["images-vms / build-push (vms-api, vms/api/Dockerfile, 9f99af52)", "images"],
    ["images-command / build-push-supporting (command-worker, command/worker/Dockerfile, 2698…", "images"],
    // images.yml: the plan's images split across three runners.
    ["images / shard 0", "images"],
    ["images / shard 2", "images"],
    ["images / announcement", null],
    ["flags", "deploy"],
    ["pins", "deploy"],
    ["wall / meta", "deploy"],
    ["console / deploy", "deploy"],
    ["desktop / package", "deploy"],
    ["marketing / announcement", "deploy"],
    ["infrastructure / check", "deploy"],
    ["mobile / android", "deploy"],
    ["previous-watch", "deploy"],
    ["previous-investigation", "deploy"],
    ["release-tag", "tag"],
    ["watch", "tag"],
  ];
  for (const [name, step] of cases) assert.equal(classifyJob(name), step, name);
});

test("imageName: argumento entre parênteses, sufixo build-push-<x>, senão o workflow", () => {
  assert.equal(imageName("images-vms / build-push (vms-api, vms/api/Dockerfile, 9f99af52)"), "vms-api");
  assert.equal(imageName("images-command / build-push-supporting (worker-netns-guard, deploy/x/Dockerfile)"), "worker-netns-guard");
  assert.equal(imageName("images-command / build-push-api"), "api");
  assert.equal(imageName("images-rtpengine / build-push"), "rtpengine");
  assert.equal(imageName("images-rtpengine / changes"), null);
  assert.equal(imageName("console / build"), null);
  assert.equal(imageName("images / shard 1"), "shard 1");
});

test("release-380: shards são as imagens, pins é implantação, o deploy conta do primeiro tier e não do previous-watch", () => {
  const jobs = [
    ...VERIFY_DONE,
    job("previous-watch", "success", [25, 24.6]),
    job("images / shard 0", "success", [12.5, 6.5]),
    job("images / shard 1", "success", [12.4, 9]),
    job("images / shard 2", "success", [12.5, 9.2]),
    job("pins", "success", [6.4, 6.1]),
    job("infrastructure / check", "success", [6.3, 4]),
    job("desktop / package", "success", [6, 0.5]),
  ];
  const release = buildRelease({ run: run({ run_number: 380 }), jobs, note: null, commits: null, now: NOW });
  assert.deepEqual([stepOf(release, "images").state, stepOf(release, "images").done, stepOf(release, "images").total], ["done", 3, 3]);
  assert.deepEqual(stepJobNames(release, "images"), ["shard 0", "shard 1", "shard 2"]);
  assert.equal(stepOf(release, "deploy").durationMs, (6.4 - 0.5) * 60_000);
  assert.deepEqual(stepJobNames(release, "deploy"), ["pins", "infrastructure", "desktop"]);
  // Only previous-watch ran so far: the deploy step is its wait.
  const waiting = buildRelease({ run: run({ run_number: 381 }), jobs: [...VERIFY_DONE, job("previous-watch", "success", [3, 2])], note: null, commits: null, now: NOW });
  assert.equal(stepOf(waiting, "deploy").durationMs, 60_000);
});

test("inconclusivo diz o que faltou, do check run do vigia (sem nota)", () => {
  const view = {
    schema: 1,
    phase: "done",
    verdict: "inconclusive",
    deadline: "2026-11-02T21:19:15Z",
    windowEndsAt: null,
    sources: [
      { name: "deployment", outcome: "inconclusive", reason: "deployment-evidence", detail: "bouncer 2/3 com o digest novo; pod bouncer-9bchs preso terminando no nó fdx-krl-vm desde 20:43 UTC (nó fora do ar?)" },
      { name: "sentry", outcome: "inconclusive", reason: "sentry-window-open", issues: 0 },
    ],
  };
  const check = { id: 1, external_id: "1:1", started_at: minutesAgo(30), output: { text: "```json\n" + JSON.stringify(view) + "\n```" } };
  const progress = parseWatchProgress(check as Parameters<typeof parseWatchProgress>[0]);
  const release = buildRelease({
    run: run({ run_number: 380, status: "completed", conclusion: "success", updated_at: minutesAgo(0.5) }),
    ...jobsInput(released("failure", 380)),
    note: null,
    commits: null,
    progress,
    now: NOW,
  });
  assert.equal(release.verdict, "inconclusive");
  assert.equal(
    verdictDetail(release),
    "sem veredito · faltou implantação (bouncer 2/3 com o digest novo; pod bouncer-9bchs preso terminando no nó fdx-krl-vm desde 20:43 UTC (nó fora do ar?)) · Sentry (a janela do Sentry não fechou)",
  );
  // A snapshot written before `detail` existed reads its reason code in pt-BR.
  const old = { ...release, signals: [{ source: "deployment", label: "implantação", outcome: "inconclusive", reason: "flux-candidate-convergence" }] };
  assert.equal(verdictDetail(old), "sem veredito · faltou implantação (o Flux não aplicou a release)");
  assert.equal(verdictDetail({ ...release, signals: [] }), "sem veredito");
  // The issue count rides after the code; the code still reads in pt-BR.
  const counted = { ...release, signals: [{ source: "sentry", label: "Sentry", outcome: "inconclusive", reason: "sentry-window-open · 1 issue nova" }] };
  assert.equal(verdictDetail(counted), "sem veredito · faltou Sentry (a janela do Sentry não fechou · 1 issue nova)");
});

test("release em andamento: verificação feita, imagens 3/9, resto pendente", () => {
  const release = buildRelease({ run: run({ run_number: 172 }), jobs: midImages(), note: null, commits: null, now: NOW });
  assert.equal(release.name, "release-172");
  assert.equal(release.status, "running");
  assert.equal(release.verdict, null);
  assert.equal(release.current, "images");
  assert.deepEqual(
    release.steps.map((step) => step.state),
    ["done", "running", "pending", "pending", "pending"],
  );
  const verify = stepOf(release, "verify");
  assert.equal(verify.durationMs, (35.5 - 12) * 60_000);
  const images = stepOf(release, "images");
  assert.equal(images.done, 3);
  assert.equal(images.total, 9, "a build pulada fica fora do total");
  assert.equal(images.durationMs, 11.4 * 60_000, "conta até agora");
  assert.equal(pillLabel(release), "r172 · img 3/9");
  assert.equal(releaseLabel(release), "r172");
  assert.deepEqual(stepJobNames(release, "verify"), ["scanners", "check"]);
  assert.deepEqual(stepJobNames(release, "images").slice(0, 4), ["api", "rtpengine", "fs-bridge", "vms-client-gateway"]);
  assert.ok(Math.abs(progress(release) - (1 + 3 / 9) / 5) < 1e-9);
});

test("veredito verde: o watch passou", () => {
  const release = completed(171);
  assert.equal(release.verdict, "green");
  assert.equal(release.tag, "release-171");
  assert.equal(release.current, null);
  assert.deepEqual(
    release.steps.map((step) => step.state),
    ["done", "done", "done", "done", "done"],
  );
  assert.equal(pillLabel(release), "r171 · verde");
  assert.equal(pillLabel(release, NOW, false), "r171", "o ícone diz o veredito; o rótulo fica só com a release");
  assert.equal(progress(release), 1);
});

test("falhou: a etapa que falhou, as seguintes puladas, mesmo nome `rN` sem PR", () => {
  const jobs = [
    job("trigger", "success", [24, 23.9]),
    job("verify-production / qlty", "success", [23, 22]),
    job("verify-production / check", "failure", [23, 1]),
  ];
  const release = completed(4818, jobs, null, { conclusion: "failure" });
  assert.equal(release.verdict, "failed");
  assert.equal(release.failedJob?.name, "verify-production / check");
  assert.equal(stepOf(release, "verify").failedJob, "verify-production / check");
  assert.deepEqual(
    release.steps.map((step) => step.state),
    ["failed", "skipped", "skipped", "skipped", "skipped"],
  );
  assert.equal(releaseLabel(release), "r4818");
  assert.equal(verdictDetail(release), "verify-production / check falhou");
});

test("nova tentativa conta só os jobs executados nela, preservando os reaproveitados", () => {
  const jobs = [
    job("verify-production / qlty", "success", [23, 22]),
    job("verify-production / check", "failure", [10, 1]),
  ];
  const release = completed(305, jobs, null, { conclusion: "failure", run_attempt: 2, run_started_at: minutesAgo(11) });
  const verify = stepOf(release, "verify");
  assert.equal(verify.durationMs, 9 * 60_000);
  assert.equal(verify.state, "failed");
  assert.deepEqual(stepJobNames(release, "verify"), ["qlty", "check"]);
});

test("revertido: rollback `reverted` no dbolt-deploy, main congelada, sinais disparados primeiro", () => {
  const note = redNote({ rollback: { outcome: "reverted", target: "dbolt-deploy", commit: "r3v", applied: true, commits: ["a", "b", "c"] } });
  const release = completed(172, released("failure"), note);
  assert.equal(release.verdict, "reverted");
  assert.deepEqual(release.revert, { commits: ["a", "b", "c"], commit: "r3v" });
  assert.deepEqual(release.rollback, { outcome: "reverted", target: "dbolt-deploy", frozen: true });
  assert.equal(revertSummary(release), "vigia reverteu no dbolt-deploy · main congelada · dona ses_culp", "sem entrega deste host: só o nome");
  const told = buildRelease({
    run: run({ run_number: 172, status: "completed", conclusion: "success" }),
    ...released("failure"),
    note,
    commits: null,
    handoffs: [{ role: "owner", session: { harness: "opencode", host: "archdev", id: "ses_culprit" }, at: minutesAgo(0.5) }],
    now: NOW,
  });
  assert.equal(revertSummary(told), "vigia reverteu no dbolt-deploy · main congelada · agente avisado");
  assert.deepEqual(
    release.signals.map((signal) => [signal.label, signal.outcome]),
    [
      ["5xx", "red"],
      ["Sentry", "pending"],
      ["implantação", "green"],
    ],
  );
  assert.deepEqual(
    trippedSignals(release).map((signal) => signal.reason),
    ["errors5xx-ratio"],
  );
  assert.equal(release.sessions.some((session) => session.id === "ses_culprit"), false, "o dono da nota é handoff, não sessão da faixa");
});

test("revertido: flags na main, aviso que falhou, sem dono e liberado pela correção verde", () => {
  const flags = completed(
    172,
    released("failure"),
    redNote({ rollback: { outcome: "reverted", target: "main", commits: ["a"] }, recall: { reason: "x" } }),
  );
  assert.equal(flags.verdict, "reverted");
  assert.equal(revertSummary(flags), "vigia reverteu as flags na main · main congelada · aviso ao agente falhou");
  const ownerless = completed(172, released("failure"), redNote({ owner: null, rollback: { outcome: "reverted", target: "dbolt-deploy" }, resolvedBy: "release-173" }));
  assert.equal(revertSummary(ownerless), "vigia reverteu no dbolt-deploy · sem dono");
  const drill = completed(172, released("failure"), redNote({ drill: true, rollback: { outcome: "reverted", target: "dbolt-deploy" } }));
  assert.equal(drill.rollback?.frozen, false, "ensaio não congela");
});

test("vermelho sem reversão: rollback impedido ou falho e main congelada; nota antes do fim da run já dá veredito", () => {
  const red = completed(172, released("failure"), redNote());
  assert.equal(red.verdict, "red");
  assert.equal(red.rollback, null);
  assert.equal(verdictDetail(red), "vigia vermelho · 5xx");
  const blocked = completed(172, released("failure"), redNote({ rollback: { outcome: "blocked", target: "dbolt-deploy", reason: "irreversible", findings: [{}] } }));
  assert.equal(blocked.verdict, "red");
  assert.equal(blocked.revert, null);
  assert.equal(verdictDetail(blocked), "vigia vermelho · 5xx · rollback impedido · main congelada");
  const failed = completed(172, released("failure"), redNote({ rollback: { outcome: "failed", target: "dbolt-deploy" }, resolvedBy: "release-173" }));
  assert.equal(verdictDetail(failed), "vigia vermelho · 5xx · rollback falhou");
  const live = buildRelease({ run: run({ run_number: 173 }), jobs: released("success").jobs, note: redNote(), commits: null, now: NOW });
  assert.equal(live.status, "running");
  assert.equal(live.verdict, "red");
});

test("inconclusivo, cancelado e sem publicação", () => {
  assert.equal(completed(170, released("failure"), null, { conclusion: "failure" }).verdict, "inconclusive");
  const cancelled = completed(188, midImages().map((j) => (j.status === "completed" ? j : { ...j, status: "completed", conclusion: "cancelled" })), null, {
    conclusion: "cancelled",
  });
  assert.equal(cancelled.verdict, "cancelled");
  assert.equal(releaseLabel(cancelled), "r188");
  const paused = completed(189, [job("trigger", "success", [3, 2.8]), job("flags", "skipped", [2.8, 2.8])]);
  assert.equal(paused.verdict, "none");
  assert.deepEqual(new Set(paused.steps.map((step) => step.state)), new Set(["skipped"]));
});

test("factory: nota com veredito green, inconclusive ou pending não vira vigia vermelho nem incidente", () => {
  const jobs = [
    ...VERIFY_DONE,
    job("previous-investigation", "success", [20, 19]),
    job("images / shard 0", "success", [19, 15]),
    job("pins", "success", [15, 14]),
    job("release-tag", "success", [14, 13.8]),
  ];
  const greenNote: Note = {
    ...redNote(),
    release: "release-582",
    verdict: {
      verdict: "green",
      at: minutesAgo(0.2),
      sources: {
        deployment: { outcome: "green", reason: "Flux e workloads convergiram na revisão publicada" },
        sentry: { outcome: "green", reason: "Janela Sentry concluída" },
      },
    },
  } as Note;
  const green = buildRelease({ run: run({ run_number: 582, status: "completed", conclusion: "success", updated_at: minutesAgo(13.8) }), jobs, note: greenNote, commits: null, now: NOW });
  assert.equal(green.status, "completed");
  assert.equal(green.verdict, "green");
  assert.equal(stepOf(green, "watch").state, "done");
  assert.equal(verdictDetail(green), "vigia sem regressão");
  assert.deepEqual(green.handoffs, []);

  const observingNote: Note = {
    ...redNote(),
    release: "release-583",
    state: "observing",
    verdict: {
      verdict: "pending",
      at: minutesAgo(1),
      sources: {
        deployment: { outcome: "green", reason: "Flux e workloads convergiram" },
      },
    },
  } as unknown as Note;
  const observing = buildRelease({ run: run({ run_number: 583, status: "completed", conclusion: "success", updated_at: minutesAgo(5) }), jobs, note: observingNote, commits: null, now: NOW });
  assert.equal(observing.status, "running");
  assert.equal(observing.current, "watch");
  assert.equal(observing.verdict, null);
  assert.equal(stepOf(observing, "watch").state, "running");
});

test("quem fez o push: trailer do head commit, senão o trailer mais novo da faixa", () => {
  const commits = [
    commit("c1", "feat(a): um", "paseo/srv_X/agent-old"),
    commit("c2", "fix(b): dois"),
    commit("c3", "test(c): três", "opencode/archdev/ses_pusher"),
  ];
  const withTrailer = buildRelease({ run: run({ run_number: 172 }), jobs: midImages(), note: null, commits, now: NOW });
  assert.deepEqual(withTrailer.pusher, { harness: "opencode", host: "archdev", id: "ses_pusher" });
  assert.deepEqual(
    withTrailer.sessions.map((session) => session.id),
    ["agent-old", "ses_pusher"],
  );
  const flux = buildRelease({
    run: run({ run_number: 172, head_commit: { message: "Update from image update automation" } }),
    jobs: midImages(),
    note: null,
    commits: commits.slice(0, 2),
    now: NOW,
  });
  assert.equal(flux.pusher?.id, "agent-old");
  assert.equal(flux.title, "Update from image update automation");
});

function snapshotOf(...releases: Release[]) {
  return buildSnapshot({ repository: "dboltbr/dbolt", workflow: "release", releases, runners: RUNNERS, now: NOW });
}

test("pílula: release ativa primeiro, senão a mais recente da sessão no histórico (e nunca de outro host ou cancelada)", () => {
  const commits = (session: string) => [commit("c", "x", session)];
  const old = buildRelease({
    run: run({ run_number: 170, status: "completed", conclusion: "success" }),
    ...released("success"),
    note: null,
    commits: commits("paseo/srv_X/agent-170"),
    now: NOW,
  });
  const last = buildRelease({
    run: run({ run_number: 171, status: "completed", conclusion: "success", head_commit: null }),
    ...released("success"),
    note: null,
    commits: commits("paseo/srv_X/agent-171"),
    now: NOW,
  });
  const cancelled = buildRelease({
    run: run({ run_number: 173, status: "completed", conclusion: "cancelled", head_commit: null }),
    jobs: [job("trigger", "cancelled", [1, 1])],
    note: null,
    commits: commits("paseo/srv_X/agent-cancelled"),
    now: NOW,
  });
  const active = buildRelease({ run: run({ run_number: 174, head_commit: null }), jobs: midImages(), note: null, commits: commits("paseo/srv_X/agent-174"), now: NOW });
  const snapshot = snapshotOf(old, last, cancelled, active);
  assert.equal(releaseForSession(snapshot, { harness: "paseo", host: "srv_X", id: "agent-174" }, NOW)?.number, 174);
  assert.equal(releaseForSession(snapshot, { harness: "paseo", host: "srv_X", id: "agent-171" }, NOW)?.number, 171);
  assert.equal(releaseForSession(snapshot, { harness: "paseo", host: "srv_X", id: "agent-170" }, NOW)?.number, 170);
  assert.equal(releaseForSession(snapshot, { harness: "paseo", host: "srv_X", id: "agent-cancelled" }, NOW), null);
  assert.equal(releaseForSession(snapshot, { harness: "paseo", host: "srv_Y", id: "agent-174" }, NOW), null);
});

test("release publicada sem nota da factory nem job watch vira verdict published (não none)", () => {
  const jobs = [
    job("previous-investigation", "success", [10, 9.5]),
    job("images / shard 0", "success", [9.5, 5]),
    job("pins", "success", [5, 4]),
    job("release-tag", "success", [4, 3.8]),
  ];
  const release = buildRelease({
    run: run({ run_number: 693, status: "completed", conclusion: "success", updated_at: minutesAgo(3) }),
    jobs,
    note: null,
    commits: null,
    now: NOW,
  });
  assert.equal(release.verdict, "published");
  assert.equal(release.tag, "release-693");
  assert.equal(verdictDetail(release), "publicado em produção");
  assert.equal(pillLabel(release), "r693 · publicado");
});

test("rodapé: a ativa; depois o último veredito por 2 h; depois nada", () => {
  const done = completed(171);
  assert.equal(footerRelease(snapshotOf(done), NOW)?.number, 171);
  assert.equal(footerRelease(snapshotOf(done), later(119))?.number, 171);
  assert.equal(footerRelease(snapshotOf(done), later(121)), null);
  const active = buildRelease({ run: run({ run_number: 172 }), jobs: midImages(), note: null, commits: null, now: NOW });
  assert.equal(footerRelease(snapshotOf(done, active), later(500))?.number, 172);
  const waiting = buildRelease({ run: run({ run_number: 173, status: "queued" }), jobs: [], note: null, commits: null, now: NOW });
  assert.equal(waiting.status, "queued");
  assert.equal(footerRelease(snapshotOf(done, active, waiting), NOW)?.number, 172);
  assert.equal(footerRelease(snapshotOf(done, waiting), NOW)?.number, 173);
});

test("snapshot: runners self-hosted com o job em execução, fila por label, contrato Zod", () => {
  const active = buildRelease({ run: run({ run_number: 172 }), jobs: midImages(), note: null, commits: null, now: NOW });
  const snapshot = snapshotOf(completed(171), active);
  assert.deepEqual(
    snapshot.releases.map((release) => release.number),
    [172, 171],
  );
  assert.deepEqual(
    snapshot.runners.map((runner) => runner.name),
    ["solid-srv", "solid-srv-light", "unraid-amd64-dboltbr"],
  );
  assert.match(snapshot.runners[0]!.job ?? "", /vms-client-gateway/);
  assert.equal(snapshot.queued.length, 5);
  assert.equal(queueSummary(snapshot), "5 na fila — runner solid-srv ocupado");
  assert.deepEqual(ReleaseSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot))), snapshot);
});

test("formatação pt-BR de durações e tempo relativo", () => {
  assert.equal(formatDuration(36_000), "36s");
  assert.equal(formatDuration((24 * 60 + 8) * 1000), "24m 08s");
  assert.equal(formatDuration(64 * 60_000), "1h 04m");
  assert.equal(formatDuration(null), "");
  assert.equal(formatAgo(minutesAgo(36), NOW), "há 36 min");
  assert.equal(formatAgo(minutesAgo(150), NOW), "há 2 h");
  assert.equal(VERIFY_DONE.length, 4);
});

test("releaseStamp, releaseTime, releaseLabel e releaseMeta: PR pelo nome da branch, sem data no rótulo", () => {
  assert.equal(releaseStamp("2026-10-28T17:49:30Z"), "28/10 14:49");
  assert.equal(releaseStamp("2026-10-28T02:05:00Z"), "27/10 23:05", "antes das 3 h UTC ainda é o dia anterior");
  assert.equal(releaseStamp("2026-10-28T03:00:00Z"), "28/10 00:00", "meia-noite em h23, não 24:00");
  assert.equal(releaseStamp(null), "");
  assert.equal(releaseStamp("não é data"), "");
  assert.equal(releaseTime("2026-10-28T17:49:30Z"), "14:49");
  assert.equal(releaseTime(null), "");
  assert.equal(releaseLabel({ number: 190 }), "r190");
  assert.equal(releaseIdLabel({ number: 712, prs: [{ number: 275, branch: "eng-1017-ksm-deleting" }] }), "#275 eng-1017-ksm-deleting");
  assert.equal(releaseNumberLabel({ number: 712, prs: [{ number: 275, branch: "eng-1017-ksm-deleting" }] }), "#275");
  assert.equal(releaseNumberLabel({ number: 712 }), "r712");
  assert.equal(
    releaseIdLabel({
      number: 712,
      prs: [
        { number: 275, branch: "eng-1017-ksm-deleting" },
        { number: 274, branch: "fix-review-recheck-batches" },
      ],
    }),
    "#275 eng-1017-ksm-deleting +1",
  );
  assert.equal(releaseMeta({ number: 190, startedAt: "2026-10-28T17:49:00Z", createdAt: "2026-10-28T17:48:00Z" }), "release #190 · 14:49");
  assert.equal(releaseMeta({ number: 190, startedAt: null, createdAt: "2026-10-28T17:48:00Z" }), "release #190 · 14:48", "sem início usa a criação");
  assert.equal(releaseMeta({ number: 190, startedAt: null, createdAt: "" }), "release #190");
});

test("release moderna sem verify-production: verify já nasce skipped, current vai direto para images e footer usa PR", () => {
  const release = buildRelease({
    run: run({ run_number: 712 }),
    jobs: [
      job("plan", "success", [5, 4.8]),
      job("images / shard 1", "success", [4.8, 3]),
      job("images / shard 2", "running", [4.8]),
      job("images / shard 3", "queued"),
    ],
    prs: [{ number: 275, branch: "eng-1017-ksm-deleting", url: "https://gh/pr/275" }],
    note: null,
    commits: null,
    now: NOW,
  });
  assert.equal(stepOf(release, "verify").state, "skipped");
  assert.equal(release.current, "images");
  assert.equal(pillLabel(release, NOW), "#275 eng-1017-ksm-deleting · img 1/3");
  assert.equal(pillLabel(release, NOW, false), "#275 eng-1017-ksm-deleting · img 1/3", "em andamento a etapa fica mesmo sem a palavra do veredito");
  assert.equal(footerLabel(release, NOW, 0), "#275 eng-1017-ksm-deleting · img 1/3");
  assert.equal(footerLabel(release, NOW, 1), "#275 eng-1017-ksm-deleting · img 1/3 (+1)");
  assert.ok(Math.abs(progress(release) - (1 / 3) / 4) < 1e-9, "progresso conta só as 4 etapas reais");
});

test("releaseStamp sem fuso no runtime: deslocamento fixo UTC−3", async () => {
  const original = Intl.DateTimeFormat;
  // A runtime that ignores `timeZone` (Hermes): resolvedOptions reports UTC.
  const ignoring = function (locale?: string, options?: Intl.DateTimeFormatOptions) {
    const format = new original(locale, { ...options, timeZone: "UTC" });
    return format;
  } as unknown as typeof Intl.DateTimeFormat;
  Intl.DateTimeFormat = ignoring;
  try {
    const fresh = (await import(`../release-status.ts?fallback=${Date.now()}`)) as typeof import("../release-status.ts");
    assert.equal(fresh.releaseStamp("2026-10-28T17:49:30Z"), "28/10 14:49");
    assert.equal(fresh.releaseStamp("2026-10-28T02:05:00Z"), "27/10 23:05");
  } finally {
    Intl.DateTimeFormat = original;
  }
});

test("releaseHandoffs: chamados entregues primeiro, depois o dono e os avisados da nota, sem repetir", () => {
  const at = (minutes: number) => minutesAgo(minutes);
  const note = redNote({
    owner: { harness: "paseo", host: "srv_X", id: "agent-owner" },
    notified: [
      { harness: "opencode", host: "archdev", id: "ses_culprit" },
      { harness: "opencode", host: "archdev", id: "ses_other" },
    ],
  });
  const handoffs = releaseHandoffs(note, [
    { role: "owner", session: { harness: "paseo", host: "srv_X", id: "agent-owner" }, at: at(1) },
    { role: "notified", session: { harness: "opencode", host: "archdev", id: "ses_culprit" }, at: at(5) },
  ]);
  assert.deepEqual(
    handoffs.map((handoff) => [handoff.role, handoff.session.id, handoff.at !== null]),
    [
      ["notified", "ses_culprit", true],
      ["owner", "agent-owner", true],
      ["notified", "ses_other", false],
    ],
  );
  assert.deepEqual(releaseHandoffs(null, [{ role: "owner", session: { harness: "paseo", host: "h", id: "a" }, at: at(1) }]), []);
  const release = completed(172, released("failure"), note);
  assert.deepEqual(
    release.handoffs.map((handoff) => handoff.role),
    ["owner", "notified", "notified"],
  );
  assert.equal(release.sessions.some((session) => session.id === "ses_other"), false, "handoff não vira sessão do range");
});

test("cartão salvo antes de `handoffs` ainda passa no schema", () => {
  const release = completed(171);
  const { handoffs: _drop, ...old } = release;
  const snapshot = ReleaseSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshotOf(old as Release))));
  assert.deepEqual(snapshot.releases[0]!.handoffs, []);
});
