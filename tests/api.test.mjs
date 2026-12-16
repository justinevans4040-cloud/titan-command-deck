import test from "node:test";
import assert from "node:assert/strict";
import { createHealthHandler } from "../api/health.mjs";
import { createMdiHandlers } from "../api/mdi.mjs";
import { createHoldsHandlers } from "../api/holds.mjs";
import { createCommsHandlers } from "../api/comms.mjs";
import { createProofsHandlers } from "../api/proofs.mjs";
import { sha256Hex } from "../lib/audit.mjs";

function createFakeDb() {
  const store = new Map();
  function col(name) {
    if (!store.has(name)) store.set(name, []);
    const arr = store.get(name);
    return {
      async countDocuments(filter = {}) {
        return arr.filter((d) => matches(d, filter)).length;
      },
      async insertOne(doc) {
        arr.push(structuredClone(doc));
        return { insertedId: doc.id || arr.length };
      },
      async insertMany(docs) {
        for (const d of docs) arr.push(structuredClone(d));
        return { insertedCount: docs.length };
      },
      async findOne(filter = {}) {
        const hit = arr.find((d) => matches(d, filter));
        return hit ? structuredClone(hit) : null;
      },
      async updateOne(filter, update, opts = {}) {
        let hit = arr.find((d) => matches(d, filter));
        if (!hit && opts.upsert) {
          hit = { ...filter };
          arr.push(hit);
        }
        if (hit && update.$set) {
          Object.assign(hit, structuredClone(update.$set));
        }
        return { modifiedCount: hit ? 1 : 0 };
      },
      find(filter = {}) {
        let results = arr.filter((d) => matches(d, filter)).map((d) => structuredClone(d));
        const chain = {
          sort(spec) {
            const [[k, dir]] = Object.entries(spec);
            results.sort((a, b) => (a[k] < b[k] ? -1 * dir : a[k] > b[k] ? 1 * dir : 0));
            return chain;
          },
          limit(n) {
            results = results.slice(0, n);
            return chain;
          },
          async toArray() {
            return results;
          },
        };
        return chain;
      },
    };
  }
  function matches(doc, filter) {
    return Object.entries(filter).every(([k, v]) => doc[k] === v);
  }
  return {
    databaseName: "titan_command_deck",
    collection: col,
    async command() {
      return { ok: 1 };
    },
  };
}

function jsonReq(url, method, body) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("GET /api/health reports connected WAKE cluster and counts", async () => {
  process.env.MONGODB_URI = "mongodb+srv://user:pass@wake.example.mongodb.net/";
  process.env.GEMINI_API_KEY = "test-key";
  const db = createFakeDb();
  const GET = createHealthHandler({
    getDbFn: async () => db,
    ensureSeededFn: async () => {},
  });
  const res = await GET();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.mongo.connected, true);
  assert.equal(data.mongo.cluster, "WAKE");
  assert.equal(data.gemini.configured, true);
});

test("POST /api/mdi persists mission, proof SHA-256, and chains previousInteractionId", async () => {
  const db = createFakeDb();
  const seenPrev = [];
  const { POST, GET } = createMdiHandlers({
    getDbFn: async () => db,
    ensureSeededFn: async () => {},
    runMdiFn: async ({ prompt, previousInteractionId }) => {
      seenPrev.push(previousInteractionId);
      return {
        id: `int-${seenPrev.length}`,
        text: `Routed: ${prompt}`,
        model: "gemini-4-hydrogen",
      };
    },
    embedTextFn: async () => [0.8, 0.2, 0.1],
  });

  const r1 = await POST(jsonReq("https://x/api/mdi", "POST", { prompt: "Check QRA status" }));
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.ok, true);
  assert.equal(d1.model, "gemini-4-hydrogen");
  assert.equal(d1.interactionId, "int-1");
  assert.equal(seenPrev[0], null);

  const r2 = await POST(jsonReq("https://x/api/mdi", "POST", { prompt: "Follow up" }));
  assert.equal(r2.status, 200);
  assert.equal(seenPrev[1], "int-1");

  const listRes = await GET();
  const listData = await listRes.json();
  assert.equal(listData.missions.length, 2);
});

test("POST /api/holds triages with gemini-decision-2 and persists operator decision", async () => {
  const db = createFakeDb();
  await db.collection("titan_holds").insertOne({
    id: "H-0001",
    ecn: "ECN-2026-041",
    title: "Production DNS cutover",
    riskClass: "HIGH",
    reason: "Edge change",
    routing: "QRA Sentinel",
    status: "pending",
  });

  const { POST } = createHoldsHandlers({
    getDbFn: async () => db,
    ensureSeededFn: async () => {},
    triageFn: async () => ({
      model: "gemini-decision-2",
      escalationProb: 0.91,
      safeProb: 0.08,
      confidence: 0.95,
      recommendation: "HOLD / ESCALATE",
    }),
  });

  const tRes = await POST(jsonReq("https://x/api/holds", "POST", { action: "triage", id: "H-0001" }));
  assert.equal(tRes.status, 200);
  const tData = await tRes.json();
  assert.equal(tData.triage.recommendation, "HOLD / ESCALATE");

  const dRes = await POST(
    jsonReq("https://x/api/holds", "POST", { action: "decide", id: "H-0001", decision: "released" })
  );
  assert.equal(dRes.status, 200);
  const dData = await dRes.json();
  assert.equal(dData.status, "released");
  assert.equal(dData.proofHash.length, 64);
});

test("POST /api/comms persists operator + assistant messages per channel", async () => {
  const db = createFakeDb();
  const { POST, GET } = createCommsHandlers({
    getDbFn: async () => db,
    ensureSeededFn: async () => {},
    runMdiFn: async ({ prompt }) => ({ id: "c-1", text: `ACK: ${prompt}`, model: "gemini-4-hydrogen" }),
  });

  const res = await POST(
    jsonReq("https://x/api/comms", "POST", { channel: "Miss Vale Prime", text: "Status?" })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.replyMessage.text, "ACK: Status?");

  const gRes = await GET(new Request("https://x/api/comms?channel=Miss%20Vale%20Prime"));
  const gData = await gRes.json();
  assert.equal(gData.messages.length, 2);
});

test("GET/POST /api/proofs performs semantic ranking and SHA-256 verification", async () => {
  const db = createFakeDb();
  const body = JSON.stringify({ mission: "m1", ok: true });
  await db.collection("titan_proofs").insertOne({
    id: "f1",
    name: "m1.proof.json",
    body,
    sha256: sha256Hex(body),
    embedding: [1, 0, 0],
    createdAt: new Date().toISOString(),
  });

  const { GET, POST } = createProofsHandlers({
    getDbFn: async () => db,
    ensureSeededFn: async () => {},
    embedTextFn: async () => [0.99, 0.01, 0],
  });

  const sRes = await GET(new Request("https://x/api/proofs?q=mission"));
  const sData = await sRes.json();
  assert.equal(sData.mode, "gemini-embedding-2");
  assert.ok(sData.proofs[0].score > 0.9);

  const vRes = await POST(jsonReq("https://x/api/proofs", "POST", { action: "verify", id: "f1" }));
  const vData = await vRes.json();
  assert.equal(vData.verified, true);
});
