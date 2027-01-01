import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { checkParticipant, createVirtualRound, publishChallenge, setReady } from "../src/challenges";
import { Codeforces, CodeforcesError } from "../src/codeforces";
import { handleInteraction, historyMessage } from "../src/commands";
import { challenge, participants, sql, user } from "../src/database";
import { Discord } from "../src/discord";
import { consumeJobs, scheduledTick } from "../src/scheduler";
import type { Interaction, Message, QueuedJob, Submission, VirtualRound } from "../src/types";
import { eligibleRounds, roundOf, solvesOf } from "../src/virtual";

const round: VirtualRound = {
  contestId: 1000, name: "Test Round", contestStartTimeSeconds: 1_530_110_100,
  durationSeconds: 8100, ratings: { A: 1500, B: 2000, C: 1500 },
};

async function link(includesContests = true) {
  await sql(env.DB, `INSERT INTO users(guild_id,user_id,handle,registration_id,created_at)
    VALUES ('1','10','runner','registration',?)`, Date.now()).run();
  await sql(env.DB, `INSERT INTO cf_accounts(handle,synced_at,latest_id,includes_contests)
    VALUES ('runner',?,222,?)`, Date.now(), Number(includesContests)).run();
  return (await user(env.DB, "1", "10"))!;
}

function interaction(button?: string, userId = "10"): Interaction {
  return {
    id: crypto.randomUUID(), application_id: env.DISCORD_APPLICATION_ID, token: "test-token",
    guild_id: "1", channel_id: "2", member: { user: { id: userId, username: "tester" } },
    type: button ? 3 : 2, message: button ? { id: "public" } : undefined,
    data: button ? { custom_id: button } : { name: "virtual-participation" },
  };
}

function attempt(index: string, time: number, verdict = "OK", contestId = 1000): Submission {
  return {
    id: time, creationTimeSeconds: Math.floor(time / 1000), verdict, contestId, problem: { contestId, index },
    author: { participantType: "PRACTICE", members: [{ handle: "runner" }] },
  };
}

async function waiting() {
  const player = await link();
  const discord = new Discord(env);
  vi.spyOn(discord, "send").mockResolvedValue({ id: "public" });
  vi.spyOn(discord, "edit").mockResolvedValue({ id: "public" });
  const { id } = await createVirtualRound(env.DB, discord, "2", player, round);
  const cf = new Codeforces(env.DB);
  const submissions = vi.spyOn(cf, "contestSubmissions").mockResolvedValue([]);
  return { id, player, discord, cf, submissions };
}

async function started() {
  const start = Math.floor(Date.now() / 1000) * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const session = await waiting();
  await setReady(env.DB, session.id, "10", true, session.cf);
  await publishChallenge(env.DB, session.discord, session.id);
  session.submissions.mockClear();
  return { ...session, start, end: start + round.durationSeconds * 1000, clock };
}

