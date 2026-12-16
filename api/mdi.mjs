import { getDb, ensureSeeded } from "../lib/mongo.mjs";
import { runMdiInteraction, embedText } from "../lib/gemini.mjs";
import { sha256Hex, recordAudit } from "../lib/audit.mjs";
import { parseJsonBody, validateText, jsonResponse } from "../lib/validation.mjs";

export function createMdiHandlers({
  getDbFn = getDb,
  ensureSeededFn = ensureSeeded,
  runMdiFn = runMdiInteraction,
  embedTextFn = embedText,
} = {}) {
  async function GET() {
    try {
      const db = await getDbFn();
      await ensureSeededFn(db);
      const missions = await db
        .collection("titan_missions")
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(20)
        .toArray();
      return jsonResponse({ ok: true, missions });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Failed to load MDI missions" }, 500);
    }
  }

  async function POST(request) {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }

    const promptCheck = validateText(parsed.data.prompt, { field: "prompt", min: 1, max: 2000 });
    if (!promptCheck.ok) {
      return jsonResponse({ ok: false, error: promptCheck.error }, 400);
    }

    try {
      const db = await getDbFn();
      await ensureSeededFn(db);

      const [pendingHolds, recentMissions, threadState] = await Promise.all([
        db.collection("titan_holds").find({ status: "pending" }, { projection: { _id: 0, id: 1, ecn: 1, title: 1, riskClass: 1 } }).toArray(),
        db.collection("titan_missions").find({}, { projection: { _id: 0, id: 1, prompt: 1, status: 1 } }).sort({ createdAt: -1 }).limit(5).toArray(),
        db.collection("titan_threads").findOne({ threadId: "mdi-primary" }),
      ]);

      const systemInstruction = [
        "You are Miss Vale Prime, the lead orchestration intelligence for TITAN Command Deck (ForgeFront Systems / Wake Industries).",
        "You are wired live to MongoDB Atlas cluster WAKE.",
        `Current pending ECN holds (${pendingHolds.length}): ${pendingHolds.map((h) => `${h.id} [${h.riskClass}] ${h.title}`).join("; ") || "None"}.`,
        `Recent missions (${recentMissions.length}): ${recentMissions.map((m) => `${m.id}: ${m.prompt.slice(0, 60)}`).join(" | ") || "None yet"}.`,
        "Respond concisely in an industrial command-deck tone: give the routed lane, concrete action/assessment, and verification status.",
      ].join("\n");

      const aiResult = await runMdiFn({
        prompt: promptCheck.value,
        systemInstruction,
        previousInteractionId: threadState?.lastInteractionId ?? null,
        request,
      });

      const missionId = `mis-${Date.now().toString(36)}`;
      const now = new Date().toISOString();
      const proofObj = {
        mission: missionId,
        prompt: promptCheck.value,
        reply: aiResult.text,
        model: aiResult.model,
        interactionId: aiResult.id,
        store: "MongoDB Atlas WAKE",
        timestamp: now,
      };
      const proofBody = JSON.stringify(proofObj, null, 2);
      const proofHash = sha256Hex(proofBody);

      let embedding = null;
      try {
        embedding = await embedTextFn(`${promptCheck.value}\n${aiResult.text}`, { request });
      } catch {
        embedding = null;
      }

      await Promise.all([
        db.collection("titan_missions").insertOne({
          id: missionId,
          prompt: promptCheck.value,
          reply: aiResult.text,
          model: aiResult.model,
          interactionId: aiResult.id,
          proofHash,
          status: "VERIFIED",
          createdAt: now,
        }),
        db.collection("titan_proofs").insertOne({
          id: `prf-${missionId}`,
          folder: "missions",
          name: `${missionId}.proof.json`,
          kind: "Proof",
          status: "VERIFIED",
          body: proofBody,
          sha256: proofHash,
          embedding,
          createdAt: now,
        }),
        db.collection("titan_threads").updateOne(
          { threadId: "mdi-primary" },
          { $set: { lastInteractionId: aiResult.id, updatedAt: now } },
          { upsert: true }
        ),
        recordAudit(db, {
          type: "MDI_COMMAND",
          actor: "operator",
          targetId: missionId,
          summary: `MDI routed via ${aiResult.model}: ${promptCheck.value.slice(0, 80)}`,
          metadata: { interactionId: aiResult.id, proofHash },
        }),
      ]);

      return jsonResponse({
        ok: true,
        missionId,
        interactionId: aiResult.id,
        model: aiResult.model,
        reply: aiResult.text,
        proofHash,
        persisted: true,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "MDI execution failed" }, 502);
    }
  }

  return { GET, POST };
}

const handlers = createMdiHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
