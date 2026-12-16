import { getDb, ensureSeeded } from "../lib/mongo.mjs";
import { triageHoldDecision } from "../lib/gemini.mjs";
import { sha256Hex, recordAudit } from "../lib/audit.mjs";
import { parseJsonBody, validateId, validateDecision, jsonResponse } from "../lib/validation.mjs";

export function createHoldsHandlers({
  getDbFn = getDb,
  ensureSeededFn = ensureSeeded,
  triageFn = triageHoldDecision,
} = {}) {
  async function GET() {
    try {
      const db = await getDbFn();
      await ensureSeededFn(db);
      const holds = await db
        .collection("titan_holds")
        .find({}, { projection: { _id: 0 } })
        .sort({ id: 1 })
        .toArray();
      return jsonResponse({ ok: true, holds });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Failed to fetch holds" }, 500);
    }
  }

  async function POST(request) {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }

    const { action, id, decision, operator } = parsed.data;
    const idCheck = validateId(id, "hold id");
    if (!idCheck.ok) {
      return jsonResponse({ ok: false, error: idCheck.error }, 400);
    }

    if (action !== "decide" && action !== "triage") {
      return jsonResponse({ ok: false, error: "action must be 'decide' or 'triage'" }, 400);
    }

    try {
      const db = await getDbFn();
      await ensureSeededFn(db);

      const hold = await db.collection("titan_holds").findOne({ id: idCheck.value }, { projection: { _id: 0 } });
      if (!hold) {
        return jsonResponse({ ok: false, error: `Hold ${idCheck.value} not found` }, 404);
      }

      if (action === "triage") {
        const triage = await triageFn({ hold, request });
        await db.collection("titan_holds").updateOne(
          { id: hold.id },
          { $set: { geminiTriage: triage } }
        );
        await recordAudit(db, {
          type: "HOLD_TRIAGE",
          actor: triage.model,
          targetId: hold.id,
          summary: `Gemini Decision 2 triaged ${hold.id}: ${triage.recommendation}`,
          metadata: triage,
        });
        return jsonResponse({ ok: true, id: hold.id, triage });
      }

      const decisionCheck = validateDecision(decision);
      if (!decisionCheck.ok) {
        return jsonResponse({ ok: false, error: decisionCheck.error }, 400);
      }

      const decidedAt = new Date().toISOString();
      const decidedBy = typeof operator === "string" && operator.trim() ? operator.trim().slice(0, 64) : "operator";

      await db.collection("titan_holds").updateOne(
        { id: hold.id },
        {
          $set: {
            status: decisionCheck.value,
            decidedAt,
            decidedBy,
          },
        }
      );

      const proofBody = JSON.stringify(
        {
          holdId: hold.id,
          ecn: hold.ecn,
          decision: decisionCheck.value,
          decidedBy,
          decidedAt,
          store: "MongoDB Atlas WAKE",
        },
        null,
        2
      );
      const proofHash = sha256Hex(proofBody);

      await Promise.all([
        db.collection("titan_proofs").insertOne({
          id: `prf-${hold.id}-${Date.now().toString(36)}`,
          folder: "missions",
          name: `${hold.id.toLowerCase()}-${decisionCheck.value}.proof.json`,
          kind: "ECN Decision",
          status: "VERIFIED",
          body: proofBody,
          sha256: proofHash,
          embedding: null,
          createdAt: decidedAt,
        }),
        recordAudit(db, {
          type: "HOLD_DECISION",
          actor: decidedBy,
          targetId: hold.id,
          summary: `Operator ${decisionCheck.value} ${hold.id} (${hold.ecn})`,
          metadata: { decision: decisionCheck.value, proofHash },
        }),
      ]);

      return jsonResponse({
        ok: true,
        id: hold.id,
        status: decisionCheck.value,
        decidedAt,
        decidedBy,
        proofHash,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Hold operation failed" }, 502);
    }
  }

  return { GET, POST };
}

const handlers = createHoldsHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
