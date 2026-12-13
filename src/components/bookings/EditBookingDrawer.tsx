"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Drawer } from "@/components/ui/Drawer";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { PlanFields, type PlanValue } from "./PlanFields";
import { planRateFromPricing, toRentalPlan } from "@/lib/rentalPlans";
import { vehicleName } from "@/lib/utils";

function toLocalParts(d: string | Date) {
  const date = new Date(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

function planFromBooking(booking: any): PlanValue {
  return {
    rentalPlan: toRentalPlan(booking.rentalPlan),
    planUnits: booking.planUnits || 1,
    rate: booking.dailyRate,
    customAmount: booking.customAmount ?? 0,
  };
}

/**
 * Edits an upcoming or active booking. The car can only be changed before
 * handover. "Extend" adds one block to the plan, which is how a late return
 * gets billed (it is never charged automatically). The parent remounts it
 * (via `key`) on each open so the fields start from the saved booking.
 */
export function EditBookingDrawer({
  open,
  onOpenChange,
  booking,
  vehicles,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  booking: any;
  vehicles: any[];
}) {
  const router = useRouter();
  const canChangeCar = booking.status === "BOOKED";

  const [vehicleId, setVehicleId] = useState(booking.vehicleId);
  const [pickupDate, setPickupDate] = useState(() => toLocalParts(booking.pickupAt).date);
  const [pickupTime, setPickupTime] = useState(() => toLocalParts(booking.pickupAt).time);
  const [pickupLocation, setPickupLocation] = useState(booking.pickupLocation);
  const [plan, setPlan] = useState<PlanValue>(() => planFromBooking(booking));
  const [extraKmRate, setExtraKmRate] = useState<number>(booking.extraKmRate);
  const [discount, setDiscount] = useState<number>(booking.discount);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const pickupAt = useMemo(() => (pickupDate ? new Date(`${pickupDate}T${pickupTime || "00:00"}`) : null), [pickupDate, pickupTime]);
  const selectedVehicle = vehicles.find((v) => v.id === vehicleId) ?? booking.vehicle;

  function validate() {
    const e: Record<string, string> = {};
    if (!pickupDate) e.pickupDate = "Required";
    if (!pickupLocation.trim()) e.pickupLocation = "Required";
    if (plan.rentalPlan === "CUSTOM") {
      if (!(plan.customAmount > 0)) e.customAmount = "Enter the amount";
    } else {
      if (!(plan.planUnits >= 1)) e.planUnits = "At least 1";
      if (!(plan.rate > 0)) e.rate = "Set a rate for this plan";
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSave() {
    if (!validate()) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/bookings/${booking.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vehicleId: canChangeCar ? vehicleId : undefined,
          pickupAt: pickupAt?.toISOString(),
          pickupLocation,
          rentalPlan: plan.rentalPlan,
          planUnits: plan.planUnits,
          dailyRate: plan.rate,
          customAmount: plan.rentalPlan === "CUSTOM" ? plan.customAmount : null,
          extraKmRate,
          discount,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Could not update booking.");
        return;
      }
      toast.success("Booking updated.");
      onOpenChange(false);
      router.refresh();
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit ${booking.code}`}
      description="Change the plan, extend it for a late return, or fix pickup details."
      width="lg"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} loading={submitting}>
            Save Changes
          </Button>
        </>
      }
    >
      <div className="space-y-8">
        <div>
          <h3 className="text-section-title mb-4">Plan & Pricing</h3>
          <PlanFields
            value={plan}
            onChange={setPlan}
            pickupAt={pickupAt}
            errors={errors}
            onPlanChange={(p) =>
              setPlan((v) => ({
                ...v,
                rentalPlan: p,
                planUnits: 1,
                rate: planRateFromPricing(p, selectedVehicle?.pricing) || v.rate,
              }))
            }
            onExtend={() => setPlan((v) => ({ ...v, planUnits: v.planUnits + 1 }))}
          />
          <div className="grid grid-cols-2 gap-4 mt-4">
            <Input label="Extra KM Rate" type="number" value={extraKmRate} onChange={(e) => setExtraKmRate(Number(e.target.value))} />
            <Input label="Discount" type="number" value={discount} onChange={(e) => setDiscount(Number(e.target.value))} />
          </div>
        </div>

        <div>
          <h3 className="text-section-title mb-4">Pickup</h3>
          <div className="grid grid-cols-2 gap-4">
            <Select
              label="Vehicle"
              value={vehicleId}
              disabled={!canChangeCar}
              hint={canChangeCar ? undefined : "The car can't be changed after handover."}
              onChange={(e) => setVehicleId(e.target.value)}
              wrapClassName="col-span-2"
            >
              {(vehicles.some((v) => v.id === booking.vehicleId) ? vehicles : [booking.vehicle, ...vehicles]).map((v: any) => (
                <option key={v.id} value={v.id} disabled={v.status === "SERVICE" && v.id !== booking.vehicleId}>
                  {vehicleName(v)} · {v.registrationNumber}
                </option>
              ))}
            </Select>
            <Input label="Pickup Date" type="date" required value={pickupDate} error={errors.pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
            <Input label="Pickup Time" type="time" value={pickupTime} onChange={(e) => setPickupTime(e.target.value)} />
            <Input
              label="Pickup Location"
              required
              value={pickupLocation}
              error={errors.pickupLocation}
              onChange={(e) => setPickupLocation(e.target.value)}
              wrapClassName="col-span-2"
            />
          </div>
        </div>
      </div>
    </Drawer>
  );
}
