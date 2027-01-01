export const DURATIONS = [40, 60, 80, 100, 120] as const;
export const BASE_MINUTES = 80;

// Preserve the original ArugoBot formula, including the 160-point cap.
export function ratingChanges(rating: number, problemRating: number, minutes: number): [number, number] {
  const adjusted = problemRating + 50 * ((BASE_MINUTES - minutes) / 20);
  const power = 10 ** ((adjusted - rating) / 500);
  return [
    -Math.min(160, Math.floor(8 / (1 - 1 / (1 + power)))),
    Math.min(160, Math.floor(8 / (1.15 / (1 + power)))),
  ];
}

export function roundRatingChange(
  rating: number, ratings: Record<string, number>, solves: Record<string, number>,
): number {
  // One result regardless of lineup size. Use the unadjusted Arugo formula
  // rather than giving each problem the full contest's time allowance.
  const changes = Object.entries(ratings).map(([index, difficulty]) => {
    const [loss, gain] = ratingChanges(rating, difficulty, BASE_MINUTES);
    return Object.hasOwn(solves, index) ? gain : loss;
  });
  return Math.round(changes.reduce((sum, delta) => sum + delta, 0) / changes.length);
}

export function formatRatingChange(before: number, after: number): string {
  const delta = after - before;
  if (delta === 0) return `**${after}** (unchanged)`;
  return `${before} \u2192 **${after}** (${delta > 0 ? "+" : ""}${delta})`;
}

export function ratingColor(rating: number): number {
  if (rating < 1200) return 0x808080;
  if (rating < 1400) return 0x008000;
  if (rating < 1600) return 0x03a89e;
  if (rating < 1900) return 0x0000ff;
  if (rating < 2100) return 0xaa00aa;
  if (rating < 2300) return 0xffcc00;
  if (rating < 2400) return 0xff8800;
  if (rating < 2600) return 0xff0000;
  if (rating < 3000) return 0xff69b4;
  return 0xff0000;
}
