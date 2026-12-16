import { getDb, ensureSeeded } from "../lib/mongo.mjs";
import { jsonResponse } from "../lib/validation.mjs";

export function createHealthHandler({ getDbFn = getDb, ensureSeededFn = ensureSeeded } = {}) {
  return async function GET() {
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
    const mongoConfigured = Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim());

    if (!mongoConfigured) {
      return jsonResponse(
        {
          ok: false,
          mongo: { connected: false, cluster: "WAKE", error: "MONGODB_URI not configured" },
          gemini: { configured: geminiConfigured, models: ["gemini-4-hydrogen", "gemini-decision-2", "gemini-embedding-2"] },
        },
        503
      );
    }

    try {
      const db = await getDbFn();
      await db.command({ ping: 1 });
      await ensureSeededFn(db);

      const [holdsPending, holdsTotal, missions, comms, proofs, audits] = await Promise.all([
        db.collection("titan_holds").countDocuments({ status: "pending" }),
        db.collection("titan_holds").countDocuments(),
        db.collection("titan_missions").countDocuments(),
        db.collection("titan_comms").countDocuments(),
        db.collection("titan_proofs").countDocuments(),
        db.collection("titan_audit_logs").countDocuments(),
      ]);

      return jsonResponse({
        ok: true,
        mongo: {
          connected: true,
          cluster: "WAKE",
          db: db.databaseName,
        },
        gemini: {
          configured: geminiConfigured,
          models: ["gemini-4-hydrogen", "gemini-decision-2", "gemini-embedding-2"],
        },
        counts: { holdsPending, holdsTotal, missions, comms, proofs, audits },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      return jsonResponse(
        {
          ok: false,
          mongo: { connected: false, cluster: "WAKE", error: err.message || "MongoDB ping failed" },
          gemini: { configured: geminiConfigured },
        },
        503
      );
    }
  };
}

export const GET = createHealthHandler();
