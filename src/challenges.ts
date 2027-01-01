import { Codeforces, CodeforcesError, submissionProblem } from "./codeforces";
import { challenge, participants, sql } from "./database";
import { Discord, DiscordError } from "./discord";
import { BASE_MINUTES, DURATIONS, formatRatingChange, ratingChanges, roundRatingChange } from "./rating";
import {
  UserError, errorMessage, escapeMarkdown, problemParts, problemUrl,
  type Challenge, type Message, type Outcome, type Participant, type Problem, type UserRow, type VirtualRound,
} from "./types";
import { checkRound, roundKey, roundOf, solvesOf, virtualMessage } from "./virtual";

const MINUTE = 60_000;

export async function createChallenge(
  db: D1Database, discord: Discord, guildId: string, channelId: string, creatorId: string,
  problem: Problem, minutes: number, users: UserRow[],
): Promise<Challenge> {
  if (!(DURATIONS as readonly number[]).includes(minutes)) throw new UserError("Choose 40, 60, 80, 100, or 120 minutes.");
  if (!users.length || users.length > 5 || new Set(users.map((entry) => entry.user_id)).size !== users.length) {
    throw new UserError("A challenge needs one to five different participants.");
  }
  return createSession(db, discord, guildId, channelId, creatorId, { ...problem, minutes }, users);
}

export async function createVirtualRound(
  db: D1Database, discord: Discord, channelId: string, player: UserRow, round: VirtualRound,
): Promise<Challenge> {
  const ratings = Object.values(round.ratings);
  return createSession(db, discord, player.guild_id, channelId, player.user_id, {
    id: roundKey(round.contestId), name: round.name,
    rating: Math.round(ratings.reduce((sum, value) => sum + value, 0) / ratings.length),
    minutes: BASE_MINUTES, round,
  }, [player]);
}