it("backfills older accounts, recommends fresh rounds, and limits picking, starting and finishing to the owner", async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const player = await link(false);
  const history = vi.spyOn(Codeforces.prototype, "submissions").mockResolvedValue([
    attempt("A", now - 10_000), attempt("A", now - 20_000, "WRONG_ANSWER", 4),
  ]);
  const status = vi.spyOn(Codeforces.prototype, "contestSubmissions").mockResolvedValue([]);
  const messages: Message[] = [];
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    messages.push(JSON.parse(String(init!.body)));
    return Response.json({ id: "public" });
  });
  await handleInteraction(env, interaction());
  expect(history).toHaveBeenCalledWith("runner", 1);
  const remaining = (await eligibleRounds(env, player)).map((entry) => entry.contestId);
  expect(remaining).not.toContain(4);
  expect(remaining).not.toContain(1000);
  const picks = messages[0]!.components![0]!.components;
  expect(new Set(picks.map((button) => button.custom_id)).size).toBe(3);
  const pick = picks[0]!.custom_id!;
  await handleInteraction(env, interaction(pick, "11"));
  expect(messages.at(-1)!.flags).toBe(64);
  await handleInteraction(env, interaction(pick.replace("registration", "old")));
  expect(await env.DB.prepare("SELECT * FROM challenges").first()).toBeNull();

  await handleInteraction(env, interaction(pick));
  await handleInteraction(env, interaction(pick));
  const { challenge_id: id } = (await env.DB.prepare("SELECT challenge_id FROM challenge_locks")
    .first<{ challenge_id: string }>())!;
  const created = (await challenge(env.DB, id))!;
  const selected = roundOf(created)!;
  expect(created.status).toBe("waiting");
  expect(selected.contestId).toBe(Number(pick.split(":")[1]));
  expect(messages.some((m) => m.components?.[0]?.components.some((b) =>
    b.url?.includes(`/contestRegistration/${selected.contestId}/virtual/true`)))).toBe(true);
  const ready = `challenge:ready:${id}`;
  await handleInteraction(env, interaction(ready, "11"));
  await handleInteraction(env, { ...interaction(ready), guild_id: "other" });
  expect(status).not.toHaveBeenCalled();
  await handleInteraction(env, interaction(ready));
  expect(status).toHaveBeenCalledWith("runner", selected.contestId);
  expect((await challenge(env.DB, id))!.ends_at).toBe(now + selected.durationSeconds * 1000);

  clock.mockReturnValue(now + 60_000);
  const index = Object.keys(selected.ratings)[0]!;
  status.mockResolvedValue([attempt(index, now + 45_000, "OK", selected.contestId)]);
  await handleInteraction(env, interaction(`challenge:check:${id}`));
  expect(solvesOf((await participants(env.DB, id))[0]!)).toEqual({ [index]: 45 });
  await handleInteraction(env, interaction(`challenge:finish:${id}`, "11"));
  expect(await env.DB.prepare("SELECT * FROM rating_events").first()).toBeNull();
  await handleInteraction(env, interaction(`challenge:finish:${id}`));
  expect((await challenge(env.DB, id))!.status).toBe("complete");
  expect(messages.at(-1)!.embeds![0]!.description).toContain("0:45");
  expect(messages.at(-1)!.embeds![0]!.description).toContain("Arugo rating:");
  await handleInteraction(env, interaction(pick));
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM challenges").first()).toEqual({ count: 1 });
  expect(await env.DB.prepare("SELECT * FROM challenge_locks").first()).toBeNull();
});

it("rechecks the chosen contest at start and releases the lock if the user already attempted it", async () => {
  const { id, cf, submissions, player } = await waiting();
  submissions.mockResolvedValue([attempt("B", Date.now() - 1000, "WRONG_ANSWER")]);
  await expect(setReady(env.DB, id, "10", true, cf)).rejects.toThrow("already have submissions");
  expect((await challenge(env.DB, id))!.status).toBe("cancelled");
  expect((await eligibleRounds(env, player)).some((entry) => entry.contestId === round.contestId)).toBe(false);
  expect(await env.DB.prepare("SELECT * FROM challenge_locks").first()).toBeNull();
  expect(await env.DB.prepare("SELECT * FROM rating_events").first()).toBeNull();
});

