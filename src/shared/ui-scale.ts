/** Bounds for the interface scale setting. 1 is the natural size. */
export const UI_SCALE_MIN = 0.8
export const UI_SCALE_MAX = 1.4

/** Clamps a stored scale to the supported range, snapped to 0.05 steps. Unset means 1. */
export function clampUiScale(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 1
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.round(value * 20) / 20))
}
