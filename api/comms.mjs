import { getDb, ensureSeeded } from "../lib/mongo.mjs";
import { runMdiInteraction } from "../lib/gemini.mjs";
import { recordAudit } from "../lib/audit.mjs";
import { parseJsonBody, validateChannel, validateText, jsonResponse } from "../lib/validation.mjs";

export function createCommsHandlers({
  getDbFn = getDb,
  ensureSeededFn = ensureSeeded,
  runMdiFn = runMdiInteraction,
} = {}) {
  async function GET(request) {
    try {
      const url = new URL(request.url, "https://titan-command-deck.vercel.app");
      const channelParam = url.searchParams.get("channel");
      const filter = {};
      if (channelParam) {
        const chCheck = validateChannel(channelParam);
        if (!chCheck.ok) {
          return jsonResponse({ ok: false, error: chCheck.error }, 400);
        }
        filter.channel = chCheck.value;
      }

      const db = await getDbFn();
      await ensureSeededFn(db);
      const messages = await db
        .collection("titan_comms")
        .find(filter, { projection: { _id: 0 } })
        .sort({ createdAt: 1 })
        .limit(100)
        .toArray();
      return jsonResponse({ ok: true, messages });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Failed to load comms" }, 500);
    }
  }

  async function POST(request) {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
    }

    const chCheck = validateChannel(parsed.data.channel || "Miss Vale Prime");
    if (!chCheck.ok) {
      return jsonResponse({ ok: false, error: chCheck.error }, 400);
    }

    const textCheck = validateText(parsed.data.text, { field: "text", min: 1, max: 2000 });
    if (!textCheck.ok) {
      return jsonResponse({ ok: false, error: textCheck.error }, 400);
    }

    const sender =
      typeof parsed.data.sender === "string" && parsed.data.sender.trim()
        ? parsed.data.sender.trim().slice(0, 64)
        : "Operator";

    try {
      const db = await getDbFn();
      await ensureSeededFn(db);

      const now = new Date().toISOString();
      const operatorMsg = {
        id: `msg-${Date.now().toString(36)}-u`,
        channel: chCheck.value,
        sender,
        role: "operator",
        text: textCheck.value,
        createdAt: now,
      };
      await db.collection("titan_comms").insertOne(operatorMsg);

      const threadKey = `comms:${chCheck.value}`;
      const threadState = await db.collection("titan_threads").findOne({ threadId: threadKey });

      const aiResult = await runMdiFn({
        prompt: textCheck.value,
        systemInstruction: `You are ${chCheck.value} on the TITAN Command Deck Vale Comms mesh, backed by MongoDB Atlas WAKE. Reply concisely and operationally.`,
        previousInteractionId: threadState?.lastInteractionId ?? null,
        request,
      });

      const replyMsg = {
        id: `msg-${Date.now().toString(36)}-a`,
        channel: chCheck.value,
        sender: chCheck.value,
        role: "assistant",
        text: aiResult.text,
        model: aiResult.model,
        interactionId: aiResult.id,
        createdAt: new Date().toISOString(),
      };

      await Promise.all([
        db.collection("titan_comms").insertOne(replyMsg),
        db.collection("titan_threads").updateOne(
          { threadId: threadKey },
          { $set: { lastInteractionId: aiResult.id, updatedAt: replyMsg.createdAt } },
          { upsert: true }
        ),
        recordAudit(db, {
          type: "VALE_COMMS",
          actor: sender,
          targetId: chCheck.value,
          summary: `Comms TX on ${chCheck.value}: ${textCheck.value.slice(0, 80)}`,
          metadata: { interactionId: aiResult.id },
        }),
      ]);

      return jsonResponse({
        ok: true,
        channel: chCheck.value,
        operatorMessage: { ...operatorMsg, _id: undefined },
        replyMessage: { ...replyMsg, _id: undefined },
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Comms transmission failed" }, 502);
    }
  }

  return { GET, POST };
}

const handlers = createCommsHandlers();
export const GET = handlers.GET;
export const POST = handlers.POST;
