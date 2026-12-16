import { getDb, ensureSeeded } from "../lib/mongo.mjs";
import { embedText } from "../lib/gemini.mjs";
import { sha256Hex, recordAudit, cosineSimilarity } from "../lib/audit.mjs";
import { parseJsonBody, validateId, validateText, jsonResponse } from "../lib/validation.mjs";

export function createProofsHandlers({
  getDbFn = getDb,
  ensureSeededFn = ensureSeeded,
  embedTextFn = embedText,
} = {}) {
  async function GET(request) {
    try {
      const url = new URL(request.url, "https://titan-command-deck.vercel.app");
      const query = url.searchParams.get("q");

      const db = await getDbFn();
      await ensureSeededFn(db);
      const proofs = await db
        .collection("titan_proofs")
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();

      if (query && query.trim()) {
        const qCheck = validateText(query, { field: "q", min: 1, max: 300 });
        if (!qCheck.ok) {
          return jsonResponse({ ok: false, error: qCheck.error }, 400);
        }

        let queryVec = null;
        try {
          queryVec = await embedTextFn(qCheck.value, { request });
        } catch {
          queryVec = null;
        }

        const qLower = qCheck.value.toLowerCase();
        const scored = proofs.map((p) => {
          const lexical =
            (p.name?.toLowerCase().includes(qLower) ? 0.5 : 0) +
            (p.body?.toLowerCase().includes(qLower) ? 0.4 : 0);
          const semantic =
            queryVec && Array.isArray(p.embedding) ? cosineSimilarity(queryVec, p.embedding) : 0;
          return {
            ...p,
            embedding: undefined,
            score: Number((semantic > 0 ? semantic : lexical).toFixed(4)),
          };
        });
        scored.sort((a, b) => b.score - a.score);
        return jsonResponse({
          ok: true,
          mode: queryVec ? "gemini-embedding-2" : "lexical-fallback",
          proofs: scored,
        });
      }

      return jsonResponse({
        ok: true,
        proofs: proofs.map((p) => ({ ...p, embedding: undefined })),
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Failed to load proofs" }, 500);
    }
  }

  async function POST(request) {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }

    const { action, id } = parsed.data;
    if (action !== "verify") {
      return jsonResponse({ ok: false, error: "action must be 'verify'" }, 400);
    }

    const idCheck = validateId(id, "proof id");
    if (!idCheck.ok) {
      return jsonResponse({ ok: false, error: idCheck.error }, 400);
    }

    try {
      const db = await getDbFn();
      await ensureSeededFn(db);
      const proof = await db.collection("titan_proofs").findOne({ id: idCheck.value }, { projection: { _id: 0 } });
      if (!proof) {
        return jsonResponse({ ok: false, error: `Proof ${idCheck.value} not found` }, 404);
      }

      const computedHash = sha256Hex(proof.body);
      const verified = computedHash === proof.sha256;

      await recordAudit(db, {
        type: "PROOF_VERIFY",
        actor: "operator",
        targetId: proof.id,
        summary: `SHA-256 verification for ${proof.name}: ${verified ? "MATCH" : "MISMATCH"}`,
        metadata: { computedHash, storedHash: proof.sha256, verified },
      });

      return jsonResponse({
        ok: true,
        id: proof.id,
        name: proof.name,
        verified,
        computedHash,
        storedHash: proof.sha256,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Proof verification failed" }, 500);
    }
  }

  return { GET, POST };
}

const handlers = createProofsHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
