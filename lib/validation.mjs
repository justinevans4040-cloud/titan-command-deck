/**
 * Strict input validation and sanitization helpers for TITAN Command Deck APIs.
 * Guards against oversized payloads, prototype pollution, and MongoDB operator injection.
 */

const MAX_BODY_BYTES = 64 * 1024;
const ALLOWED_DECISIONS = new Set(["released", "rejected"]);
const ALLOWED_CHANNELS = new Set([
  "Miss Vale Prime",
  "#qra-incident",
  "#ops-support",
  "#security-team",
  "The Britt",
  "ECHO",
]);

/**
 * Strip leading `$` and `.` from object keys recursively to block MongoDB operator injection
 * and ignore `__proto__` / `constructor` / `prototype`.
 */
export function sanitizePlainObject(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizePlainObject);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (k.startsWith("$") || k.includes(".")) continue;
      out[k] = sanitizePlainObject(v);
    }
    return out;
  }
  return value;
}

/**
 * Parse a JSON request body with a hard byte limit.
 */
export async function parseJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  const contentType = request.headers.get("content-type") || "";
  if (contentType && !contentType.toLowerCase().includes("application/json")) {
    return { ok: false, status: 415, error: "Content-Type must be application/json" };
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    return { ok: false, status: 413, error: "Request body exceeds 64 KB limit" };
  }
  if (!raw.trim()) {
    return { ok: false, status: 400, error: "Empty JSON body" };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "JSON body must be an object" };
    }
    return { ok: true, data: sanitizePlainObject(parsed) };
  } catch {
    return { ok: false, status: 400, error: "Malformed JSON body" };
  }
}

export function validateText(value, { field = "text", min = 1, max = 2000 } = {}) {
  if (typeof value !== "string") {
    return { ok: false, error: `${field} must be a string` };
  }
  const trimmed = value.trim();
  if (trimmed.length < min) {
    return { ok: false, error: `${field} is required` };
  }
  if (trimmed.length > max) {
    return { ok: false, error: `${field} exceeds ${max} characters` };
  }
  return { ok: true, value: trimmed };
}

export function validateId(value, field = "id") {
  if (typeof value !== "string") {
    return { ok: false, error: `${field} must be a string` };
  }
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) {
    return { ok: false, error: `Invalid ${field} format` };
  }
  return { ok: true, value: trimmed };
}

export function validateDecision(value) {
  if (typeof value !== "string") {
    return { ok: false, error: "decision must be a string" };
  }
  const normalized = value.trim().toLowerCase();
  if (!ALLOWED_DECISIONS.has(normalized)) {
    return { ok: false, error: "decision must be 'released' or 'rejected'" };
  }
  return { ok: true, value: normalized };
}

export function validateChannel(value) {
  if (typeof value !== "string") {
    return { ok: false, error: "channel must be a string" };
  }
  const trimmed = value.trim();
  if (!ALLOWED_CHANNELS.has(trimmed)) {
    return { ok: false, error: "Unknown comms channel" };
  }
  return { ok: true, value: trimmed };
}

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
