import { MongoClient } from "mongodb";
import { sha256Hex } from "./audit.mjs";

const DEFAULT_DB_NAME = "titan_command_deck";

/**
 * Validate MongoDB URI scheme without exposing credentials in errors or logs.
 */
export function validateMongoUri(uri) {
  if (typeof uri !== "string" || !uri.trim()) {
    throw new Error("MONGODB_URI is not configured");
  }
  const trimmed = uri.trim();
  if (!trimmed.startsWith("mongodb://") && !trimmed.startsWith("mongodb+srv://")) {
    throw new Error("MONGODB_URI must start with mongodb:// or mongodb+srv://");
  }
  return trimmed;
}

/**
 * Reuse a single MongoClient promise across Fluid Compute / serverless invocations.
 */
export async function getDb({ uriOverride, dbNameOverride, clientFactory } = {}) {
  const uri = validateMongoUri(uriOverride ?? process.env.MONGODB_URI);
  const dbName = dbNameOverride || process.env.MONGODB_DB || DEFAULT_DB_NAME;

  if (clientFactory) {
    const client = await clientFactory(uri);
    return client.db(dbName);
  }

  if (!globalThis.__titanMongoPromise || globalThis.__titanMongoUri !== uri) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
    });
    globalThis.__titanMongoUri = uri;
    globalThis.__titanMongoPromise = client.connect();
  }

  try {
    const client = await globalThis.__titanMongoPromise;
    return client.db(dbName);
  } catch (err) {
    globalThis.__titanMongoPromise = null;
    throw err;
  }
}

const SEED_HOLDS = [
  {
    id: "H-0001",
    ecn: "ECN-2026-041",
    title: "Production DNS cutover & TLS edge policy",
    riskClass: "HIGH",
    reason: "External edge routing change requires operator clearance before commit.",
    routing: "QRA Sentinel → Operator Hold",
    status: "pending",
    geminiTriage: null,
    decidedAt: null,
    decidedBy: null,
  },
  {
    id: "H-0002",
    ecn: "ECN-2026-042",
    title: "Atlas Vector Search index rollout on WAKE",
    riskClass: "MEDIUM",
    reason: "Index build touches live collection metadata; staged verification requested.",
    routing: "Core Eng → QRA Audit → Operator Hold",
    status: "pending",
    geminiTriage: null,
    decidedAt: null,
    decidedBy: null,
  },
  {
    id: "H-0003",
    ecn: "ECN-2026-043",
    title: "Telemetry retention window expansion (90d)",
    riskClass: "LOW",
    reason: "Storage quota delta within budget; awaiting sign-off.",
    routing: "Ops Support → Operator Hold",
    status: "pending",
    geminiTriage: null,
    decidedAt: null,
    decidedBy: null,
  },
  {
    id: "H-0004",
    ecn: "ECN-2026-044",
    title: "Autonomous PR merge gate relaxation",
    riskClass: "HIGH",
    reason: "Bypassing QRA Sentinel on core packages violates safety policy.",
    routing: "Security Team → Operator Hold",
    status: "pending",
    geminiTriage: null,
    decidedAt: null,
    decidedBy: null,
  },
];

const SEED_COMMS = [
  {
    id: "msg-seed-1",
    channel: "Miss Vale Prime",
    sender: "Miss Vale Prime",
    role: "assistant",
    text: "WAKE Atlas link armed and Gemini 4 Hydrogen online. Route work orders or type a directive.",
    createdAt: new Date(Date.now() - 120_000).toISOString(),
  },
  {
    id: "msg-seed-2",
    channel: "#qra-incident",
    sender: "QRA Sentinel",
    role: "assistant",
    text: "Monitoring 4 pending ECN holds. Use Gemini Risk Triage in Sheet 04 before releasing HIGH risk items.",
    createdAt: new Date(Date.now() - 90_000).toISOString(),
  },
];

const SEED_PROOFS = [
  {
    id: "f1",
    folder: "missions",
    name: "mis-5be2.proof.json",
    kind: "Proof",
    status: "VERIFIED",
    body: JSON.stringify(
      {
        mission: "mis-5be2",
        revision: 3,
        executor: "caretaker.fleet-health",
        result: "verified",
        store: "MongoDB Atlas WAKE",
      },
      null,
      2
    ),
    createdAt: new Date(Date.now() - 300_000).toISOString(),
  },
  {
    id: "f2",
    folder: "missions",
    name: "mis-c63f.proof.json",
    kind: "Proof",
    status: "VERIFIED",
    body: JSON.stringify(
      {
        mission: "mis-c63f",
        revision: 2,
        executor: "loom.clearance",
        result: "verified",
        store: "MongoDB Atlas WAKE",
      },
      null,
      2
    ),
    createdAt: new Date(Date.now() - 240_000).toISOString(),
  },
];

/**
 * Idempotently seed initial TITAN operational records into MongoDB WAKE without race-condition duplicates.
 */
export async function ensureSeeded(db) {
  const holdsCol = db.collection("titan_holds");
  await Promise.all(
    SEED_HOLDS.map((h) => holdsCol.updateOne({ id: h.id }, { $setOnInsert: { ...h } }, { upsert: true }))
  );

  const commsCol = db.collection("titan_comms");
  await Promise.all(
    SEED_COMMS.map((m) => commsCol.updateOne({ id: m.id }, { $setOnInsert: { ...m } }, { upsert: true }))
  );

  const proofsCol = db.collection("titan_proofs");
  await Promise.all(
    SEED_PROOFS.map((p) =>
      proofsCol.updateOne(
        { id: p.id },
        { $setOnInsert: { ...p, sha256: sha256Hex(p.body), embedding: null } },
        { upsert: true }
      )
    )
  );
}
