import { createHmac, createSign, timingSafeEqual } from "node:crypto";

export function isSigned(body, signature, secret) {
  if (!secret || typeof signature !== "string") return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function usesReport(event, type, config) {
  return type === "issues" && event.action === "labeled" && event.label?.name === config.label
    && event.repository?.full_name?.toLowerCase() === config.repository.toLowerCase()
    && Number.isSafeInteger(event.repository?.id)
    && Number.isSafeInteger(event.issue?.number) && Number.isSafeInteger(event.installation?.id);
}

function privateJwt(clientId, key) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({ iss: clientId, iat: now - 60, exp: now + 8 * 60 });
  return content + "." + createSign("RSA-SHA256").update(content).sign(key).toString("base64url");
}

export async function postReportLink({ event, publicOrigin, id, clientId, key }, fetcher = fetch) {
  const endpoint = "https://api.github.com";
  async function github(path, bearer, options = {}) {
    const response = await fetcher(endpoint + path, {
      ...options,
      signal: AbortSignal.timeout(7500),
      headers: { Authorization: "Bearer " + bearer, Accept: "application/vnd.github+json",
        "Content-Type": "application/json", "X-GitHub-Api-Version": "2026-03-10" },
    });
    if (!response.ok) throw new Error("GitHub returned " + response.status);
    return response.json();
  }

  const connection = await github("/app/installations/" + event.installation.id + "/access_tokens", privateJwt(clientId, key), {
    method: "POST", body: JSON.stringify({ repository_ids: [event.repository.id], permissions: { issues: "write" } }),
  });
  const repo = event.repository.full_name.split("/").map(encodeURIComponent).join("/");
  const path = "/repos/" + repo + "/issues/" + event.issue.number + "/comments";
  const marker = `<!-- haystack:${id} -->`;
  const body = `${marker}\n[Open the runnable reproduction](${new URL("/reports/" + id, publicOrigin)})`;
  const existing = await github(path + "?per_page=100", connection.token);
  if (existing.some((comment) => comment.performed_via_github_app?.client_id === clientId && comment.body?.startsWith(marker))) return;
  await github(path, connection.token, { method: "POST", body: JSON.stringify({ body }) });
}
