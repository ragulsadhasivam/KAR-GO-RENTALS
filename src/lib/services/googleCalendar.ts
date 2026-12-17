import { createHash, createSign } from "crypto";
import { prisma } from "@/lib/prisma";
import { vehicleName } from "@/lib/utils";

/**
 * One-way sync of bookings to a Google Calendar, using a service account that
 * the calendar has been shared with ("Make changes to events").
 *
 * Env:
 *   GOOGLE_SERVICE_ACCOUNT_JSON  the service account key file (raw JSON or base64 of it)
 *   GOOGLE_CALENDAR_ID           the calendar to write to, e.g. the owner's gmail address
 *
 * With either unset, every call is a silent no-op, so the app works without it.
 *
 * The event id is derived from the booking id, so no database column is
 * needed: syncing is an idempotent "upsert by id", and cancelling deletes it.
 */

const TZ = "Asia/Kolkata";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";
const TIMEOUT_MS = 8000;

interface ServiceAccount { client_email: string; private_key: string }

function loadAccount(): ServiceAccount | null {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const text = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const j = JSON.parse(text);
    if (!j.client_email || !j.private_key) return null;
    return { client_email: j.client_email, private_key: String(j.private_key).replace(/\\n/g, "\n") };
  } catch {
    return null;
  }
}

const b64url = (v: string | Buffer) => Buffer.from(v).toString("base64url");

let cached: { token: string; exp: number } | null = null;

async function accessToken(acct: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({ iss: acct.client_email, scope: SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })
  );
  const sig = createSign("RSA-SHA256").update(`${head}.${claim}`).sign(acct.private_key);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${head}.${claim}.${b64url(sig)}`,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) throw new Error(`Google token error ${res.status}: ${json.error_description ?? json.error ?? "unknown"}`);
  cached = { token: json.access_token, exp: now + (json.expires_in ?? 3600) };
  return cached.token;
}

// Event ids must be 5-1024 chars of a-v and 0-9; a hex hash fits.
export const calendarEventId = (bookingId: string) => "kgr" + createHash("sha1").update(bookingId).digest("hex");

async function gcal(path: string, init: RequestInit, token: string) {
  return fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(process.env.GOOGLE_CALENDAR_ID!)}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/**
 * Creates, updates or removes the calendar event for a booking so it matches
 * the database. Never throws: a Google failure must never fail a booking.
 */
export async function syncBookingToCalendar(bookingId: string): Promise<void> {
  try {
    const acct = loadAccount();
    if (!acct || !process.env.GOOGLE_CALENDAR_ID) return;
    const token = await accessToken(acct);
    const id = calendarEventId(bookingId);

    const b = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { customer: true, vehicle: true, vehicleReturn: true },
    });
    if (!b || b.status === "CANCELLED") {
      const del = await gcal(`/events/${id}`, { method: "DELETE" }, token);
      if (!del.ok && del.status !== 404 && del.status !== 410) throw new Error(`Calendar delete ${del.status}`);
      return;
    }

    const start = b.pickupAt;
    // Returned: ends at the actual return. Otherwise the plan end; custom
    // plans have none, so show one day until the car comes back.
    const end = b.vehicleReturn?.returnAt ?? b.expectedReturnAt ?? new Date(start.getTime() + 24 * 3600 * 1000);
    const safeEnd = end.getTime() > start.getTime() ? end : new Date(start.getTime() + 3600 * 1000);
    const planLabel = b.rentalPlan === "CUSTOM" ? "Custom plan" : `${b.planUnits} x ${b.rentalPlan === "12HR" ? "12 hours" : "24 hours"}`;

    const event = {
      summary: `${b.customer.fullName} – ${vehicleName(b.vehicle)}`,
      location: b.pickupLocation,
      description: [
        `Booking: ${b.code} (${b.status})`,
        `Car: ${vehicleName(b.vehicle)} · ${b.vehicle.registrationNumber}`,
        `Customer: ${b.customer.fullName} · ${b.customer.mobile}`,
        `Plan: ${planLabel}`,
      ].join("\n"),
      start: { dateTime: start.toISOString(), timeZone: TZ },
      end: { dateTime: safeEnd.toISOString(), timeZone: TZ },
    };

    // Update if it exists, otherwise create it with our own id.
    let res = await gcal(`/events/${id}`, { method: "PATCH", body: JSON.stringify({ ...event, status: "confirmed" }) }, token);
    if (res.status === 404) res = await gcal("/events", { method: "POST", body: JSON.stringify({ ...event, id }) }, token);
    if (!res.ok) throw new Error(`Calendar write ${res.status}: ${(await res.text()).slice(0, 200)}`);
  } catch (err) {
    console.error("Google Calendar sync failed:", err instanceof Error ? err.message : err);
  }
}
