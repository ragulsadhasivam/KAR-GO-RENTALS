"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, CheckCircle2, ImageIcon, Loader2, ScanText, X, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type Tesseract from "tesseract.js";
import { extractFromIdProof, extractFromLicence, type ExtractedDetails } from "@/lib/proofOcr";

export type ProofSlot = "licenceFrontUrl" | "idProofFrontUrl";
export type ProofPhotos = Partial<Record<ProofSlot, string | null>>;

// Front side only. (The Customer table also has licenceBackUrl/idProofBackUrl
// columns; they are kept for older data but no longer collected.)
const SLOTS: { key: ProofSlot; label: string; kind: "licence" | "id"; required?: boolean }[] = [
  { key: "licenceFrontUrl", label: "Driving Licence (front)", kind: "licence", required: true },
  { key: "idProofFrontUrl", label: "ID Proof (front)", kind: "id", required: true },
];

const FIELD_LABELS: Record<keyof ExtractedDetails, string> = {
  fullName: "name",
  drivingLicenceNumber: "licence no.",
  licenceExpiry: "expiry",
  idProofType: "ID type",
  idProofNumber: "ID no.",
  address: "address",
};

type SlotState = { status: "idle" | "reading" | "done" | "failed"; found?: string[] };

/** Shrinks big phone photos and converts to grayscale, which makes OCR faster and more reliable. */
async function prepareForOcr(file: File): Promise<HTMLCanvasElement | File> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.filter = "grayscale(1) contrast(1.3)";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch {
    return file;
  }
}

/**
 * Phone photos are often 4-12 MB, but the server (Vercel) rejects request bodies over 4.5 MB.
 * Resize to max 2000px and re-encode as JPEG (about 300-900 KB, still sharp enough to read).
 * Falls back to the original file if the browser cannot decode it.
 */
async function compressForUpload(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || (blob.size >= file.size && file.size < 4 * 1024 * 1024 && file.type === "image/jpeg")) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/**
 * Upload slots for the driving licence and ID proof. Each photo is saved
 * (Supabase, via /api/upload) and read on this device with Tesseract OCR;
 * any details found are passed to `onExtracted` so the form can fill them in
 * for staff to check. Nothing is sent to a third-party OCR service.
 */
export function ProofScanner({
  photos,
  onPhotosChange,
  onExtracted,
  errors,
}: {
  photos: ProofPhotos;
  /** Receives only the slot that changed; merge it into the form. */
  onPhotosChange: (changed: ProofPhotos) => void;
  onExtracted: (details: ExtractedDetails) => void;
  errors?: Partial<Record<ProofSlot, string>>;
}) {
  const [state, setState] = useState<Partial<Record<ProofSlot, SlotState>>>({});
  const [uploading, setUploading] = useState<Partial<Record<ProofSlot, boolean>>>({});
  const workerRef = useRef<Promise<Tesseract.Worker> | null>(null);

  useEffect(() => {
    return () => {
      workerRef.current?.then((w) => w.terminate()).catch(() => {});
    };
  }, []);

  function getWorker() {
    if (!workerRef.current) {
      workerRef.current = import("tesseract.js").then(({ createWorker }) => createWorker("eng"));
      workerRef.current.catch(() => {
        workerRef.current = null;
      });
    }
    return workerRef.current;
  }

  async function upload(slot: ProofSlot, file: File) {
    setUploading((u) => ({ ...u, [slot]: true }));
    try {
      const small = await compressForUpload(file);
      const formData = new FormData();
      formData.append("file", small);
      formData.append("folder", "customer-proofs");
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? (res.status === 413 ? "Photo is too large" : `Upload failed (${res.status})`));
      }
      const data = await res.json();
      onPhotosChange({ [slot]: data.url });
    } catch (err) {
      console.error("Proof upload failed", err);
      toast.error(err instanceof Error && err.message ? `${err.message}. Please try again.` : "Photo upload failed. Please try again.");
    } finally {
      setUploading((u) => ({ ...u, [slot]: false }));
    }
  }

  async function read(slot: ProofSlot, kind: "licence" | "id", file: File) {
    setState((s) => ({ ...s, [slot]: { status: "reading" } }));
    try {
      const worker = await getWorker();
      const image = await prepareForOcr(file);
      const { data } = await worker.recognize(image);
      const details = kind === "licence" ? extractFromLicence(data.text ?? "") : extractFromIdProof(data.text ?? "");
      const clean = Object.fromEntries(Object.entries(details).filter(([, v]) => !!v)) as ExtractedDetails;
      const found = Object.keys(clean).map((k) => FIELD_LABELS[k as keyof ExtractedDetails]);
      setState((s) => ({ ...s, [slot]: { status: found.length ? "done" : "failed", found } }));
      if (found.length) onExtracted(clean);
    } catch (err) {
      console.error("OCR failed", err);
      setState((s) => ({ ...s, [slot]: { status: "failed" } }));
    }
  }

  function handleFile(slot: ProofSlot, kind: "licence" | "id", file: File) {
    if (!file.type.startsWith("image/")) {
      toast.error("Upload a photo (JPG or PNG) of the card.");
      return;
    }
    void upload(slot, file);
    void read(slot, kind, file);
  }

  return (
    <div>
      <div className="mb-3 flex items-start gap-2.5 rounded-xl border border-gold-500/25 bg-gold-500/5 px-3.5 py-3 text-[12.5px] text-ink-2">
        <ScanText className="size-4 mt-0.5 shrink-0 text-gold-300" />
        <p>
          Upload a clear photo of the front of the driving licence and of an ID proof. The details are read automatically and filled in
          below. Check them before saving.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 max-w-md">
        {SLOTS.map((slot) => (
          <Slot
            key={slot.key}
            label={slot.label}
            required={slot.required}
            url={photos[slot.key] ?? null}
            uploading={!!uploading[slot.key]}
            state={state[slot.key]}
            error={errors?.[slot.key]}
            onFile={(f) => handleFile(slot.key, slot.kind, f)}
            onRemove={() => {
              onPhotosChange({ [slot.key]: null });
              setState((s) => ({ ...s, [slot.key]: undefined }));
            }}
          />
        ))}
      </div>
    </div>
  );
}

