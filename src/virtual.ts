import { Catalog, sampleRecentProblems } from "./catalog";
import { Codeforces, ensureFreshAccounts, submissionProblem } from "./codeforces";
import { sql } from "./database";
import { messageLink } from "./discord";
import { formatRatingChange, ratingColor, roundRatingChange } from "./rating";
import {
  UserError, contestUrl, escapeMarkdown, problemUrl,
  type Challenge, type Env, type Message, type Participant, type UserRow, type VirtualRound,
} from "./types";

export function roundKey(contestId: number): string {
  return `round:${contestId}`;
}

export function roundOf(value: Pick<Challenge, "virtual_round">): VirtualRound | null {
  return value.virtual_round ? JSON.parse(value.virtual_round) : null;
}

// Problem index -> elapsed seconds at the first accepted submission.
export type RoundSolves = Record<string, number>;

export function solvesOf(player: Pick<Participant, "round_solves">): RoundSolves {
  return player.round_solves ? JSON.parse(player.round_solves) : {};
}

interface RoundScan {
  startedAt: number;
  solves: RoundSolves;
  pending: string[];
}

export async function checkRound(
  db: D1Database, cf: Codeforces, value: Challenge, round: VirtualRound, player: Participant, owner: string,
): Promise<{ outcome: "solved" | "failed" | "void"; solves: string | null } | null> {
  const start = value.starts_at!, end = value.ends_at!;
  const now = Date.now();
  let page: RoundScan | null = player.round_scan ? JSON.parse(player.round_scan) : null;
  // A final scan must start at page one *after* the deadline. Earlier polls can
  // miss last-second submissions, and judgements can change between scans.
  if (page && page.startedAt < end && now >= end) page = null;
  const from = page ? player.scan_from : 1;
  const scan: RoundScan = page ?? { startedAt: now, solves: {}, pending: [] };
  const submissions = await cf.contestSubmissions(player.handle, round.contestId, from);
  for (const submission of submissions) {
    const time = submission.creationTimeSeconds * 1000;
    const index = submission.problem.index;
    if (time < start || time > end || !Object.hasOwn(round.ratings, index)
      || (submission.contestId !== undefined && submission.contestId !== round.contestId)
      || submissionProblem(submission) !== `${round.contestId}${index}`) continue;
    const author = submission.author;
    if (author && (author.members.length !== 1 || author.members[0]!.handle.toLowerCase() !== player.handle.toLowerCase()
      || !["PRACTICE", "VIRTUAL"].includes(author.participantType))) continue;
    if (submission.verdict === "OK") {
      const seconds = Math.floor((time - start) / 1000);
      scan.solves[index] = Math.min(scan.solves[index] ?? seconds, seconds);
    } else if (!submission.verdict || submission.verdict === "TESTING") {
      if (!scan.pending.includes(index)) scan.pending.push(index);
    }
  }
  const more = submissions.length === 100 && submissions[99]!.creationTimeSeconds * 1000 >= start;
  const testing = scan.pending.some((index) => !Object.hasOwn(scan.solves, index));
  const solves = more ? player.round_solves : JSON.stringify(scan.solves);
  if (scan.startedAt >= end) {
    if (!more && !testing) return { outcome: Object.keys(scan.solves).length ? "solved" : "failed", solves };
    if (Date.now() >= end + 5 * 60_000) return { outcome: "void", solves };
  }
  const next = Date.now() + (more ? 2100 : 60_000);
  const updates = [
    sql(db, `UPDATE participants SET round_solves = ?, round_scan = ?, scan_from = ?, next_poll = ?,
      last_error = NULL, can_void = 0 WHERE challenge_id = ? AND user_id = ? AND lease_owner = ? AND outcome = 'pending'`,
    solves, more ? JSON.stringify(scan) : null, more ? from + 100 : 1, scan.startedAt < end ? Math.min(next, end) : next,
    value.id, player.user_id, owner),
  ];
  if (solves !== player.round_solves || player.last_error || now >= end) {
    updates.push(sql(db, "UPDATE challenges SET version = version + 1, dirty = 1 WHERE id = ?", value.id));
  }
  await db.batch(updates);
  return null;
}

export async function eligibleRounds(env: Env, player: UserRow): Promise<VirtualRound[]> {
  const [rounds, submissions, events] = await Promise.all([
    new Catalog(env.ASSETS).rounds(),
    sql(env.DB, "SELECT contest_id FROM cf_contests WHERE handle = ?", player.handle).all<{ contest_id: number }>(),
    sql(env.DB, "SELECT problem_id FROM rating_events WHERE guild_id = ? AND user_id = ?",
      player.guild_id, player.user_id).all<{ problem_id: string }>(),
  ]);
  const seen = new Set(submissions.results.map((entry) => entry.contest_id));
  const rated = new Set(events.results.map((entry) => entry.problem_id));
  return rounds.filter(({ contestId, ratings }) => !seen.has(contestId) && !rated.has(roundKey(contestId))
    && !Object.keys(ratings).some((index) => rated.has(`${contestId}${index}`)));
}

