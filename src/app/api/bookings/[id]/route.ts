import { getCurrentAdmin } from "@/lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { findBlockingBooking, describeBookedWindow, parsePlanInput } from "@/lib/services/booking";
import { syncVehicleStatus } from "@/lib/services/vehicleStatus";
import { syncBookingToCalendar } from "@/lib/services/googleCalendar";
import { planEndAt } from "@/lib/rentalPlans";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getCurrentAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const booking = await prisma.booking.findUnique({
    where: { id },
    include: {
      customer: true,
      vehicle: { include: { pricing: true } },
      payments: { orderBy: { date: "desc" }, include: { addedBy: true } },
      handover: true,
      vehicleReturn: true,
      incidents: true,
    },
  });
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });
  return NextResponse.json({ booking });
}

/**
 * Edits an open (BOOKED or ACTIVE) booking: plan (including extending it by
 * more blocks after a late return), rates, discount, pickup date/time and
 * location. The car can only be changed before handover. The plan end is
 * re-derived and re-checked against the car's other bookings.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getCurrentAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const body = await req.json().catch(() => ({}));

  const booking = await prisma.booking.findUnique({ where: { id } });
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });
  if (booking.status !== "BOOKED" && booking.status !== "ACTIVE") {
    return NextResponse.json({ error: "Only upcoming or active bookings can be edited." }, { status: 400 });
  }

  const pickupAt = body.pickupAt ? new Date(body.pickupAt) : booking.pickupAt;
  if (Number.isNaN(pickupAt.getTime())) {
    return NextResponse.json({ error: "Enter a valid pickup date and time." }, { status: 400 });
  }
  const pickupLocation = body.pickupLocation != null ? String(body.pickupLocation).trim() : booking.pickupLocation;
  if (!pickupLocation) return NextResponse.json({ error: "Enter a pickup location." }, { status: 400 });

  const vehicleId = body.vehicleId ? String(body.vehicleId) : booking.vehicleId;
  if (vehicleId !== booking.vehicleId) {
    if (booking.status !== "BOOKED") {
      return NextResponse.json({ error: "The car can't be changed after handover." }, { status: 400 });
    }
    const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
    if (!vehicle) return NextResponse.json({ error: "Vehicle not found." }, { status: 404 });
    if (vehicle.status === "SERVICE") {
      return NextResponse.json({ error: "This vehicle is in service and can't be booked." }, { status: 400 });
    }
  }

  const parsedPlan = parsePlanInput({
    rentalPlan: body.rentalPlan ?? booking.rentalPlan,
    planUnits: body.planUnits ?? booking.planUnits,
    dailyRate: body.dailyRate ?? booking.dailyRate,
    customAmount: body.customAmount ?? booking.customAmount,
  });
  if ("error" in parsedPlan) return NextResponse.json({ error: parsedPlan.error }, { status: 400 });
  const plan = parsedPlan.plan;

  const extraKmRate = body.extraKmRate != null ? Number(body.extraKmRate) : booking.extraKmRate;
  const discount = body.discount != null ? Number(body.discount || 0) : booking.discount;
  if (!Number.isFinite(extraKmRate) || extraKmRate < 0) {
    return NextResponse.json({ error: "Enter a valid extra km rate." }, { status: 400 });
  }
  if (!Number.isFinite(discount) || discount < 0) {
    return NextResponse.json({ error: "Enter a valid discount." }, { status: 400 });
  }

  const expectedReturnAt = planEndAt(pickupAt, plan.rentalPlan, plan.planUnits);
  const window = { from: pickupAt, to: expectedReturnAt ?? new Date(8.64e15) };

  try {
    const updated = await prisma.$transaction(async (tx) => {
      // Lock the car row, then re-check availability against its other bookings.
      await tx.vehicle.update({ where: { id: vehicleId }, data: { updatedAt: new Date() } });
      const taken = await findBlockingBooking(vehicleId, window, id, tx);
      if (taken) throw Object.assign(new Error("VEHICLE_TAKEN"), { blocking: taken });

      const saved = await tx.booking.update({
        where: { id },
        data: {
          vehicleId,
          pickupAt,
          pickupLocation,
          expectedReturnAt,
          rentalPlan: plan.rentalPlan,
          planUnits: plan.planUnits,
          customAmount: plan.customAmount,
          dailyRate: plan.dailyRate,
          extraKmRate,
          discount,
        },
      });
      if (vehicleId !== booking.vehicleId) {
        await syncVehicleStatus(booking.vehicleId, tx);
        await syncVehicleStatus(vehicleId, tx);
      }
      return saved;
    });
    await syncBookingToCalendar(id);
    return NextResponse.json({ booking: updated });
  } catch (err: any) {
    if (err?.message === "VEHICLE_TAKEN") {
      return NextResponse.json(
        { error: `These dates clash with another booking for this car (${describeBookedWindow(err.blocking)}).` },
        { status: 409 }
      );
    }
    console.error(err);
    return NextResponse.json({ error: "Could not update booking. Please try again." }, { status: 500 });
  }
}
