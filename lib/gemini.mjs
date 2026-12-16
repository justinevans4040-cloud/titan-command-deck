import { GoogleGenAI } from "@google/genai";

const INTERACTION_MODEL = "gemini-4-hydrogen";
const GATEWAY_FALLBACK_MODELS = ["google/gemini-4-hydrogen", "google/gemini-3.5-flash-lite", "google/gemini-3.1-flash-lite"];
const DECISION_MODEL = "gemini-decision-2";
const EMBEDDING_MODEL = "gemini-embedding-2";
const AI_GATEWAY_BASE = "https://ai-gateway.vercel.sh/v1";

export function getGeminiAuthConfig(request = null) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    return { configured: true, mode: "gemini_api_key", token: apiKey };
  }
  const headerToken = request?.headers?.get?.("x-vercel-oidc-token")?.trim();
  const gatewayToken = (process.env.AI_GATEWAY_API_KEY || headerToken || process.env.VERCEL_OIDC_TOKEN)?.trim();
  if (gatewayToken) {
    return { configured: true, mode: "vercel_ai_gateway_oidc", token: gatewayToken };
  }
  return { configured: false, mode: "missing", token: null };
}

async function callGatewayChat({ model, systemInstruction, prompt, token, responseFormat }) {
  const messages = [];
  if (systemInstruction) {
    messages.push({ role: "system", content: systemInstruction });
  }
  messages.push({ role: "user", content: prompt });

  const body = { model, messages };
  if (responseFormat) {
    body.response_format = responseFormat;
  }

  const res = await fetch(`${AI_GATEWAY_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `AI Gateway HTTP ${res.status}`);
  }
  return {
    id: data.id ?? null,
    text: data?.choices?.[0]?.message?.content ?? "",
    model,
  };
}

/**
 * Run a stateful multi-turn interaction via Gemini 4 Hydrogen (direct @google/genai or Vercel AI Gateway OIDC).
 */
export async function runMdiInteraction({
  prompt,
  systemInstruction,
  previousInteractionId = null,
  apiKeyOverride,
  clientOverride,
  request = null,
}) {
  if (clientOverride || apiKeyOverride || process.env.GEMINI_API_KEY?.trim()) {
    const ai =
      clientOverride ??
      new GoogleGenAI({ apiKey: (apiKeyOverride ?? process.env.GEMINI_API_KEY).trim() });
    const payload = {
      model: INTERACTION_MODEL,
      input: prompt,
      store: true,
      generation_config: { thinking_level: "minimal" },
    };
    if (systemInstruction) payload.system_instruction = systemInstruction;
    if (previousInteractionId) payload.previous_interaction_id = previousInteractionId;

    const interaction = await ai.interactions.create(payload);
    return {
      id: interaction.id ?? null,
      text: interaction.output_text ?? "",
      model: INTERACTION_MODEL,
    };
  }

  const auth = getGeminiAuthConfig(request);
  if (!auth.configured) {
    throw new Error("Neither GEMINI_API_KEY nor Vercel AI Gateway OIDC token is configured");
  }
  let lastErr = null;
  for (const gwModel of GATEWAY_FALLBACK_MODELS) {
    try {
      return await callGatewayChat({
        model: gwModel,
        systemInstruction,
        prompt,
        token: auth.token,
      });
    } catch (err) {
      lastErr = err;
      if (!String(err?.message || "").includes("Free tier users do not have access")) {
        throw err;
      }
    }
  }
  throw lastErr;
}

/**
 * Evaluate a hold ECN using Gemini Decision 2 (direct v1beta Decisions API or Vercel AI Gateway fallback).
 */
export async function triageHoldDecision({ hold, apiKeyOverride, clientOverride, request = null }) {
  const input = [
    `ECN: ${hold.ecn || hold.id}`,
    `Title: ${hold.title}`,
    `Declared Risk Class: ${hold.riskClass}`,
    `Reason: ${hold.reason}`,
    `Routing: ${hold.routing}`,
  ].join("\n");

  if (clientOverride || apiKeyOverride || process.env.GEMINI_API_KEY?.trim()) {
    const ai =
      clientOverride ??
      new GoogleGenAI({
        apiKey: (apiKeyOverride ?? process.env.GEMINI_API_KEY).trim(),
        httpOptions: { apiVersion: "v1beta" },
      });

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

  const auth = getGeminiAuthConfig(request);
  if (!auth.configured) {
    throw new Error("Neither GEMINI_API_KEY nor Vercel AI Gateway OIDC token is configured");
  }

  let res = null;
  let lastErr = null;
  for (const gwModel of GATEWAY_FALLBACK_MODELS) {
    try {
      res = await callGatewayChat({
        model: gwModel,
        systemInstruction:
          'Return strict JSON only: {"escalationProb": number 0..1, "safeProb": number 0..1, "confidence": number 0..1, "recommendation": "HOLD / ESCALATE" | "CLEAR TO RELEASE"}.',
        prompt: `Evaluate operational/security risk for this ECN hold:\n${input}`,
        token: auth.token,
        responseFormat: { type: "json_object" },
      });
      break;
    } catch (err) {
      lastErr = err;
      if (!String(err?.message || "").includes("Free tier users do not have access")) {
        throw err;
      }
    }
  }
  if (!res) throw lastErr;

  let parsed = {};
  try {
    parsed = JSON.parse(res.text);
  } catch {
    parsed = {};
  }
  const escalationProb = typeof parsed.escalationProb === "number" ? parsed.escalationProb : 0.5;
  const safeProb = typeof parsed.safeProb === "number" ? parsed.safeProb : Number((1 - escalationProb).toFixed(2));
  return {
    model: `${res.model} (via AI Gateway)`,
    escalationProb,
    safeProb,
    confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.8,
    recommendation:
      escalationProb >= 0.5 ? "HOLD / ESCALATE" : "CLEAR TO RELEASE",
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Generate a semantic embedding vector via gemini-embedding-2 (direct or Vercel AI Gateway OIDC).
 */
export async function embedText(text, { apiKeyOverride, clientOverride, request = null } = {}) {
  if (clientOverride || apiKeyOverride || process.env.GEMINI_API_KEY?.trim()) {
    const ai =
      clientOverride ??
      new GoogleGenAI({ apiKey: (apiKeyOverride ?? process.env.GEMINI_API_KEY).trim() });
    const res = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: text,
    });
    const values = res?.embeddings?.[0]?.values ?? res?.embedding?.values ?? null;
    return Array.isArray(values) ? values : null;
  }

  const auth = getGeminiAuthConfig(request);
  if (!auth.configured) {
    return null;
  }

  const res = await fetch(`${AI_GATEWAY_BASE}/embeddings`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${auth.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: `google/${EMBEDDING_MODEL}`,
      input: text,
    }),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => ({}));
  const vec = data?.data?.[0]?.embedding ?? null;
  return Array.isArray(vec) ? vec : null;
}
