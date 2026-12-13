"use client";

import { Input, Select } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { Plus } from "lucide-react";
import { PLAN_INFO, RENTAL_PLANS, planBaseRent, planEndAt, type RentalPlan } from "@/lib/rentalPlans";
import { formatCurrency, formatDateTime } from "@/lib/utils";

export interface PlanValue {
  rentalPlan: RentalPlan;
  planUnits: number;
  /** Rate of one block of the plan (24-hour or 12-hour rate). */
  rate: number;
  customAmount: number;
}

/**
 * Rental plan picker: 24 Hours / 12 Hours (whole blocks at the car's rate,
 * rate editable) or Custom (amount entered manually). Shows when the plan
 * ends and the plan amount. With `onExtend`, adds an "Extend" button that
 * adds one more block (used on the edit drawer after a late return).
 */
export function PlanFields({
  value,
  onChange,
  pickupAt,
  errors,
  onPlanChange,
  onExtend,
}: {
  value: PlanValue;
  onChange: (next: PlanValue) => void;
  pickupAt: Date | null;
  errors?: Record<string, string>;
  /** Called when the plan type changes, so the caller can reset the rate from the car's pricing. */
  onPlanChange?: (plan: RentalPlan) => void;
  onExtend?: () => void;
}) {
  const info = PLAN_INFO[value.rentalPlan];
  const isCustom = value.rentalPlan === "CUSTOM";
  const end = pickupAt && !Number.isNaN(pickupAt.getTime()) ? planEndAt(pickupAt, value.rentalPlan, value.planUnits) : null;
  const amount = planBaseRent(value.rentalPlan, value.planUnits, value.rate, value.customAmount);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <Select
          label="Rental Plan"
          required
          value={value.rentalPlan}
          onChange={(e) => {
            const plan = e.target.value as RentalPlan;
            onChange({ ...value, rentalPlan: plan, planUnits: 1 });
            onPlanChange?.(plan);
          }}
        >
          {RENTAL_PLANS.map((p) => (
            <option key={p} value={p}>
              {PLAN_INFO[p].label}
            </option>
          ))}
        </Select>

        {isCustom ? (
          <Input
            label="Custom Amount"
            type="number"
            required
            min={0}
            value={value.customAmount || ""}
            error={errors?.customAmount}
            onChange={(e) => onChange({ ...value, customAmount: Number(e.target.value) })}
          />
        ) : (
          <>
            <Input
              label={value.rentalPlan === "24HR" ? "No. of Days" : "No. of 12-hr Blocks"}
              type="number"
              required
              min={1}
              value={value.planUnits}
              error={errors?.planUnits}
              onChange={(e) => onChange({ ...value, planUnits: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
            />
            <Input
              label={`${info.label} Rate`}
              type="number"
              required
              min={0}
              value={value.rate || ""}
              error={errors?.rate}
              onChange={(e) => onChange({ ...value, rate: Number(e.target.value) })}
            />
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-2 px-3.5 py-3">
        <div className="text-[12.5px] text-ink-3 space-y-0.5">
          <p>
            Plan amount: <span className="font-semibold text-ink-1 font-figure">{formatCurrency(amount)}</span>
          </p>
          <p>
            {isCustom
              ? "Custom plan: no fixed end time. The car stays blocked until it is returned."
              : end
                ? `Plan ends ${formatDateTime(end)}`
                : "Pick a pickup date to see when the plan ends."}
          </p>
        </div>
        {onExtend && !isCustom && (
          <Button size="sm" variant="secondary" onClick={onExtend}>
            <Plus className="size-3.5" /> Extend 1 {info.unitLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
