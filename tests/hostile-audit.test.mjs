import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMdiHandlers } from "../api/mdi.mjs";
import { createHoldsHandlers } from "../api/holds.mjs";
import { createCommsHandlers } from "../api/comms.mjs";
import { createProofsHandlers } from "../api/proofs.mjs";
import { sanitizePlainObject } from "../lib/validation.mjs";
import { sha256Hex } from "../lib/audit.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function makeMinimalDb(seedProof = null) {
  const cols = { titan_proofs: seedProof ? [seedProof] : [], titan_audit_logs: [] };
  return {
    databaseName: "titan_command_deck",
    collection(name) {
      if (!cols[name]) cols[name] = [];
      return {
        async countDocuments() {
          return cols[name].length;
        },
        async findOne(filter) {
          return cols[name].find((d) => Object.entries(filter).every(([k, v]) => d[k] === v)) ?? null;
        },
        async insertOne(doc) {
          cols[name].push(doc);
          return { insertedId: doc.id || 1 };
        },
      };
    },
  };
}

test("Rung 1: Reject oversized (>64KB), non-JSON, malformed, and array payloads", async () => {
  const { POST } = createMdiHandlers({ getDbFn: async () => makeMinimalDb(), ensureSeededFn: async () => {} });

  const nonJson = new Request("https://x/api/mdi", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: '{"prompt":"hi"}',
  });
  assert.equal((await POST(nonJson)).status, 415);

  const oversized = new Request("https://x/api/mdi", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "a".repeat(70 * 1024) }),
  });
  assert.equal((await POST(oversized)).status, 413);

  const malformed = new Request("https://x/api/mdi", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad json",
  });
  assert.equal((await POST(malformed)).status, 400);

  const arrayBody = new Request("https://x/api/mdi", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "[]",
  });
  assert.equal((await POST(arrayBody)).status, 400);
});

test("Rung 2: Strip MongoDB operator injection ($) and block prototype pollution", async () => {
  const hostile = JSON.parse('{"$ne":1,"__proto__":{"polluted":"yes"},"nested":{"$gt":"","ok":"yes"}}');
  const clean = sanitizePlainObject(hostile);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal("$ne" in clean, false);
  assert.equal("$gt" in clean.nested, false);
  assert.equal(clean.nested.ok, "yes");
});

test("Rung 3: Reject invalid IDs, spoofed decisions, and unknown comms channels", async () => {
  const { POST: holdPost } = createHoldsHandlers({ getDbFn: async () => makeMinimalDb(), ensureSeededFn: async () => {} });
  const badId = await holdPost(
    new Request("https://x/api/holds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "decide", id: "../etc/passwd", decision: "released" }),
    })
  );
  assert.equal(badId.status, 400);

  const { POST: commsPost } = createCommsHandlers({ getDbFn: async () => makeMinimalDb(), ensureSeededFn: async () => {} });
  const badChan = await commsPost(
    new Request("https://x/api/comms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "<script>alert(1)</script>", text: "hello" }),
    })
  );
  assert.equal(badChan.status, 400);
});

test("Rung 4: Zero hardcoded secrets in repo and XSS escaping present in titan-live.js", () => {
  const files = [
    "api/health.mjs",
    "api/mdi.mjs",
    "api/holds.mjs",
    "api/comms.mjs",
    "api/proofs.mjs",
    "lib/mongo.mjs",
    "lib/gemini.mjs",
    "assets/titan-live.js",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(/AIza[0-9A-Za-z_-]{20,}/.test(content), false, `Potential Google API key in ${rel}`);
    assert.equal(/mongodb\+srv:\/\/[^$\s"']+/.test(content), false, `Hardcoded MongoDB URI in ${rel}`);
  }
  const bridge = fs.readFileSync(path.join(ROOT, "assets/titan-live.js"), "utf8");
  assert.ok(bridge.includes("function esc("), "titan-live.js must escape HTML output");
});

test("Rung 5: Tampered Proof Vault body fails SHA-256 verification", async () => {
  const originalBody = JSON.stringify({ mission: "mis-1", status: "VERIFIED" });
  const tamperedProof = {
    id: "f-tamper",
    name: "tampered.proof.json",
    body: JSON.stringify({ mission: "mis-1", status: "FORGED" }),
    sha256: sha256Hex(originalBody),
  };
  const { POST } = createProofsHandlers({
    getDbFn: async () => makeMinimalDb(tamperedProof),
    ensureSeededFn: async () => {},
  });

  const res = await POST(
    new Request("https://x/api/proofs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "verify", id: "f-tamper" }),
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.verified, false);
});
