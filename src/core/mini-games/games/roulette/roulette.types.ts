export const ROULETTE_COLORS = ['red', 'black', 'green'] as const;

export type RouletteColor = (typeof ROULETTE_COLORS)[number];
