/**
 * Rental plans offered at booking time. 24HR and 12HR are sold in whole
 * blocks (planUnits) at a per-block rate; CUSTOM is a manually entered amount.
 * A late return is never charged automatically: staff extend the plan
 * (add blocks) from the booking edit drawer before completing the return.
 */

export const RENTAL_PLANS = ["24HR", "12HR", "CUSTOM"] as const;
export type RentalPlan = (typeof RENTAL_PLANS)[number];

export const PLAN_INFO: Record<RentalPlan, { label: string; hours: number | null; unitLabel: string; unitLabelPlural: string }> = {
  "24HR": { label: "24 Hours", hours: 24, unitLabel: "day", unitLabelPlural: "days" },
  "12HR": { label: "12 Hours", hours: 12, unitLabel: "12-hr block", unitLabelPlural: "12-hr blocks" },
  CUSTOM: { label: "Custom", hours: null, unitLabel: "", unitLabelPlural: "" },
};

export function isRentalPlan(v: unknown): v is RentalPlan {
  return typeof v === "string" && (RENTAL_PLANS as readonly string[]).includes(v);
}

/** Normalises a stored plan value; anything unknown is treated as 24HR. */
export function toRentalPlan(v: unknown): RentalPlan {
  return isRentalPlan(v) ? v : "24HR";
}

/** The car's configured rate for one block of the plan (0 for CUSTOM or when unset). */
export function planRateFromPricing(plan: RentalPlan, pricing: { dailyRate: number; halfDayRate?: number | null } | null | undefined) {
  if (!pricing) return 0;
  if (plan === "24HR") return pricing.dailyRate;
  if (plan === "12HR") return pricing.halfDayRate ?? 0;
  return 0;
}

/** When the booked plan ends, or null for CUSTOM (no fixed length). */
export function planEndAt(pickupAt: Date, plan: RentalPlan, planUnits: number): Date | null {
  const hours = PLAN_INFO[plan].hours;
  if (hours == null) return null;
  return new Date(pickupAt.getTime() + Math.max(1, planUnits) * hours * 3600_000);
}

/** Base rent for the plan: units x rate, or the custom amount. */
export function planBaseRent(plan: RentalPlan, planUnits: number, rate: number, customAmount: number | null | undefined) {
  if (plan === "CUSTOM") return Math.max(0, customAmount ?? 0);
  return Math.max(1, planUnits) * rate;
}

/** e.g. "2 days × ₹2,500", "1 12-hr block × ₹1,800", "Custom amount". */
export function describePlan(plan: RentalPlan, planUnits: number, rateText: string) {
  if (plan === "CUSTOM") return "Custom amount";
  const info = PLAN_INFO[plan];
  const units = Math.max(1, planUnits);
  return `${units} ${units === 1 ? info.unitLabel : info.unitLabelPlural} × ${rateText}`;
}