function Slot({
  label,
  required,
  url,
  uploading,
  state,
  error,
  onFile,
  onRemove,
}: {
  label: string;
  required?: boolean;
  url: string | null;
  uploading: boolean;
  state?: SlotState;
  error?: string;
  onFile: (f: File) => void;
  onRemove: () => void;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) onFile(f);
    e.target.value = "";
  };
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-[12px] font-medium text-ink-2">
        {label}
        {required && <span className="text-gold-400"> *</span>}
      </p>
      <div className="group relative">
        <button
          type="button"
          onClick={() => galleryRef.current?.click()}
          disabled={uploading}
          className={cn(
            "flex aspect-[1.6] w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed bg-surface-2/50 text-ink-3 transition-colors hover:border-gold-500/50 hover:text-ink-1 focus-ring",
            error ? "border-danger-500/60" : "border-border-strong"
          )}
        >
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={label} className="h-full w-full object-cover" />
          ) : uploading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <>
              <ImageIcon className="size-4" />
              <span className="text-[11px]">Choose from gallery</span>
            </>
          )}
        </button>
        {url && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${label}`}
            className="absolute top-1 right-1 rounded-full bg-black/60 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
          >
            <X className="size-3" />
          </button>
        )}
      </div>
      <div className="mt-1.5 flex gap-1.5">
        <button
          type="button"
          onClick={() => cameraRef.current?.click()}
          disabled={uploading}
          className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-border-strong px-2 py-1 text-[11px] text-ink-2 transition-colors hover:border-gold-500/50 hover:text-ink-1 disabled:opacity-50 focus-ring"
        >
          <Camera className="size-3" /> Camera
        </button>
        <button
          type="button"
          onClick={() => galleryRef.current?.click()}
          disabled={uploading}
          className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-border-strong px-2 py-1 text-[11px] text-ink-2 transition-colors hover:border-gold-500/50 hover:text-ink-1 disabled:opacity-50 focus-ring"
        >
          <ImageIcon className="size-3" /> Gallery
        </button>
      </div>
      <SlotStatus state={state} error={error} />
      {/* Camera: opens the phone camera. Gallery: no `capture`, so the picker offers photos/files. */}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onChange} />
      <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={onChange} />
    </div>
  );
}

function SlotStatus({ state, error }: { state?: SlotState; error?: string }) {
  if (error && !state) return <p className="mt-1 text-[11px] text-danger-400">{error}</p>;
  if (!state || state.status === "idle") return null;
  if (state.status === "reading")
    return (
      <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-3">
        <Loader2 className="size-3 animate-spin" /> Reading details…
      </p>
    );
  if (state.status === "done")
    return (
      <p className="mt-1 flex items-start gap-1 text-[11px] text-success-400">
        <CheckCircle2 className="size-3 mt-px shrink-0" /> Found {state.found?.join(", ")}
      </p>
    );
  return (
    <p className="mt-1 flex items-start gap-1 text-[11px] text-warning-400">
      <AlertCircle className="size-3 mt-px shrink-0" /> Couldn&apos;t read it. Retake the photo or type the details.
    </p>
  );
}
