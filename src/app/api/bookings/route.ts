import { getCurrentAdmin } from "@/lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { findBlockingBooking, describeBookedWindow, parsePlanInput } from "@/lib/services/booking";
import { planEndAt } from "@/lib/rentalPlans";
import { syncVehicleStatus } from "@/lib/services/vehicleStatus";
import { nextBookingCode } from "@/lib/services/counter";
import { customerSchema } from "@/lib/validations";
import { syncBookingToCalendar } from "@/lib/services/googleCalendar";
import { sendBookingConfirmationWhatsApp } from "@/lib/services/bookingWhatsapp";

export async function GET(req: NextRequest) {
  if (!(await getCurrentAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const status = req.nextUrl.searchParams.get("status");
  const q = req.nextUrl.searchParams.get("q")?.trim();

  const bookings = await prisma.booking.findMany({
    where: {
      status: status && status !== "ALL" ? status : undefined,
      OR: q
        ? [
            { code: { contains: q, mode: "insensitive" } },
            { customer: { fullName: { contains: q, mode: "insensitive" } } },
            { customer: { mobile: { contains: q, mode: "insensitive" } } },
            { vehicle: { registrationNumber: { contains: q, mode: "insensitive" } } },
          ]
        : undefined,
    },
    include: { customer: true, vehicle: true, payments: true, vehicleReturn: true },
    orderBy: { pickupAt: "desc" },
  });

  return NextResponse.json({ bookings });
}

export async function POST(req: NextRequest) {
  if (!(await getCurrentAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));

  const pickupAt = new Date(body.pickupAt);
  if (!body.pickupAt || Number.isNaN(pickupAt.getTime())) {
    return NextResponse.json({ error: "Enter a valid pickup date and time." }, { status: 400 });
  }
  const parsedPlan = parsePlanInput(body);
  if ("error" in parsedPlan) {
    return NextResponse.json({ error: parsedPlan.error }, { status: 400 });
  }
  const plan = parsedPlan.plan;
  // Derived from the plan, never entered: the actual return date/time is
  // recorded in the return drawer. CUSTOM has no fixed length, so the car
  // stays blocked from pickup until it is returned.
  const expectedReturnAt = planEndAt(pickupAt, plan.rentalPlan, plan.planUnits);
  const window = { from: pickupAt, to: expectedReturnAt ?? new Date(8.64e15) };
  if (!body.vehicleId) {
    return NextResponse.json({ error: "Select a vehicle." }, { status: 400 });
  }
  if (!body.pickupLocation || !String(body.pickupLocation).trim()) {
    return NextResponse.json({ error: "Enter a pickup location." }, { status: 400 });
  }
  if (body.currentKm != null && body.currentKm !== "" && !(Number(body.currentKm) >= 0)) {
    return NextResponse.json({ error: "Enter a valid current KM reading." }, { status: 400 });
  }

  {
    const n = Number(body.extraKmRate);
    if (body.extraKmRate == null || body.extraKmRate === "" || !Number.isFinite(n) || n < 0) {
      return NextResponse.json({ error: "Enter a valid extra km rate." }, { status: 400 });
    }
  }
  for (const [field, label] of [
    ["discount", "discount"],
    ["amountPaid", "amount paid"],
  ] as const) {
    const n = Number(body[field] || 0);
    if (!Number.isFinite(n) || n < 0) {
      return NextResponse.json({ error: `Enter a valid ${label}.` }, { status: 400 });
    }
  }

  const vehicle = await prisma.vehicle.findUnique({ where: { id: body.vehicleId } });
  if (!vehicle) return NextResponse.json({ error: "Vehicle not found." }, { status: 404 });
  if (vehicle.status === "SERVICE") {
    return NextResponse.json({ error: "This vehicle is in service and can't be booked." }, { status: 400 });
  }

  const blocking = await findBlockingBooking(body.vehicleId, window);
  if (blocking) {
    return NextResponse.json(
      { error: `These dates are already booked for this car (${describeBookedWindow(blocking)}). Choose different dates or another car.` },
      { status: 409 }
    );
  }

  try {
    let customerId = body.customerId as string | undefined;

    if (!customerId && body.newCustomer) {
      const parsedCustomer = customerSchema.safeParse(body.newCustomer);
      if (!parsedCustomer.success) {
        return NextResponse.json(
          { error: parsedCustomer.error.issues[0]?.message ?? "Customer details are incomplete." },
          { status: 400 }
        );
      }
      const existing = await prisma.customer.findUnique({ where: { mobile: parsedCustomer.data.mobile } });
      const customer = existing ?? (await prisma.customer.create({ data: parsedCustomer.data }));
      customerId = customer.id;
    }

    if (!customerId) {
      return NextResponse.json({ error: "Select an existing customer or add a new one." }, { status: 400 });
    }

    const code = await nextBookingCode();

    const booking = await prisma.$transaction(async (tx) => {
      // Lock the vehicle row, then re-check availability, so two requests
      // for the same car can't both succeed.
      await tx.vehicle.update({ where: { id: body.vehicleId }, data: { updatedAt: new Date() } });
      const taken = await findBlockingBooking(body.vehicleId, window, undefined, tx);
      if (taken) throw new Error("VEHICLE_TAKEN");

      const created = await tx.booking.create({
        data: {
          code,
          customerId,
          vehicleId: body.vehicleId,
          pickupAt,
          expectedReturnAt,
          pickupLocation: body.pickupLocation,
          currentKm: body.currentKm != null && body.currentKm !== "" ? Number(body.currentKm) : null,
          rentalPlan: plan.rentalPlan,
          planUnits: plan.planUnits,
          customAmount: plan.customAmount,
          dailyRate: plan.dailyRate,
          extraHourRate: 0,
          extraKmRate: Number(body.extraKmRate),
          discount: Number(body.discount || 0),
          status: "BOOKED",
        },
      });

      if (body.amountPaid && Number(body.amountPaid) > 0) {
        await tx.payment.create({
          data: {
            bookingId: created.id,
            amount: Number(body.amountPaid),
            method: body.paymentMethod || "CASH",
          },
        });
      }

      await syncVehicleStatus(body.vehicleId, tx);
      return created;
    });

    // Never throws; awaited so serverless doesn't freeze it mid-request.
    await syncBookingToCalendar(booking.id);

    // The booking is already saved at this point — a WhatsApp failure must
    // never turn into a failed booking creation, so this is deliberately
    // outside the transaction and wrapped so it can never throw.
    // Backfilled bookings (already-finished rentals entered after the fact)
    // pass skipWhatsapp so no confirmation goes out for them.
    const whatsapp: { status: string; error?: string } = body.skipWhatsapp === true
      ? { status: "not_sent" }
      : await sendBookingConfirmationWhatsApp(booking.id).catch((err) => {
          console.error("WhatsApp confirmation error:", err instanceof Error ? err.message : err);
          return { status: "failed" as const, error: "Unexpected error while sending the WhatsApp confirmation." };
        });

    return NextResponse.json(
      { booking: { ...booking, whatsappStatus: whatsapp.status, whatsappError: whatsapp.error ?? null }, whatsapp },
      { status: 201 }
    );
  } catch (err: any) {
    if (err?.message === "VEHICLE_TAKEN") {
      return NextResponse.json(
        { error: "These dates are already booked for this car. Choose different dates or another car." },
        { status: 409 }
      );
    }
    console.error(err);
    return NextResponse.json({ error: "Could not create booking. Please try again." }, { status: 500 });
  }
}
