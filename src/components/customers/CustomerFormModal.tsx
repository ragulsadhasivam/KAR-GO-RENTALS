"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { ProofScanner } from "./ProofScanner";
import { fillEmptyFields } from "@/lib/proofOcr";

const PHONE_RE = /^[6-9]\d{9}$/;

export interface CustomerFormValue {
  fullName: string;
  mobile: string;
  drivingLicenceNumber: string;
  licenceExpiry: string;
  idProofType: string;
  idProofNumber: string;
  address: string;
  licenceFrontUrl: string | null;
  licenceBackUrl: string | null;
  idProofFrontUrl: string | null;
  idProofBackUrl: string | null;
}

export const emptyCustomerForm: CustomerFormValue = {
  fullName: "",
  mobile: "",
  drivingLicenceNumber: "",
  licenceExpiry: "",
  idProofType: "",
  idProofNumber: "",
  address: "",
  licenceFrontUrl: null,
  licenceBackUrl: null,
  idProofFrontUrl: null,
  idProofBackUrl: null,
};

interface CustomerFormModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer?: any;
  onCreated?: (customer: any) => void;
}

export function CustomerFormModal({ open, onOpenChange, customer, onCreated }: CustomerFormModalProps) {
  const router = useRouter();
  const isEdit = !!customer;
  const [form, setForm] = useState<CustomerFormValue>(
    customer
      ? {
          fullName: customer.fullName,
          mobile: customer.mobile,
          drivingLicenceNumber: customer.drivingLicenceNumber,
          licenceExpiry: customer.licenceExpiry ? new Date(customer.licenceExpiry).toISOString().slice(0, 10) : "",
          idProofType: customer.idProofType,
          idProofNumber: customer.idProofNumber,
          address: customer.address,
          licenceFrontUrl: customer.licenceFrontUrl ?? null,
          licenceBackUrl: customer.licenceBackUrl ?? null,
          idProofFrontUrl: customer.idProofFrontUrl ?? null,
          idProofBackUrl: customer.idProofBackUrl ?? null,
        }
      : emptyCustomerForm
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  function set(key: keyof CustomerFormValue, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function validate() {
    const e: Record<string, string> = {};
    // New customers need proof photos; older customers may not have them yet.
    if (!isEdit && !form.licenceFrontUrl) e.licenceFrontUrl = "Required";
    if (!form.fullName.trim()) e.fullName = "Required";
    if (!PHONE_RE.test(form.mobile)) e.mobile = "Enter a valid 10-digit mobile number";
    if (!form.drivingLicenceNumber.trim()) e.drivingLicenceNumber = "Required";
    if (!form.licenceExpiry) e.licenceExpiry = "Required";
    if (!form.address.trim()) e.address = "Required";
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSubmit() {
    if (!validate()) return;
    setLoading(true);
    try {
      const res = await fetch(isEdit ? `/api/customers/${customer.id}` : "/api/customers", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Something went wrong.");
        setLoading(false);
        return;
      }
      toast.success(isEdit ? "Customer updated." : "Customer added.");
      onOpenChange(false);
      onCreated?.(data.customer);
      router.refresh();
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? "Edit Customer" : "Add Customer"}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} loading={loading}>
            {isEdit ? "Save Changes" : "Add Customer"}
          </Button>
        </>
      }
    >
      <ProofScanner
        photos={form}
        onPhotosChange={(p) => setForm((f) => ({ ...f, ...p }))}
        onExtracted={(d) => setForm((f) => fillEmptyFields(f, d))}
        errors={errors}
      />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
        <Input
          label="Full Name"
          required
          value={form.fullName}
          error={errors.fullName}
          onChange={(e) => set("fullName", e.target.value)}
          wrapClassName="sm:col-span-2"
        />
        <Input
          label="Mobile Number"
          required
          value={form.mobile}
          error={errors.mobile}
          onChange={(e) => set("mobile", e.target.value.replace(/\D/g, "").slice(0, 10))}
          wrapClassName="sm:col-span-2"
        />
        <Input
          label="Driving Licence Number"
          required
          value={form.drivingLicenceNumber}
          error={errors.drivingLicenceNumber}
          onChange={(e) => set("drivingLicenceNumber", e.target.value.toUpperCase())}
        />
        <Input
          label="Licence Expiry"
          type="date"
          required
          value={form.licenceExpiry}
          error={errors.licenceExpiry}
          onChange={(e) => set("licenceExpiry", e.target.value)}
        />
        <Input
          label="Address"
          required
          value={form.address}
          error={errors.address}
          onChange={(e) => set("address", e.target.value)}
          wrapClassName="sm:col-span-2"
        />
      </div>
    </Modal>
  );
}
