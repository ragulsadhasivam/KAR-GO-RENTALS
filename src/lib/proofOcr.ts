/**
 * Pulls customer details out of OCR text from Indian driving licences and ID
 * proofs (Aadhaar, PAN, Voter ID, Passport). OCR on phone photos is noisy, so
 * everything here is best-effort: callers only fill fields that are still
 * empty and staff review the result before saving.
 */

import type { ID_PROOF_TYPES } from "@/lib/constants";

export type IdProofType = (typeof ID_PROOF_TYPES)[number];

export interface ExtractedDetails {
  fullName?: string;
  drivingLicenceNumber?: string;
  /** yyyy-mm-dd */
  licenceExpiry?: string;
  idProofType?: IdProofType;
  idProofNumber?: string;
  address?: string;
}

/** Lines with enough Latin letters/digits to be worth reading (drops Tamil/Hindi lines Tesseract-eng garbles). */
function cleanLines(text: string) {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/[|_~`"“”‘’]/g, " ").replace(/\s+/g, " ").trim())
    .filter((l) => (l.match(/[A-Za-z0-9]/g)?.length ?? 0) >= 3);
}

/** In a token that should be digits, fix the usual OCR letter/digit swaps. */
function digitsOnly(s: string) {
  return s.replace(/[Oo]/g, "0").replace(/[Il|]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2");
}

function titleCase(s: string) {
  return s
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .trim();
}

const LABEL_WORDS = /\b(GOVERNMENT|INDIA|UNION|STATE|TAMIL|NADU|DRIVING|LICEN[CS]E|TRANSPORT|DEPARTMENT|AUTHORITY|DOB|DATE|BIRTH|MALE|FEMALE|ADDRESS|VALID|ISSUE|AADHAAR|INCOME|TAX|PERMANENT|ACCOUNT|NUMBER|ELECTION|COMMISSION|IDENTITY|CARD|REPUBLIC|PASSPORT|SIGNATURE|FATHER|HUSBAND|SON|DAUGHTER|WIFE|BLOOD|GROUP|HOLDER|ORGAN|DONOR|FORM|RULE|MOTOR|VEHICLES|VID|ENROLMENT)\b/i;

function cleanName(raw: string) {
  const name = raw
    .replace(/^[^A-Za-z]+/, "")
    .replace(/[^A-Za-z .]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length < 3 || name.length > 60) return undefined;
  if (LABEL_WORDS.test(name)) return undefined;
  if (name.split(" ").some((w) => w.length > 20)) return undefined;
  return titleCase(name);
}

function findName(lines: string[]) {
  // "Name : RAVI KUMAR" / "Name RAVI KUMAR" (skip "Father's Name", "S/D/W of").
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/(father|husband|guardian|s\/o|d\/o|w\/o|son|daughter|wife)/i.test(line)) continue;
    const m = line.match(/\bn[ao]r?[mn][aeo]\b\s*[:.\-]?\s*(.*)$/i);
    if (!m) continue;
    const sameLine = cleanName(m[1]);
    if (sameLine) return sameLine;
    const next = lines[i + 1] && cleanName(lines[i + 1]);
    if (next) return next;
  }
  // Aadhaar front: the name sits on the line just above "DOB" / "Year of Birth".
  for (let i = 1; i < lines.length; i++) {
    if (/(DOB|D\.O\.B|date of birth|year of birth|YoB)/i.test(lines[i])) {
      for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
        if (/\d/.test(lines[j])) continue; // a name line has no digits (skips address/PIN lines)
        const n = cleanName(lines[j]);
        if (n) return n;
      }
    }
  }
  // Licence card layouts differ and OCR often drops the "Name" label: take the first
  // all-letters line (2+ words) that comes after the licence-number / issue-date lines.
  const anchor = lines.findIndex((l) => /\b[A-Z]{2}[\s-]?\d{2}[\s-]?(?:19|20)\d{2}/i.test(l) || /\bDL\s*No/i.test(l));
  for (let i = anchor + 1; i < lines.length && anchor !== -1; i++) {
    const l = lines[i];
    if (/\d/.test(l) || !/^[A-Za-z .]+$/.test(l) || !l.includes(" ")) continue;
    const n = cleanName(l);
    if (n && n.split(" ").length >= 2) return n;
  }
  return undefined;
}

interface FoundDate {
  iso: string;
  time: number;
  index: number;
}

function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const re = /\b(\d{1,2})\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?((?:19|20)\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = Number(m[3]);
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    out.push({ iso, time: Date.UTC(y, mo - 1, d), index: m.index });
  }
  return out;
}

function findLicenceExpiry(text: string) {
  const dates = findDates(text);
  if (!dates.length) return undefined;
  // Prefer a date right after a "valid till / validity / expiry" label.
  const label = /(valid(?:ity)?\s*(?:till|upto|up to|\(nt\)|\(t\))?|expiry|expires)/gi;
  let m: RegExpExecArray | null;
  let best: FoundDate | undefined;
  while ((m = label.exec(text))) {
    const after = dates.filter((d) => d.index > m!.index && d.index - m!.index < 60);
    for (const d of after) if (!best || d.time > best.time) best = d;
  }
  if (best) return best.iso;
  // Otherwise the latest date on the card (birth and issue dates are earlier).
  return dates.reduce((a, b) => (b.time > a.time ? b : a)).iso;
}

function findLicenceNumber(text: string) {
  const upper = text.toUpperCase();
  // Current format: SS RR YYYY NNNNNNN, e.g. TN47 20190001234 / TN-4720190001234.
  const re = /\b([A-Z]{2})\s?[-]?\s?([0-9OIS]{2})[\s-]?((?:19|20|2O|1S)[0-9OIS]{2})[\s-]?([0-9OIS]{7})\b/g;
  const m = re.exec(upper);
  if (m) return `${m[1]}${digitsOnly(m[2])}${digitsOnly(m[3])}${digitsOnly(m[4])}`;
  // Older formats: state code, then 9-13 more digits/slashes.
  const old = upper.match(/\b([A-Z]{2})[\s-]?([0-9]{2})[\s/-]?([0-9]{6,11})\b/);
  if (old) return `${old[1]}${old[2]}${old[3]}`;
  return undefined;
}

function findAddress(lines: string[], name?: string) {
  const start = lines.findIndex((l) => /\baddr?e?s{0,2}\b\s*[:.\-]|\baddress\b|\badd\s*:/i.test(l));
  if (start === -1) return addressFromPin(lines, name);
  const parts: string[] = [];
  const first = lines[start].replace(/^.*?\badd(?:r(?:ess)?)?\b\s*[:.\-]?\s*/i, "").trim();
  if (first) parts.push(first);
  for (let i = start + 1; i < lines.length && parts.length < 6; i++) {
    const line = lines[i];
    if (/^(dob|date|valid|issue|signature|blood|vid|\d{4}\s\d{4}\s\d{4})/i.test(line)) break;
    parts.push(line);
    if (/\b\d{6}\b/.test(line)) break; // PIN code ends the address
  }
  const address = parts
    .join(", ")
    .replace(/\s*,\s*,+/g, ",")
    .replace(/[^A-Za-z0-9 ,./\-#()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return address.length >= 10 ? address.slice(0, 250) : undefined;
}

/** No "Address" label found: take the lines that end at a 6-digit PIN code. */
function addressFromPin(lines: string[], name?: string) {
  const pinAt = lines.findIndex((l) => /(?<![\d-])[1-9]\d{2}\s?\d{3}(?!\d)/.test(l) && !/\b[A-Z]{2}[\s-]?\d{2}[\s-]?(?:19|20)\d{2}/i.test(l) && !/\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/.test(l));
  if (pinAt === -1) return undefined;
  const parts: string[] = [lines[pinAt]];
  for (let i = pinAt - 1; i >= 0 && parts.length < 4; i--) {
    const l = lines[i];
    if ((name && l.toLowerCase().includes(name.toLowerCase())) || LABEL_WORDS.test(l) || /\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/.test(l) || (l.match(/[A-Za-z]/g)?.length ?? 0) < 4) break;
    parts.unshift(l);
  }
  const address = parts.join(", ").replace(/[^A-Za-z0-9 ,./\-#()]/g, "").replace(/\s+/g, " ").trim();
  return address.length >= 10 ? address.slice(0, 250) : undefined;
}

function findIdProof(text: string): Pick<ExtractedDetails, "idProofType" | "idProofNumber"> {
  const upper = text.toUpperCase();
  const pan = upper.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
  const voter = upper.match(/\b([A-Z]{3}[0-9]{7})\b/);
  const passport = upper.match(/\b([A-Z][0-9]{7})\b/);
  // 12 digits in 4-4-4 groups, not part of a 16-digit VID.
  const aadhaar = text.match(/(?<!\d ?)\b(\d{4}) ?(\d{4}) ?(\d{4})\b(?! ?\d)/);

  if (/INCOME\s*TAX|PERMANENT\s*ACCOUNT/.test(upper) && pan) return { idProofType: "PAN", idProofNumber: pan[1] };
  if (/ELECTION\s*COMMISSION|ELECTOR/.test(upper) && voter) return { idProofType: "Voter ID", idProofNumber: voter[1] };
  if (/PASSPORT/.test(upper) && passport) return { idProofType: "Passport", idProofNumber: passport[1] };
  if (aadhaar) return { idProofType: "Aadhaar", idProofNumber: `${aadhaar[1]} ${aadhaar[2]} ${aadhaar[3]}` };
  if (pan) return { idProofType: "PAN", idProofNumber: pan[1] };
  if (voter) return { idProofType: "Voter ID", idProofNumber: voter[1] };
  return {};
}

/** Details from a driving licence photo (front or back). */
export function extractFromLicence(text: string): ExtractedDetails {
  const lines = cleanLines(text);
  const fullName = findName(lines);
  return {
    fullName,
    drivingLicenceNumber: findLicenceNumber(text),
    licenceExpiry: findLicenceExpiry(text),
    address: findAddress(lines, fullName),
  };
}

/** Details from an ID proof photo (front or back). */
export function extractFromIdProof(text: string): ExtractedDetails {
  const lines = cleanLines(text);
  return { fullName: findName(lines), ...findIdProof(text), address: findAddress(lines) };
}

/** Copies extracted details into a form, only into fields that are still empty. */
export function fillEmptyFields<T extends object>(form: T, details: ExtractedDetails): T {
  const next = { ...form } as Record<string, unknown>;
  for (const [key, value] of Object.entries(details)) {
    if (value && key in next && !String(next[key] ?? "").trim()) next[key] = value;
  }
  return next as T;
}
