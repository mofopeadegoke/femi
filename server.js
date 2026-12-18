// Femi: persona chat proof of concept.
// One continuous conversation saved to data/history.json and replayed to the model each turn.
// Tuning: corrected replies go to examples.md, rules go to notes.md; both are re-read on every message.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
if (fs.existsSync(path.join(here, ".env"))) process.loadEnvFile(path.join(here, ".env"));

const MODEL = process.env.FEMI_MODEL || "claude-sonnet-5-5";
const PORT = Number(process.env.PORT) || 3000;
const MAX_HISTORY = 80; // messages replayed to the model (40 exchanges)

// Anthropic-hosted web tools: no code of ours runs them. Web fetch only opens URLs
// already in the conversation (pasted by the user or found by a search).
const WEB_TOOLS = [
  { type: "web_search_20260318", name: "web_search", max_uses: 3 },
  { type: "web_fetch_20260318", name: "web_fetch", max_uses: 3, max_content_tokens: 20000 },
];

const files = {
  prompt: path.join(here, "system-prompt.md"),
  examples: path.join(here, "examples.md"),
  slang: path.join(here, "slang.md"),
  notes: path.join(here, "notes.md"),
  history: path.join(here, "data", "history.json"),
};

const client = new Anthropic();

// ---------- storage ----------

const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : "");

function loadHistory() {
  if (!fs.existsSync(files.history)) return [];
  return JSON.parse(fs.readFileSync(files.history, "utf8"));
}

function saveHistory(history) {
  fs.mkdirSync(path.dirname(files.history), { recursive: true });
  fs.writeFileSync(files.history, JSON.stringify(history, null, 2));
}

// ---------- prompt ----------

function buildSystem() {
  const sections = [readText(files.prompt)];
  const examples = readText(files.examples);
  const slang = readText(files.slang);
  const notes = readText(files.notes);
  if (examples) sections.push(`# Example conversations\n\n${examples}`);
  if (slang) sections.push(`# Current slang\n\n${slang}`);
  if (notes) sections.push(`# Tuning notes\n\n${notes}`);
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return [
    { type: "text", text: sections.join("\n\n"), cache_control: { type: "ephemeral" } },
    { type: "text", text: `Today is ${today}.` },
  ];
}

function toApiMessages(history) {
  let recent = history.slice(-MAX_HISTORY);
  while (recent.length && recent[0].role !== "user") recent = recent.slice(1);
  return recent.map((m) => ({ role: m.role, content: m.content }));
}

// ---------- handlers ----------

async function handleChat(req, res) {
  const { text } = await readJson(req);
  if (!text || !text.trim()) return sendJson(res, 400, { error: "empty message" });

  const history = loadHistory();
  const userMsg = { id: crypto.randomUUID(), role: "user", content: text.trim(), ts: Date.now() };
  const messages = toApiMessages([...history, userMsg]);

  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache" });
  const emit = (obj) => res.write(JSON.stringify(obj) + "\n");

  try {
    const system = buildSystem();
    let reply = "";
    let afterTool = false; // text resuming after a search/fetch gets a paragraph break
    let container; // web tools run their filtering in a code-execution container; keep it across resumes
    let final;

    // Server-side web tools run on Anthropic's side. A long tool turn can stop with
    // "pause_turn": send the paused response back unchanged and the server carries on.
    for (let resumes = 0; ; resumes++) {
      const stream = client.beta.messages.stream({
        model: MODEL,
        max_tokens: 4000,
        // Chat doesn't need extended thinking; this also keeps history plain text, so fixing old replies is safe.
        thinking: { type: "between_tools" },
        output_config: { effort: "low" },
        system,
        messages,
        tools: WEB_TOOLS,
        ...(container ? { container } : {}),
        // If a safety classifier declines, retry on the recommended fallback model server-side.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "server_tool_use") {
          const name = event.content_block.name;
          if (name === "web_search") emit({ t: "status", text: "Searching the web…" });
          else if (name === "web_fetch") emit({ t: "status", text: "Opening the link…" });
          afterTool = true;
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          let chunk = event.delta.text;
          if (afterTool && reply && !/\s$/.test(reply)) chunk = "\n\n" + chunk.replace(/^\s+/, "");
          afterTool = false;
          reply += chunk;
          emit({ t: "delta", text: chunk });
        }
      }
      final = await stream.finalMessage();
      if (final.container?.id) container = final.container.id;
      if (final.stop_reason !== "pause_turn" || resumes >= 3) break;
      messages.push({ role: "assistant", content: final.content });
    }

    if (final.stop_reason === "refusal") {
      emit({ t: "refusal" });
      return res.end();
    }
    if (!reply.trim()) {
      emit({ t: "error", message: "Femi came back empty-handed on that one." });
      return res.end();
    }

    const botMsg = { id: crypto.randomUUID(), role: "assistant", content: reply.trim(), ts: Date.now() };
    // Re-read so a clear or fix made while this reply streamed isn't overwritten.
    saveHistory([...loadHistory(), userMsg, botMsg]);
    const u = final.usage;
    console.log(`[chat] in=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} out=${u.output_tokens} model=${final.model}`);
    emit({ t: "done", user: userMsg, bot: botMsg });
  } catch (err) {
    console.error(err);
    emit({ t: "error", message: errorMessage(err) });
  }
  res.end();
}

async function handleFix(req, res) {
  const { id, text } = await readJson(req);
  if (!text || !text.trim()) return sendJson(res, 400, { error: "empty correction" });
  const history = loadHistory();
  const i = history.findIndex((m) => m.id === id && m.role === "assistant");
  if (i === -1) return sendJson(res, 404, { error: "message not found" });

  const corrected = text.trim();
  history[i] = { ...history[i], content: corrected, fixed: true };
  saveHistory(history);

  const userTurn = history[i - 1]?.role === "user" ? history[i - 1].content : "";
  const pair = `User: ${userTurn}\nFemi: ${corrected}`;
  const existing = readText(files.examples);
  fs.writeFileSync(files.examples, (existing ? existing + "\n\n---\n\n" : "") + pair + "\n");
  sendJson(res, 200, { message: history[i] });
}

async function handleNote(req, res) {
  const { text } = await readJson(req);
  if (!text || !text.trim()) return sendJson(res, 400, { error: "empty note" });
  const existing = readText(files.notes);
  fs.writeFileSync(files.notes, (existing ? existing + "\n" : "") + `- ${text.trim().replace(/\s+/g, " ")}\n`);
  sendJson(res, 200, { ok: true });
}

function handleClear(_req, res) {
  saveHistory([]);
  sendJson(res, 200, { ok: true });
}

// ---------- plumbing ----------

function errorMessage(err) {
  if (err instanceof Anthropic.AuthenticationError || err?.name === "CredentialsError") return "Not signed in: set ANTHROPIC_API_KEY in .env or run `ant auth login`.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited. Give it a moment and try again.";
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ""}: ${err.message}`;
  return String(err?.message || err);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(here, "public", "index.html")));
    }
    if (req.method === "GET" && url.pathname === "/api/history") return sendJson(res, 200, loadHistory());
    if (req.method === "POST" && url.pathname === "/api/chat") return await handleChat(req, res);
    if (req.method === "POST" && url.pathname === "/api/fix") return await handleFix(req, res);
    if (req.method === "POST" && url.pathname === "/api/note") return await handleNote(req, res);
    if (req.method === "POST" && url.pathname === "/api/clear") return handleClear(req, res);
    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: String(err.message || err) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Femi is up on http://localhost:${PORT}  (model: ${MODEL})`);
});
