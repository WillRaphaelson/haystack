import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { createReport, railwayAdapter } from "./lib/sandboxes.mjs";
import { isSigned, postReportLink, usesReport } from "./lib/github.mjs";

const config = JSON.parse(await readFile(process.env.HAYSTACK_CASE_FILE ?? "case.local.json", "utf8"));
if (!/^[a-z0-9][a-z0-9-]+$/.test(config.id)) throw new Error("Invalid report ID");
const password = process.env.HAYSTACK_GATE_PASSWORD;
if (!password) throw new Error("Set HAYSTACK_GATE_PASSWORD before starting Haystack");
const auth = Buffer.from("Basic " + Buffer.from("repro:" + password).toString("base64"));
const report = createReport(config.variants, railwayAdapter(config, password));
const path = "/reports/" + config.id;
const inFlight = new Map();

function allowed(req) {
  const actual = Buffer.from(req.headers.authorization ?? "");
  return actual.length === auth.length && timingSafeEqual(actual, auth);
}

async function requestBody(req) {
  const buffers = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 256_000) throw new Error("Webhook exceeds the request size limit");
    buffers.push(part);
  }
  return Buffer.concat(buffers);
}

function output(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  return res.end(body);
}

const escape = (str) => String(str).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
function html(previews = []) {
  const cards = previews.map((preview) =>
    `<a class="card" href="${escape(preview.href)}"><h2>${escape(preview.label)}</h2><code>${escape(preview.revision.slice(0, 12))}</code><span>Open preview</span></a>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(config.title)} · Haystack</title><style>
  *{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;background:#f2f1eb;color:#202924;margin:0}main{max-width:920px;padding:64px 24px;margin:auto}header{font-size:16px;font-weight:700;border-bottom:1px solid #bbc6bc;padding-bottom:20px}h1{font:400 clamp(41px,7vw,72px)/1 Georgia,serif;letter-spacing:-.045em;margin:38px 0 20px}.body{max-width:640px;color:#415047}form{margin:24px 0}button{cursor:pointer;background:#253b28;color:white;border:0;padding:11px 16px;border-radius:6px;font:600 15px system-ui}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(218px,1fr));gap:14px}.card{color:inherit;background:#fffdf7;border:1px solid #c7d0c4;border-radius:9px;padding:19px;text-decoration:none}.card:hover{border-color:#253b28}h2{font-size:19px;margin:0 0 7px}.card code,.card span{display:block}.card span{margin-top:24px;text-decoration:underline}.card code{color:#485d50}
  </style></head><body><main><header>Haystack</header><h1>${escape(config.title)}</h1><p class="body">${escape(config.description)}</p><form method="post" action="${path}/open"><button>${previews.length ? "Reopen previews" : "Open both previews"}</button></form><section>${cards}</section></main></body></html>`;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return output(res, 200, "ok");
  if (req.method === "POST" && url.pathname === "/webhooks/github" && config.github) {
    try {
      const raw = await requestBody(req);
      if (!isSigned(raw, req.headers["x-hub-signature-256"], process.env.HAYSTACK_GITHUB_WEBHOOK_SECRET)) {
        return output(res, 401, "Invalid GitHub signature");
      }
      const event = JSON.parse(raw);
      if (!usesReport(event, req.headers["x-github-event"], config.github)) return output(res, 204, "");
      const issue = String(event.issue.number);
      if (!inFlight.has(issue)) {
        const post = postReportLink({ event, id: config.id, publicOrigin: config.github.origin,
          clientId: process.env.HAYSTACK_GITHUB_APP_CLIENT_ID, key: process.env.HAYSTACK_GITHUB_APP_PRIVATE_KEY })
          .finally(() => inFlight.delete(issue));
        inFlight.set(issue, post);
      }
      await inFlight.get(issue);
      return output(res, 200, "Report linked");
    } catch {
      return output(res, 502, "Could not process the GitHub event");
    }
  }
  if (!allowed(req)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="Haystack report"');
    return output(res, 401, "Reproduction access required");
  }
  if (req.method === "GET" && url.pathname === path) return output(res, 200, html(), "text/html; charset=utf-8");
  if (req.method === "POST" && url.pathname === path + "/open") {
    try {
      const previews = await report.open();
      if (req.headers.accept === "application/json") return output(res, 200, JSON.stringify(previews), "application/json");
      return output(res, 200, html(previews), "text/html; charset=utf-8");
    } catch (error) {
      console.error(error.message);
      return output(res, 503, "The previews could not start. Open the report and try again.");
    }
  }
  return output(res, 404, "Report not found");
});

server.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? "127.0.0.1");
