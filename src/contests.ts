import type { VirtualRound } from "./types";

export function isDiv3Or4ContestName(name: string | undefined): boolean {
  return name !== undefined && /\bdiv(?:ision)?\.?\s*[34]\b/i.test(name);
}

export interface CFContest {
  id: number;
  name?: string;
  startTimeSeconds?: number;
  durationSeconds?: number;
  phase: string;
}

export function buildRoundCatalog(
  contests: CFContest[], problems: { contestId?: number; index: string }[], index: Record<string, number>,
): VirtualRound[] {
  const starts = new Map<number, number>();
  for (const { startTimeSeconds: start } of contests) {
    if (start) starts.set(start, (starts.get(start) ?? 0) + 1);
  }
  const lineups = new Map<number, string[]>();
  for (const problem of problems) {
    if (!problem.contestId) continue;
    const lineup = lineups.get(problem.contestId) ?? [];
    lineup.push(problem.index);
    lineups.set(problem.contestId, lineup);
  }
  const rounds: VirtualRound[] = [];
  for (const { id, name, phase, startTimeSeconds, durationSeconds } of contests) {
    if (phase !== "FINISHED" || !startTimeSeconds || !name || /\p{Script=Cyrillic}/u.test(name) || isDiv3Or4ContestName(name)
      || !durationSeconds || durationSeconds < 3600 || durationSeconds > 3 * 3600) continue;
    // Parallel divisions share problems that the problemset lists under just one contest ID.
    if (starts.get(startTimeSeconds) !== 1) continue;
    const lineup = lineups.get(id);
    if (!lineup || lineup.length < 2
      || lineup.some((key) => !/^[A-Z][A-Z0-9]*$/.test(key) || !index[`${id}${key}`])) continue;
    // Some archived contests have removed problems (e.g. A, C, D).
    const letters = [...new Set(lineup.sort().map((key) => key[0]))].join("");
    if (!"ABCDEFGHIJKLMNOPQRSTUVWXYZ".startsWith(letters)) continue;
    rounds.push({
      contestId: id, contestStartTimeSeconds: startTimeSeconds, name, durationSeconds,
      ratings: Object.fromEntries(lineup.map((key) => [key, index[`${id}${key}`]!])),
    });
  }
  return rounds;
}