it("auto-rates only distinct, on-time solo solves, records first solve times, and survives queue redelivery", async () => {
  const { id, start, end, clock } = await started();
  clock.mockReturnValue(end + 10_000);
  const send = vi.fn().mockResolvedValue(undefined);
  const environment = { ...env, JOBS: { sendBatch: send } as unknown as Queue<QueuedJob> };
  await scheduledTick(environment);
  const body = send.mock.calls[0]![0][0].body as QueuedJob;
  expect(body).toMatchObject({ kind: "participant", id, userId: "10" });
  const entries = [
    attempt("C", end + 1000), attempt("A", end),
    { ...attempt("B", start + 120_000), author: { participantType: "VIRTUAL", members: [{ handle: "RUNNER" }] } },
    attempt("A", start + 60_000), attempt("C", start - 1000), attempt("C", start, "WRONG_ANSWER"),
    attempt("C", start, "OK", 4), attempt("Z", start),
    { ...attempt("C", start), author: { participantType: "VIRTUAL", members: [{ handle: "other" }] } },
    { ...attempt("C", start), author: { participantType: "PRACTICE", members: [{ handle: "runner" }, { handle: "other" }] } },
  ];
  vi.mocked(fetch).mockImplementation(async (url) => String(url).includes("codeforces.com")
    ? Response.json({ status: "OK", result: entries }) : Response.json({ id: "public" }));
  const ack = vi.fn(), retry = vi.fn();
  const batch = { messages: [{ body, ack, retry }] } as unknown as MessageBatch<QueuedJob>;
  await consumeJobs(batch, environment);
  await consumeJobs(batch, environment);
  expect(ack).toHaveBeenCalledTimes(2);
  expect(retry).not.toHaveBeenCalled();
  expect(solvesOf((await participants(env.DB, id))[0]!)).toEqual({ A: 60, B: 120 });
  expect((await user(env.DB, "1", "10"))!.rating).toBe(1524);
  expect((await env.DB.prepare("SELECT old_rating,new_rating FROM rating_events").all()).results)
    .toEqual([{ old_rating: 1500, new_rating: 1524 }]);
  const history = (await historyMessage(env.DB, "1", "10", 1, "10")).embeds![0]!.description;
  expect(history).toContain("https://codeforces.com/contest/1000?locale=en");
  expect(history).toContain("2/3 solved (A 1:00, B 2:00)");
  expect(history).toContain("+24");
  expect(await env.DB.prepare("SELECT * FROM challenge_locks").first()).toBeNull();
});

it("restarts a partial scan at the deadline, then combines multiple pages before scoring", async () => {
  const { id, start, end, cf, clock, submissions } = await started();
  const page = Array.from({ length: 99 }, (_, i) => attempt("C", start + (100 - i) * 1000, "WRONG_ANSWER"));
  submissions.mockResolvedValueOnce([attempt("C", start + 200_000), ...page])
    .mockResolvedValueOnce([attempt("B", end), ...page])
    .mockResolvedValueOnce([attempt("A", start)]);
  clock.mockReturnValue(end - 1000);
  await checkParticipant(env.DB, cf, id, "10");
  clock.mockReturnValue(end + 1000);
  await checkParticipant(env.DB, cf, id, "10");
  expect(await env.DB.prepare("SELECT * FROM rating_events").first()).toBeNull();
  await checkParticipant(env.DB, cf, id, "10");
  expect(submissions.mock.calls.map((call) => call[2])).toEqual([1, 1, 101]);
  expect(solvesOf((await participants(env.DB, id))[0]!)).toEqual({ A: 0, B: 8100 });
  expect((await user(env.DB, "1", "10"))!.rating).toBe(1524);
});

it("waits for pending verdicts and voids an unverifiable result rather than deducting points", async () => {
  const { id, end, cf, clock, submissions } = await started();
  clock.mockReturnValue(end + 1000);
  submissions.mockResolvedValue([attempt("B", end - 1000, "TESTING")]);
  await checkParticipant(env.DB, cf, id, "10");
  expect((await challenge(env.DB, id))!.status).toBe("active");
  clock.mockReturnValue(end + 301_000);
  submissions.mockRejectedValue(new CodeforcesError("Offline"));
  await checkParticipant(env.DB, cf, id, "10");
  expect((await participants(env.DB, id))[0]!.outcome).toBe("void");
  expect((await user(env.DB, "1", "10"))!.rating).toBe(1500);
  expect(await env.DB.prepare("SELECT * FROM rating_events").first()).toBeNull();
  expect(await env.DB.prepare("SELECT * FROM challenge_locks").first()).toBeNull();
});

it("records a zero-solve round once even with concurrent checks and excludes it on future picks", async () => {
  const { id, player, end, cf, clock } = await started();
  clock.mockReturnValue(end + 1000);
  await Promise.all([checkParticipant(env.DB, cf, id, "10"), checkParticipant(env.DB, cf, id, "10")]);
  expect((await user(env.DB, "1", "10"))!.rating).toBe(1487);
  expect((await historyMessage(env.DB, "1", "10", 1, "10")).embeds![0]!.description).toContain("0/3 solved");
  expect((await eligibleRounds(env, player)).some((entry) => entry.contestId === round.contestId)).toBe(false);
});
