// Milestone 6 - rules for CMS content, kept free of Prisma and Nest so they are tested on their own.
// Content is a flat map of plain text keyed by the registry ("hero.title" -> "..."). Never HTML.
import { CMS_PAGES, isCmsPage } from './cms-registry';

export const MAX_CONTENT_CHARS = 60000; // whole page, all values together
export const MAX_NOTE_CHARS = 200;
const MAX_KEYS_IN_AUDIT = 50;

export interface ValidationResult { clean: Record<string, string>; errors: string[] }

// Characters that have no place in plain website copy: control characters (newline and tab are allowed in
// paragraphs only) and the zero-width / bidi override characters used to disguise text.
// eslint-disable-next-line no-control-regex -- finding control characters is the purpose
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

export function validateContent(pageKey: string, input: unknown): ValidationResult {
  const errors: string[] = [];
  const clean: Record<string, string> = {};
  if (!isCmsPage(pageKey)) return { clean, errors: [`Unknown page "${pageKey}"`] };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { clean, errors: ['Content must be an object of text values'] };
  const fields = CMS_PAGES[pageKey].fields;
  let total = 0;
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    const def = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : null;
    if (!def) { errors.push(`"${key}" is not an editable field on this page`); continue; }
    if (typeof raw !== 'string') { errors.push(`"${key}" must be text`); continue; }
    // line endings and surrounding space are normalised; a blank value means "use the built-in text", so it is dropped
    let v = raw.replace(/\r\n?/g, '\n').trim();
    if (!def.multiline) v = v.replace(/\s*\n+\s*/g, ' ');
    if (!v) continue;
    if (/[<>]/.test(v)) { errors.push(`${def.label}: HTML is not allowed - write plain text (no < or > characters)`); continue; }
    if (CONTROL.test(v.replace(/\n/g, '')) || INVISIBLE.test(v)) { errors.push(`${def.label}: contains characters that are not allowed`); continue; }
    if (/javascript\s*:|data\s*:\s*text\/html/i.test(v)) { errors.push(`${def.label}: scripts and data links are not allowed`); continue; }
    if (v.length > def.max) { errors.push(`${def.label}: ${v.length} characters, the limit is ${def.max}`); continue; }
    total += v.length;
    clean[key] = v;
  }
  if (total > MAX_CONTENT_CHARS) errors.push(`The page is too long (${total} characters, the limit is ${MAX_CONTENT_CHARS})`);
  return { clean, errors };
}

export function cleanNote(note: unknown): string | null {
  if (typeof note !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- deliberately removes control characters
  const n = note.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  return n ? n.slice(0, MAX_NOTE_CHARS) : null;
}

// Keys that differ between two contents (added, changed or removed), sorted, capped for the audit record.
export function changedKeys(before: Record<string, string> | null | undefined, after: Record<string, string> | null | undefined): string[] {
  const a = before || {}; const b = after || {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter(k => a[k] !== b[k]).sort().slice(0, MAX_KEYS_IN_AUDIT);
}

// Only keys the registry still knows, only strings. Used on everything that leaves the server.
export function publicContent(pageKey: string, stored: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isCmsPage(pageKey) || !stored || typeof stored !== 'object') return out;
  const fields = CMS_PAGES[pageKey].fields;
  for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
    if (Object.prototype.hasOwnProperty.call(fields, k) && typeof v === 'string') out[k] = v;
  }
  return out;
}

// What a visitor would see: the built-in text with published values on top, key by key.
export function effectiveContent(pageKey: string, ...layers: Array<Record<string, string> | null | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isCmsPage(pageKey)) return out;
  for (const [k, def] of Object.entries(CMS_PAGES[pageKey].fields)) out[k] = def.default;
  for (const layer of layers) Object.assign(out, layer || {});
  return out;
}
