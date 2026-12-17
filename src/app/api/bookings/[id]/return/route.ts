import { getCurrentAdmin } from "@/lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { syncBookingToCalendar } from "@/lib/services/googleCalendar";
import { syncVehicleStatus } from "@/lib/services/vehicleStatus";
import { vehicleReturnSchema } from "@/lib/validations";
import { calculateRentalBill } from "@/lib/rentalBilling";
import { toRentalPlan } from "@/lib/rentalPlans";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getCurrentAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const parsed = vehicleReturnSchema.safeParse({ ...body, bookingId: id });
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid return details" }, { status: 400 });
  }

  const booking = await prisma.booking.findUnique({ where: { id }, include: { handover: true } });
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });
  if (booking.status !== "ACTIVE") {
    return NextResponse.json({ error: "This booking is not currently active." }, { status: 400 });
  }
  if (booking.handover && parsed.data.endingKm < booking.handover.startingKm) {
    return NextResponse.json({ error: "Ending KM cannot be less than the starting KM." }, { status: 400 });
  }
  if (!(parsed.data.returnAt > booking.pickupAt)) {
    return NextResponse.json(
      { error: "Return date and time must be later than the pickup date and time." },
      { status: 400 }
    );
  }

  // Base rent comes from the booked plan. A late return is not charged
  // automatically: staff extend the plan from the booking edit drawer first.
  // Recomputed fresh from the single shared calculator so this can't
  // double-count or drift from what every other screen shows.
  const bill = calculateRentalBill({
    pickupAt: booking.pickupAt,
    returnAt: parsed.data.returnAt,
    rentalPlan: toRentalPlan(booking.rentalPlan),
    planUnits: booking.planUnits,
    customAmount: booking.customAmount,
    dailyRate: booking.dailyRate,
    extraKmRate: booking.extraKmRate,
    extraKm: parsed.data.extraKm,
    damageCharge: parsed.data.damageCharge,
    otherPenalty: parsed.data.otherPenalty,
    discount: booking.discount,
  });

  const result = await prisma.$transaction(async (tx) => {
    const vehicleReturn = await tx.vehicleReturn.create({
      data: {
        bookingId: id,
        endingKm: parsed.data.endingKm,
        fuelLevel: parsed.data.fuelLevel,
        newDamageNotes: parsed.data.newDamageNotes || null,
        photos: JSON.stringify(parsed.data.photos ?? []),
        extraKm: parsed.data.extraKm,
        extraHours: 0,
        damageCharge: parsed.data.damageCharge,
        otherPenalty: parsed.data.otherPenalty,
        customerSignatureUrl: parsed.data.customerSignatureUrl || null,
        returnAt: parsed.data.returnAt,
        returnLocation: parsed.data.returnLocation,
      },
    });

    await tx.booking.update({
      where: { id },
      data: {
        status: "RETURNED",
        rentalDays: bill.duration.days,
        extraHours: 0,
        extraKm: parsed.data.extraKm,
        totalAmount: bill.finalTotal,
      },
    });
    await tx.vehicle.update({ where: { id: booking.vehicleId }, data: { currentKm: parsed.data.endingKm } });
    await syncVehicleStatus(booking.vehicleId, tx);

    return vehicleReturn;
  });

  await syncBookingToCalendar(id);
  return NextResponse.json({ vehicleReturn: result, bill }, { status: 201 });
}
