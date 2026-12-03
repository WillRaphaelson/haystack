import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

export async function pinnedArchive(repository, revision, token, fetcher = fetch) {
  if (!/^[a-z\d_.-]+\/[a-z\d_.-]+$/i.test(repository) || !/^[a-f\d]{40}$/i.test(revision)) {
    throw new Error("Use an owner/repository and a complete 40-character commit SHA");
  }
  const response = await fetcher("https://api.github.com/repos/" + repository + "/tarball/" + revision, {
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
    redirect: "manual", signal: AbortSignal.timeout(20_000),
  });
  if (response.status !== 302 || !response.headers.has("Location")) throw new Error("GitHub did not issue the archive redirect");
  const archive = new URL(response.headers.get("Location"));
  if (archive.origin !== "https://codeload.github.com"
      || !archive.pathname.toLowerCase().startsWith("/" + repository.toLowerCase() + "/")) {
    throw new Error("Unexpected GitHub archive destination");
  }
  return archive;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repository, revision, destination] = process.argv.slice(2);
  if (!destination) throw new Error("Usage: node archive.mjs owner/repo commit-sha output.tar.gz");
  const token = process.env.HAYSTACK_GITHUB_CONTENTS_TOKEN || execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const url = await pinnedArchive(repository, revision, token);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(90_000) });
  if (!response.ok || !response.body) throw new Error("Could not download the pinned archive");
  const stream = createWriteStream(destination, { flags: "wx", mode: 0o600 });
  let created = false;
  stream.on("open", () => { created = true; });
  try {
    await pipeline(Readable.fromWeb(response.body), stream);
  } catch (error) {
    if (created) await rm(destination, { force: true });
    throw error;
  }
  console.log("Downloaded the pinned archive");
}