export async function recommendRounds(env: Env, cf: Codeforces, player: UserRow, channelId: string): Promise<Message> {
  const active = await sql(env.DB, `SELECT c.* FROM challenge_locks l JOIN challenges c ON c.id = l.challenge_id
    WHERE l.guild_id = ? AND l.user_id = ?`, player.guild_id, player.user_id).first<Challenge>();
  if (active) {
    const kind = active.virtual_round ? "virtual round" : "challenge";
    const link = active.message_id && active.channel_id === channelId
      ? ` [Open ${kind}](${messageLink(player.guild_id, channelId, active.message_id)})` : "";
    return { content: `<@${player.user_id}> is already in a ${kind} on this server.${link}` };
  }
  await ensureFreshAccounts(env.DB, cf, [player.handle], true);
  const rounds = await eligibleRounds(env, player);
  if (!rounds.length) throw new UserError("No rounds left to try. The list updates daily.");
  const near = rounds.filter((round) => Object.values(round.ratings).some((rating) => Math.abs(rating - player.rating) <= 200));
  const choices = sampleRecentProblems(near.length >= 3 ? near : rounds, 3)
    .map((round, index) => ({ round, label: "ABC"[index] }));
  return {
    embeds: [{
      title: `Virtual rounds for ${player.handle}`,
      description: `Only <@${player.user_id}> can pick a round. The timer starts when they press **Start round**.`,
      color: ratingColor(player.rating),
      fields: choices.map(({ round, label }) => ({
        name: `${label}. ${round.name}`,
        value: `${Object.keys(round.ratings).length} problems, ${round.durationSeconds / 60} minutes`,
      })),
      footer: { text: "Rated on Arugo only." },
    }],
    components: [{
      type: 1, components: choices.map(({ round, label }) => ({
        type: 2, style: 1, label: `Pick ${label}`,
        custom_id: `virtual:${round.contestId}:${player.user_id}:${player.registration_id}`,
      })),
    }],
  };
}

export function roundSummary(round: VirtualRound, solves: RoundSolves): string {
  const indices = Object.keys(round.ratings);
  const times = indices.filter((index) => Object.hasOwn(solves, index)).map((index) => `${index} ${elapsed(solves[index]!)}`);
  return `${times.length}/${indices.length} solved` + (times.length ? ` (${times.join(", ")})` : "");
}

function elapsed(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function virtualMessage(value: Challenge, player: Participant, round: VirtualRound): Message {
  const waiting = value.status === "waiting";
  const active = value.status === "active";
  const ended = active && Date.now() >= value.ends_at!;
  const indices = Object.keys(round.ratings);
  const solves = solvesOf(player);
  const components: Message["components"] = [];
  const lines = [
    `**${escapeMarkdown(round.name)}**`,
    `<@${player.user_id}> (${escapeMarkdown(player.handle)})`,
  ];
  if (waiting) {
    lines.push(`${indices.length} problems, ${round.durationSeconds / 60} minutes`,
      `Arugo rating: **${player.rating_start}**. Unsolved problems count as losses.`, "",
      "Practice submissions count. If you also register on Codeforces, start both timers together.",
      `This invitation expires <t:${Math.floor(value.confirm_until / 1000)}:R>.`);
    components.push({
      type: 1, components: [
        { type: 2, style: 3, label: "Start round", custom_id: `challenge:ready:${value.id}` },
        { type: 2, style: 2, label: "Cancel", custom_id: `challenge:decline:${value.id}` },
        { type: 2, style: 5, label: "Register on Codeforces (optional)",
          url: `https://codeforces.com/contestRegistration/${round.contestId}/virtual/true?locale=en` },
      ],
    });
  } else if (value.status === "cancelled") {
    lines.push("No rating change.");
  } else {
    lines.push("", `**${Object.keys(solves).length}/${indices.length} solved**`,
      indices.map((index) => {
        const link = `[${index}](${problemUrl(`${round.contestId}${index}`)})`;
        return Object.hasOwn(solves, index) ? `${link} (${elapsed(solves[index]!)})` : link;
      }).join(" | "));
    if (active) {
      lines.push(ended ? "Time's up. Checking final submissions."
        : `Ends <t:${Math.floor(value.ends_at! / 1000)}:R>. Finishing early still counts toward your rating.`);
      if (player.last_error) lines.push("Couldn't check Codeforces. Retrying in a minute.");
      components.push({
        type: 1, components: [
          { type: 2, style: 5, label: "Open contest", url: contestUrl(round.contestId) },
          { type: 2, style: 1, label: "Check progress", custom_id: `challenge:check:${value.id}` },
          { type: 2, style: 4, label: "Finish early", custom_id: `challenge:finish:${value.id}`, disabled: ended },
          ...(player.can_void
            ? [{ type: 2 as const, style: 2, label: "Cancel without penalty", custom_id: `challenge:void:${value.id}` }] : []),
        ],
      });
    } else if (player.outcome === "void") {
      lines.push("Couldn't verify your submissions. No rating change.");
    } else {
      const delta = roundRatingChange(player.rating_start, round.ratings, solves);
      lines.push(`Arugo rating: ${formatRatingChange(player.rating_start, player.rating_start + delta)}`);
    }
  }
  return {
    embeds: [{
      title: waiting ? "Start a virtual round?" : active ? "Virtual round"
        : value.status === "cancelled" ? "Virtual round cancelled" : "Virtual round results",
      description: lines.join("\n"),
      color: waiting ? 0xf59e0b : active ? 0x3b82f6 : 0x64748b,
      footer: Object.keys(solves).length ? { text: "Time to first accepted submission (min:sec)" } : undefined,
    }],
    components,
  };
}
