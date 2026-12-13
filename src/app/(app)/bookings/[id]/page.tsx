import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { BookingDetailClient } from "./BookingDetailClient";

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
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
      cancelledBy: true,
    },
  });
  if (!booking) notFound();

  // Cars offered when editing the booking (the car can change before handover).
  const vehicles = await prisma.vehicle.findMany({ include: { pricing: true }, orderBy: { createdAt: "asc" } });

  return <BookingDetailClient booking={booking} vehicles={vehicles} />;
}
