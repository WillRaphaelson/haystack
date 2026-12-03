import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const healthHeaders = (password) => ({
  Authorization: "Basic " + Buffer.from("repro:" + password).toString("base64"),
});

export function railwayAdapter(config, password) {
  async function cli(args, command) {
    const options = ["--project", config.project, "--environment", config.environment];
    if (command) options.push("--", command);
    try {
      const { stdout } = await execute("railway", ["sandbox", ...args, ...options], { timeout: 85_000 });
      return stdout;
    } catch {
      throw new Error("Railway sandbox " + args[0] + " failed");
    }
  }

  async function healthy(preview, expected) {
    try {
      const response = await fetch(new URL(config.healthPath, preview.origin), {
        headers: healthHeaders(password), signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) return false;
      const health = await response.json();
      return health.ready === true && health.variant === expected;
    } catch {
      return false;
    }
  }

  async function destroy(id) {
    await cli(["destroy", id]);
  }

  async function start(variant) {
    const directory = await mkdtemp(join(tmpdir(), "haystack-"));
    const envFile = join(directory, "sandbox.env");
    let id;
    try {
      const entries = Object.entries({ ...Object.fromEntries(config.forwardEnv.map((name) => [name, process.env[name]])),
        HAYSTACK_GATE_PASSWORD: password });
      if (entries.some(([, value]) => !value || /[\r\n]/.test(value))) throw new Error("Missing or invalid sandbox environment value");
      await writeFile(envFile, entries.map(([key, value]) => key + "=" + value).join("\n"), { mode: 0o600 });
      const sandbox = JSON.parse(await cli(["create", "--checkpoint", config.checkpoint, "--private-network",
        "--domain", String(config.port), "--idle-timeout-minutes", String(config.idleMinutes), "--env-file", envFile, "--json"]));
      id = sandbox.id;
      let started = false;
      const deadline = Date.now() + 75_000;
      while (Date.now() < deadline) {
        const listing = JSON.parse(await cli(["list", "--json"]));
        const instance = listing.find((entry) => entry.id === id);
        if (instance?.status === "FAILED") break;
        if (instance?.status === "RUNNING" && !started) {
          await cli(["exec", "--id", id, "--timeout", "15"], variant.start);
          started = true;
        }
        const domain = instance?.domains?.find(({ port }) => port === config.port)?.domain;
        if (domain && started) {
          const preview = { id, origin: "https://" + domain };
          if (await healthy(preview, variant.key)) {
            return { ...preview, key: variant.key, label: variant.label, revision: variant.revision,
              href: new URL(config.entryPath, preview.origin).href };
          }
        }
        await pause(650);
      }
      throw new Error("Repro did not become ready");
    } catch (error) {
      if (id) await destroy(id).catch(() => {});
      throw error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  return { start, healthy, destroy };
}

export function createReport(variants, { start, healthy, destroy }) {
  let pair = [];
  let opening;

  async function reopen() {
    const checks = await Promise.all(pair.map((preview) => healthy(preview, preview.key)));
    if (pair.length === variants.length && checks.every(Boolean)) return pair;

    await Promise.allSettled(pair.map(({ id }) => destroy(id)));
    pair = [];
    const started = await Promise.allSettled(variants.map(start));
    const ready = started.filter((result) => result.status === "fulfilled").map((result) => result.value);
    if (ready.length !== variants.length) {
      await Promise.allSettled(ready.map(({ id }) => destroy(id)));
      throw new Error("Both previews must be ready before the report can open");
    }
    pair = ready;
    return pair;
  }

  return {
    open() {
      if (!opening) opening = reopen().finally(() => { opening = undefined; });
      return opening;
    },
  };
}
