import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { isRentalPlan, PLAN_INFO, type RentalPlan } from "@/lib/rentalPlans";

/**
 * Finds an open (BOOKED or ACTIVE) booking on this vehicle whose dates overlap
 * the requested window [from, to). A booking with no expected return date
 * (created before that field existed) is treated as open-ended. A car that is
 * out and past its expected return is treated as busy until it comes back.
 */
export async function findBlockingBooking(
  vehicleId: string,
  window: { from: Date; to: Date },
  excludeBookingId?: string,
  db: Prisma.TransactionClient | typeof prisma = prisma
) {
  const open = await db.booking.findMany({
    where: {
      vehicleId,
      status: { in: ["BOOKED", "ACTIVE"] },
      id: excludeBookingId ? { not: excludeBookingId } : undefined,
    },
    include: { customer: true },
    orderBy: { pickupAt: "asc" },
  });

  const now = Date.now();
  return (
    open.find((b) => {
      let end = b.expectedReturnAt ? b.expectedReturnAt.getTime() : Infinity;
      if (b.status === "ACTIVE") end = Math.max(end, now);
      return b.pickupAt.getTime() < window.to.getTime() && end > window.from.getTime();
    }) ?? null
  );
}

export function describeBookedWindow(b: { code: string; pickupAt: Date; expectedReturnAt: Date | null }) {
  const fmt = (d: Date) =>
    d.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    });
  return b.expectedReturnAt
    ? `${b.code}, ${fmt(b.pickupAt)} to ${fmt(b.expectedReturnAt)}`
    : `${b.code}, from ${fmt(b.pickupAt)}`;
}

export interface PlanInput {
  rentalPlan: RentalPlan;
  planUnits: number;
  dailyRate: number;
  customAmount: number | null;
}

/**
 * Validates the plan fields of a create/edit request. dailyRate is the price
 * of one block of the chosen plan (24-hour or 12-hour rate); for CUSTOM it is
 * stored as 0 and customAmount carries the base rent.
 */
export function parsePlanInput(body: {
  rentalPlan?: unknown;
  planUnits?: unknown;
  dailyRate?: unknown;
  customAmount?: unknown;
}): { plan: PlanInput } | { error: string } {
  if (!isRentalPlan(body.rentalPlan)) return { error: "Choose a rental plan." };
  const rentalPlan: RentalPlan = body.rentalPlan;
  if (rentalPlan === "CUSTOM") {
    const amount = Number(body.customAmount);
    if (body.customAmount == null || body.customAmount === "" || !Number.isFinite(amount) || amount <= 0) {
      return { error: "Enter the custom plan amount." };
    }
    return { plan: { rentalPlan, planUnits: 1, dailyRate: 0, customAmount: amount } };
  }
  const units = Number(body.planUnits ?? 1);
  if (!Number.isInteger(units) || units < 1 || units > 365) {
    return { error: `Enter a valid number of ${PLAN_INFO[rentalPlan].unitLabelPlural}.` };
  }
  const rate = Number(body.dailyRate);
  if (body.dailyRate == null || body.dailyRate === "" || !Number.isFinite(rate) || rate <= 0) {
    return { error: `Enter the ${PLAN_INFO[rentalPlan].label.toLowerCase()} rate.` };
  }
  return { plan: { rentalPlan, planUnits: units, dailyRate: rate, customAmount: null } };
}
