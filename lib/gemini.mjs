import { GoogleGenAI } from "@google/genai";

const INTERACTION_MODEL = "gemini-4-hydrogen";
const DECISION_MODEL = "gemini-decision-2";
const EMBEDDING_MODEL = "gemini-embedding-2";

function resolveApiKey(apiKeyOverride) {
  const key = apiKeyOverride ?? process.env.GEMINI_API_KEY;
  if (typeof key !== "string" || !key.trim()) {
    throw new Error("GEMINI_API_KEY is not configured");
  }
  return key.trim();
}

/**
 * Run a stateful multi-turn interaction via Gemini 4 Hydrogen (Interactions API).
 */
export async function runMdiInteraction({
  prompt,
  systemInstruction,
  previousInteractionId = null,
  apiKeyOverride,
  clientOverride,
}) {
  const ai = clientOverride ?? new GoogleGenAI({ apiKey: resolveApiKey(apiKeyOverride) });
  const payload = {
    model: INTERACTION_MODEL,
    input: prompt,
    store: true,
  };
  if (systemInstruction) {
    payload.system_instruction = systemInstruction;
  }
  if (previousInteractionId) {
    payload.previous_interaction_id = previousInteractionId;
  }

  const interaction = await ai.interactions.create(payload);
  return {
    id: interaction.id ?? null,
    text: interaction.output_text ?? "",
    model: INTERACTION_MODEL,
  };
}

/**
 * Evaluate a hold ECN using Gemini Decision 2 (v1beta Decisions API) for calibrated risk triage.
 */
export async function triageHoldDecision({ hold, apiKeyOverride, clientOverride }) {
  const ai =
    clientOverride ??
    new GoogleGenAI({
      apiKey: resolveApiKey(apiKeyOverride),
      httpOptions: { apiVersion: "v1beta" },
    });

  const input = [
    `ECN: ${hold.ecn || hold.id}`,
    `Title: ${hold.title}`,
    `Declared Risk Class: ${hold.riskClass}`,
    `Reason: ${hold.reason}`,
    `Routing: ${hold.routing}`,
  ].join("\n");

  const result = await ai.decisions.create({
    model: DECISION_MODEL,
    input,
    questions: {
      requires_escalation: {
        type: "noul",
        instructions:
          "Does this engineering change notice pose high operational, security, or production outage risk requiring strict operator hold escalation?",
      },
      safe_to_release: {
        type: "noul",
        instructions:
          "Is this change low-risk and safe for routine operator release without additional security review?",
      },
    },
  });

  const esc = result.answers?.requires_escalation;
  const safe = result.answers?.safe_to_release;
  const escalationProb = typeof esc?.noul === "number" ? esc.noul : null;
  const safeProb = typeof safe?.noul === "number" ? safe.noul : null;

  return {
    model: DECISION_MODEL,
    escalationProb,
    safeProb,
    confidence: esc?.confidence ?? safe?.confidence ?? null,
    recommendation:
      escalationProb !== null && escalationProb >= 0.5 ? "HOLD / ESCALATE" : "CLEAR TO RELEASE",
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Generate a semantic embedding vector via gemini-embedding-2 for Proof Vault search.
 */
export async function embedText(text, { apiKeyOverride, clientOverride } = {}) {
  const ai = clientOverride ?? new GoogleGenAI({ apiKey: resolveApiKey(apiKeyOverride) });
  const res = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: text,
  });
  const values = res?.embeddings?.[0]?.values ?? res?.embedding?.values ?? null;
  return Array.isArray(values) ? values : null;
}
