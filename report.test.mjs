import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createReport } from "./lib/sandboxes.mjs";
import { isSigned, usesReport } from "./lib/github.mjs";

test("one report starts one pair, reuses it and replaces it after expiry", async () => {
  const live = new Set();
  let sequence = 0;
  const report = createReport([{ key:"before" }, { key:"fixed" }], {
    start(variant) {
      const id = ++sequence;
      live.add(id);
      return Promise.resolve({ ...variant, id });
    },
    healthy({ id }) { return live.has(id); },
    destroy(id) { live.delete(id); },
  });
  const [first, simultaneous] = await Promise.all([report.open(), report.open()]);
  assert.deepEqual(first, simultaneous);
  assert.deepEqual(await report.open(), first);
  live.clear();
  assert.deepEqual((await report.open()).map(({ id }) => id), [3, 4]);
});

test("a failed preview cleans up its successful sibling", async () => {
  const removed = [];
  const report = createReport([{ key:"before" }, { key:"fixed" }], {
    async start({ key }) {
      if (key === "fixed") throw new Error("build failed");
      return { id: "before" };
    },
    async healthy() { return false; },
    async destroy(id) { removed.push(id); },
  });
  await assert.rejects(report.open(), /Both previews/);
  assert.deepEqual(removed, ["before"]);
});

test("the GitHub entry point requires a valid signature and scoped issue label", () => {
  const event = { action:"labeled", label:{name:"haystack"}, repository:{id:9,full_name:"example/app"},
    issue:{number:12,author_association:"MEMBER"}, installation:{id:42} };
  const body = Buffer.from(JSON.stringify(event));
  const signature = "sha256=" + createHmac("sha256","fixture").update(body).digest("hex");
  assert.equal(isSigned(body, signature, "fixture"), true);
  assert.equal(isSigned(body, signature, "other"), false);
  assert.equal(usesReport(event, "issues", {label:"haystack", repository:"example/app"}), true);
  assert.equal(usesReport(event, "issues", {label:"haystack", repository:"example/other"}), false);
});

test("archive lookup pins the revision and checks the repository's redirect", async () => {
  const { pinnedArchive } = await import("./archive.mjs");
  const sha = "fedcba0987654321fedcba0987654321fedcba09";
  const redirectTo = "https://codeload.github.com/example/app/legacy.tar.gz/" + sha;
  const response = await pinnedArchive("example/app", sha, "token", async (url, init) => {
    assert.ok(url.endsWith("/tarball/" + sha));
    assert.equal(init.redirect, "manual");
    return Response.redirect(redirectTo);
  });
  assert.equal(response.href, redirectTo);
  await assert.rejects(pinnedArchive("example/app", sha, "token", async () =>
    Response.redirect("https://codeload.github.com/other/app/tar.gz/" + sha)), /Unexpected/);
});