async function createSession(
  db: D1Database, discord: Discord, guildId: string, channelId: string, creatorId: string,
  target: { id: string; name: string; rating: number; minutes: number; round?: VirtualRound }, users: UserRow[],
): Promise<Challenge> {
  const id = crypto.randomUUID();
  const now = Date.now();
  const confirmation = target.round ? 10 * MINUTE : 30_000;
  try {
    const result = await db.batch([
      sql(db, `INSERT INTO challenges(id, guild_id, creator_id, channel_id, problem_id,
        problem_name, problem_rating, minutes, virtual_round, status, confirm_until, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
      id, guildId, creatorId, channelId, target.id, target.name, target.rating, target.minutes,
      target.round ? JSON.stringify(target.round) : null, now + confirmation, now),
      ...users.map((entry) => sql(db, `INSERT INTO participants(challenge_id, user_id, handle, rating_start)
        SELECT ?, user_id, handle, rating FROM users WHERE guild_id = ? AND user_id = ? AND registration_id = ?
          AND NOT EXISTS (SELECT 1 FROM rating_events e
            WHERE e.guild_id = users.guild_id AND e.user_id = users.user_id AND e.problem_id = ?)`,
      id, guildId, entry.user_id, entry.registration_id, target.round ? target.id : null)),
      ...users.map((entry) => sql(db, `INSERT INTO challenge_locks(guild_id, user_id, challenge_id) VALUES (?, ?, ?)`,
        guildId, entry.user_id, id)),
    ]);
    if (result.slice(1, 1 + users.length).some((entry) => entry.meta.changes !== 1)) {
      await sql(db, "DELETE FROM challenges WHERE id = ?", id).run();
      throw new UserError("The player list or round has changed. Run the command again.");
    }
  } catch (error) {
    if (/UNIQUE constraint failed: challenge_locks/i.test(errorMessage(error))) {
      throw new UserError("Someone is already in a challenge or virtual round on this server.");
    }
    throw error;
  }
  const created = (await challenge(db, id))!;
  try {
    const message = await discord.send(channelId, {
      ...challengeMessage(created, await participants(db, id)),
      nonce: `c${id.replaceAll("-", "").slice(0, 24)}`, enforce_nonce: true,
    });
    // Give everyone the full confirmation window after the message is posted.
    await sql(db, "UPDATE challenges SET message_id = ?, confirm_until = ?, dirty = 1 WHERE id = ?",
      message.id, Date.now() + confirmation, id).run();
    created.message_id = message.id;
    return created;
  } catch (error) {
    await cancelWaiting(db, id);
    throw error;
  }
}

export function challengeMessage(value: Challenge, players: Participant[]): Message {
  const round = roundOf(value);
  if (round) return virtualMessage(value, players[0]!, round);
  const waiting = value.status === "waiting";
  const cancelled = value.status === "cancelled";
  const completed = value.status === "complete" || cancelled;
  const ended = value.status === "active" && Date.now() >= value.ends_at!;
  const labels: Record<Outcome, string> = {
    pending: ended ? "Checking submissions" : "In progress",
    solved: "Solved",
    failed: "Not solved",
    gave_up: "Gave up",
    void: "No rating change",
  };
  const lines = players.map((player) => {
    const name = `<@${player.user_id}>`;
    if (cancelled) return name;
    const [loss, gain] = ratingChanges(player.rating_start, value.problem_rating, value.minutes);
    if (waiting) {
      const ready = players.length === 1 ? "" : player.ready ? " · Ready" : " · Not ready";
      return `${name} (${player.rating_start})${ready}\n+${gain} for a solve, ${loss} otherwise`;
    }
    if (player.outcome === "pending" || player.outcome === "void") {
      return `${name} (${player.rating_start}) · ${labels[player.outcome]}`;
    }
    const delta = player.outcome === "solved" ? gain : loss;
    return `${name} · ${labels[player.outcome]} · ${formatRatingChange(player.rating_start, player.rating_start + delta)}`;
  });
  let description: string | undefined;
  if (waiting) {
    const start = players.length === 1 ? "Press **Ready** to start." : "The timer starts when everyone presses **Ready**.";
    description = `${start} This invitation expires <t:${Math.floor(value.confirm_until / 1000)}:R>.`;
  } else if (cancelled) {
    description = "No rating change.";
  } else if (!completed) {
    description = ended ? "Time's up. Checking final submissions." : `Ends <t:${Math.floor(value.ends_at! / 1000)}:R>.`;
    if (players.some((player) => player.last_error)) description += "\nCouldn't check Codeforces. Retrying in a minute.";
  }
  const message: Message = {
    embeds: [{
      title: waiting ? "Challenge invitation" : cancelled ? "Challenge cancelled" : completed ? "Challenge results" : "Codeforces challenge",
      description,
      color: waiting ? 0xf59e0b : completed ? 0x64748b : 0x3b82f6,
      fields: [
        { name: "Problem", value: `[${value.problem_id}. ${escapeMarkdown(value.problem_name)}](${problemUrl(value.problem_id)})`
          + `\nRated ${value.problem_rating} · ${value.minutes} minutes` },
        { name: players.length === 1 ? "Player" : "Players", value: lines.join("\n") },
      ],
      footer: value.status === "active" ? { text: "On-time submissions count even if Codeforces judges them later." } : undefined,
    }],
    components: [],
  };
  if (waiting) {
    message.components = [{
      type: 1, components: [
        { type: 2, style: 3, label: "Ready", custom_id: `challenge:ready:${value.id}` },
        { type: 2, style: 2, label: "Not ready", custom_id: `challenge:unready:${value.id}` },
        { type: 2, style: 4, label: "Decline", custom_id: `challenge:decline:${value.id}` },
      ],
    }];
  } else if (!completed) {
    message.components = [{
      type: 1, components: [
        { type: 2, style: 1, label: "Check my result", custom_id: `challenge:check:${value.id}` },
        { type: 2, style: 4, label: "Give up", custom_id: `challenge:giveup:${value.id}`, disabled: ended },
        ...(players.some((entry) => entry.can_void && entry.outcome === "pending")
          ? [{ type: 2 as const, style: 2, label: "Cancel without penalty", custom_id: `challenge:void:${value.id}` }] : []),
      ],
    }];
  }
  return message;
}

export async function setReady(db: D1Database, id: string, userId: string, ready: boolean, cf = new Codeforces(db)): Promise<void> {
  const current = await challenge(db, id);
  if (!current || current.status !== "waiting") throw new UserError("This invitation is no longer open.");
  const round = roundOf(current);
  if (round && current.confirm_until > Date.now()) {
    if (!ready || userId !== current.creator_id) throw new UserError("Only the player who chose this round can start it.");
    const [player] = await participants(db, id);
    // A suggestion may have been left open while the user tried the contest.
    if ((await cf.contestSubmissions(player!.handle, round.contestId)).length) {
      await sql(db, `INSERT OR IGNORE INTO cf_contests(handle, contest_id)
        SELECT handle, ? FROM cf_accounts WHERE handle = ?`, round.contestId, player!.handle).run();
      await cancelWaiting(db, id);
      throw new UserError("You already have submissions in this contest. Use /virtual-participation to choose another.");
    }
  }
  const now = Date.now();
  if (current.confirm_until <= now) {
    await cancelWaiting(db, id);
    throw new UserError("The confirmation window has ended.");
  }
  const duration = round ? round.durationSeconds * 1000 : current.minutes * MINUTE;
  const results = await db.batch([
    sql(db, `UPDATE participants SET ready = ? WHERE challenge_id = ? AND user_id = ?
      AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND status = 'waiting' AND confirm_until > ?)`,
    ready ? 1 : 0, id, userId, id, now),
    sql(db, "UPDATE challenges SET version = version + 1, dirty = 1 WHERE id = ? AND status = 'waiting'", id),
    sql(db, `UPDATE challenges SET status = 'active', starts_at = ?, ends_at = ?,
      version = version + 1, dirty = 1 WHERE id = ? AND status = 'waiting' AND confirm_until > ?
      AND EXISTS (SELECT 1 FROM participants WHERE challenge_id = ?)
      AND NOT EXISTS (SELECT 1 FROM participants WHERE challenge_id = ? AND ready = 0)`,
    now, now + duration, id, now, id, id),
    sql(db, `UPDATE participants SET next_poll = ? WHERE challenge_id = ?
      AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND status = 'active' AND starts_at = ?)`,
    now + MINUTE, id, id, now),
  ]);
  if (!results[0]!.meta.changes) throw new UserError("You are not waiting to join this challenge.");
}

export async function finishVirtualRound(db: D1Database, id: string, userId: string): Promise<void> {
  const now = Date.now();
  const result = await db.batch([
    sql(db, `UPDATE challenges SET ends_at = ?, version = version + 1, dirty = 1
      WHERE id = ? AND creator_id = ? AND virtual_round IS NOT NULL AND status = 'active' AND ends_at > ?`,
    now, id, userId, now),
    sql(db, `UPDATE participants SET next_poll = ? WHERE challenge_id = ? AND user_id = ? AND outcome = 'pending'
      AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND virtual_round IS NOT NULL AND ends_at = ?)`,
    now, id, userId, id, now),
  ]);
  if (!result[0]!.meta.changes) throw new UserError("That virtual round is not running.");
}

export async function cancelWaiting(db: D1Database, id: string): Promise<void> {
  await db.batch([
    sql(db, `UPDATE challenges SET status = 'cancelled', version = version + 1, dirty = 1
      WHERE id = ? AND status = 'waiting'`, id),
    sql(db, `UPDATE participants SET outcome = 'void' WHERE challenge_id = ?
      AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND status = 'cancelled')`, id, id),
    sql(db, `DELETE FROM challenge_locks WHERE challenge_id = ?
      AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND status = 'cancelled')`, id, id),
  ]);
}

export async function resolveParticipant(
  db: D1Database, value: Challenge, player: Participant, outcome: Exclude<Outcome, "pending">,
  owner: string | null = null,
): Promise<boolean> {
  const resolution = crypto.randomUUID();
  const now = Date.now();
  const round = roundOf(value);
  const [loss, gain] = ratingChanges(player.rating_start, value.problem_rating, value.minutes);
  const delta = outcome === "void" ? 0 : round ? roundRatingChange(player.rating_start, round.ratings, solvesOf(player))
    : outcome === "solved" ? gain : loss;
  // A unique resolution claim gates every write in this transaction. A cron
  // check and a simultaneous button click cannot award or deduct twice.
  const results = await db.batch([
    sql(db, `UPDATE participants SET outcome = ?, resolution_id = ?, finished_at = ?, round_solves = ?, round_scan = NULL,
      lease_owner = NULL, lease_until = 0, last_error = NULL, can_void = 0
      WHERE challenge_id = ? AND user_id = ? AND outcome = 'pending'
      AND (? IS NULL OR lease_owner = ?)
      AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND status = 'active')`,
    outcome, resolution, now, player.round_solves, value.id, player.user_id, owner, owner, value.id),
    sql(db, `INSERT INTO rating_events(guild_id, user_id, challenge_id, problem_id, problem_name,
      old_rating, new_rating, outcome, created_at)
      SELECT ?, user_id, challenge_id, ?, ?, rating_start, rating_start + ?, ?, ?
      FROM participants WHERE challenge_id = ? AND user_id = ? AND resolution_id = ? AND outcome != 'void'`,
    value.guild_id, value.problem_id, value.problem_name, delta, outcome, now, value.id, player.user_id, resolution),
    sql(db, `UPDATE users SET rating = ? WHERE guild_id = ? AND user_id = ?
      AND EXISTS (SELECT 1 FROM participants WHERE challenge_id = ? AND user_id = ? AND resolution_id = ?)`,
    player.rating_start + delta, value.guild_id, player.user_id, value.id, player.user_id, resolution),
    sql(db, `DELETE FROM challenge_locks WHERE guild_id = ? AND user_id = ? AND challenge_id = ?
      AND EXISTS (SELECT 1 FROM participants WHERE challenge_id = ? AND user_id = ? AND resolution_id = ?)`,
    value.guild_id, player.user_id, value.id, value.id, player.user_id, resolution),
    sql(db, `UPDATE challenges SET version = version + 1, dirty = 1 WHERE id = ?
      AND EXISTS (SELECT 1 FROM participants WHERE challenge_id = ? AND user_id = ? AND resolution_id = ?)`,
    value.id, value.id, player.user_id, resolution),
    sql(db, `UPDATE challenges SET status = 'complete' WHERE id = ? AND status = 'active'
      AND NOT EXISTS (SELECT 1 FROM participants WHERE challenge_id = ? AND outcome = 'pending')`, value.id, value.id),
  ]);
  return results[0]!.meta.changes === 1;
}

export async function checkParticipant(db: D1Database, cf: Codeforces, id: string, userId: string): Promise<void> {
  const owner = crypto.randomUUID();
  const now = Date.now();
  const player = await sql(db, `UPDATE participants SET lease_owner = ?, lease_until = ?
    WHERE challenge_id = ? AND user_id = ? AND outcome = 'pending' AND lease_until <= ?
    AND EXISTS (SELECT 1 FROM challenges WHERE id = ? AND status = 'active') RETURNING *`,
  owner, now + 30_000, id, userId, now, id).first<Participant>();
  if (!player) return;
  const current = (await challenge(db, id))!;
  try {
    const round = roundOf(current);
    if (round) {
      const result = await checkRound(db, cf, current, round, player, owner);
      if (result) await resolveParticipant(db, current, { ...player, round_solves: result.solves }, result.outcome, owner);
      return;
    }
    const submissions = await cf.contestSubmissions(player.handle, problemParts(current.problem_id).contestId, player.scan_from);
    const eligible = submissions.filter((submission) => submissionProblem(submission) === current.problem_id
      && submission.creationTimeSeconds * 1000 >= current.starts_at!
      && submission.creationTimeSeconds * 1000 <= current.ends_at!);
    if (eligible.some((submission) => submission.verdict === "OK")) {
      await resolveParticipant(db, current, player, "solved", owner);
      return;
    }
    const testing = Boolean(player.saw_testing) || eligible.some((entry) => !entry.verdict || entry.verdict === "TESTING");
    const more = submissions.length === 100
      && submissions[submissions.length - 1]!.creationTimeSeconds * 1000 >= current.starts_at!;
    const ended = Date.now() >= current.ends_at!;
    if (ended && !more && !testing) {
      await resolveParticipant(db, current, player, "failed", owner);
    } else if (ended && Date.now() >= current.ends_at! + 5 * MINUTE && (more || testing)) {
      // Do not invent a loss when Codeforces cannot provide a final verdict.
      await resolveParticipant(db, current, player, "void", owner);
    } else {
      await sql(db, `UPDATE participants SET scan_from = ?, saw_testing = ?, next_poll = ?,
        last_error = NULL, can_void = 0 WHERE challenge_id = ? AND user_id = ? AND lease_owner = ? AND outcome = 'pending'`,
      more ? player.scan_from + 100 : 1, more && testing ? 1 : 0,
      Date.now() + (more ? 2100 : MINUTE), id, userId, owner).run();
      // Mark the end of a challenge visibly even while judging is pending.
      if (ended || player.last_error) {
        await sql(db, "UPDATE challenges SET dirty = 1, version = version + 1 WHERE id = ?", id).run();
      }
    }
  } catch (error) {
    if (Date.now() >= current.ends_at! + 5 * MINUTE) {
      await resolveParticipant(db, current, player, "void", owner);
    } else {
      await db.batch([
        sql(db, `UPDATE participants SET last_error = ?, can_void = ?, next_poll = ?
          WHERE challenge_id = ? AND user_id = ? AND lease_owner = ? AND outcome = 'pending'`,
        errorMessage(error), error instanceof CodeforcesError && error.allowCancellation ? 1 : 0,
        Date.now() + MINUTE, id, userId, owner),
        sql(db, "UPDATE challenges SET dirty = 1, version = version + 1 WHERE id = ?", id),
      ]);
    }
  } finally {
    await sql(db, `UPDATE participants SET lease_owner = NULL, lease_until = 0
      WHERE challenge_id = ? AND user_id = ? AND lease_owner = ?`, id, userId, owner).run();
  }
}

export async function publishChallenge(db: D1Database, discord: Discord, id: string): Promise<void> {
  const owner = crypto.randomUUID();
  const current = await sql(db, `UPDATE challenges SET publish_owner = ?, publish_until = ?
    WHERE id = ? AND dirty = 1 AND message_id IS NOT NULL AND publish_until <= ? RETURNING *`,
  owner, Date.now() + 30_000, id, Date.now()).first<Challenge>();
  if (!current?.message_id) return;
  let retryAt = 0;
  try {
    await discord.edit(current.channel_id, current.message_id, challengeMessage(current, await participants(db, id)));
    // A state change while the request was in flight must keep the message dirty.
    await sql(db, "UPDATE challenges SET dirty = 0 WHERE id = ? AND version = ? AND publish_owner = ?",
      id, current.version, owner).run();
  } catch (error) {
    if (error instanceof DiscordError && error.status === 404) {
      await sql(db, "UPDATE challenges SET message_id = NULL, dirty = 0 WHERE id = ?", id).run();
    } else {
      retryAt = Date.now() + (error instanceof DiscordError && error.status === 403 ? 15 * MINUTE : MINUTE);
      console.error("Challenge message update delayed:", errorMessage(error));
    }
  } finally {
    await sql(db, "UPDATE challenges SET publish_owner = NULL, publish_until = ? WHERE id = ? AND publish_owner = ?",
      retryAt, id, owner).run();
  }
}
