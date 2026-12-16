import { createHash } from "node:crypto";

/**
 * Compute deterministic SHA-256 hex digest over a canonical string or JSON payload.
 */
export function sha256Hex(input) {
  const canonical = typeof input === "string" ? input : JSON.stringify(input);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Append an immutable audit event to `titan_audit_logs` in MongoDB WAKE.
 */
export async function recordAudit(db, { type, actor = "operator", targetId = null, summary, metadata = {} }) {
  const entry = {
    type,
    actor,
    targetId,
    summary,
    metadata,
    createdAt: new Date().toISOString(),
  };
  await db.collection("titan_audit_logs").insertOne(entry);
  return entry;
}

/**
 * Cosine similarity between two numeric vectors (for Atlas Vector Search fallback).
 */
export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}
