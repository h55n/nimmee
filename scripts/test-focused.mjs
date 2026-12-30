import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const roots = [
  "packages/contracts",
  "packages/connectors",
  "packages/ui",
  "apps/api",
  "apps/local",
  "native/context",
];
const ignoredDirectories = new Set(["node_modules", "assets", "dist", "build", "coverage"]);
const testFile = /\.test\.(?:ts|mts|cts|js|mjs|cjs)$/u;
const wireProbe = "apps/local/test/check-wire.mjs";
const wireContract = "packages/contracts/v1/wire.ts";
const nativeConfig = "native/context/tsconfig.json";

function relevant(file) {
  return !file.split("/").slice(0, -1).some(part =>
    ignoredDirectories.has(part) || part.startsWith("."),
  );
}

function trackedFiles() {
  const result = spawnSync("git", ["ls-files", "-z", "--", ...roots], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    shell: false,
  });
  if (result.error || result.status !== 0) throw Error("Could not enumerate tracked test files", { cause: result.error });
  return result.stdout.split("\0").filter(Boolean).filter(relevant).sort();
}

function plan() {
  const files = trackedFiles();
  const tracked = new Set(files);
  const suites = roots.map(path => {
    const members = files.filter(file => file.startsWith(path + "/"));
    const tests = members.filter(file => testFile.test(file));
    if (members.length && !tests.length) throw Error("Landed suite has no tracked tests: " + path);
    for (const test of tests) {
      if (!existsSync(resolve(root, test))) throw Error("Tracked test is missing: " + test);
    }
    if (path === "packages/contracts" && members.length) {
      for (const required of [
        "packages/contracts/test/v1.test.ts",
        "packages/contracts/test/receipt-restart.test.ts",
        "packages/contracts/test/projection-restart.test.ts",
        "packages/contracts/test/review-regression.test.ts",
        wireContract,
      ]) {
        if (!tracked.has(required)) throw Error("Landed contract suite is incomplete: " + required);
      }
    }
    if (path === "native/context" && members.length) {
      for (const required of [nativeConfig, "native/context/test/selector.test.ts"]) {
        if (!tracked.has(required)) throw Error("Landed native fixture suite is incomplete: " + required);
      }
    }
    return { path, status: members.length ? "present" : "not-landed", tests };
  });
  const requiredBySource = [
    ["apps/api/routine-ingress-service-fixture/server.ts", "apps/api/routine-ingress-service-fixture/integration.test.ts"],
    ["apps/local/memory-file.ts", "apps/local/test/memory-file.test.ts"],
    ["apps/local/src/journal.ts", "apps/local/test/journal.test.ts", "apps/local/test/race.test.ts", wireProbe],
    ["packages/connectors/src/mcp-install.ts", "packages/connectors/test/mcp-install.test.ts"],
    ["packages/connectors/src/note-selection.ts", "packages/connectors/test/note-selection.test.ts"],
    ["packages/ui/table/presentation.ts", "packages/ui/table/presentation.test.ts"],
    ["packages/ui/revisions/presentation.ts", "packages/ui/revisions/presentation.test.ts"],
    ["apps/local/routines-ingress/ingress.ts", "apps/local/routines-ingress/test/ingress.test.ts", "apps/local/routines-ingress/test/ownership.test.ts"],
    ["apps/local/routines-ingress/ownership.ts", "apps/local/routines-ingress/test/ownership.test.ts"],
    ["apps/local/computer-control/control.ts", "apps/local/computer-control/control.test.ts"],
    ["apps/local/artifact-intake/service.ts", "apps/local/artifact-intake/test/service.test.ts"],
    ["apps/local/executor-leases/authority.ts", "apps/local/executor-leases/authority.test.ts"],
    ["apps/local/stream-tickets/service.ts", "apps/local/stream-tickets/test/service.test.ts"],
    ["packages/connectors/catalog/index.ts", "packages/connectors/catalog/test/catalog.test.ts"],
    ["packages/connectors/catalog/cli.ts", "packages/connectors/catalog/test/catalog.test.ts"],
    ["packages/connectors/src/authority.ts", "packages/connectors/test/conformance.test.ts"],
    ["packages/connectors/src/catalog.ts", "packages/connectors/test/conformance.test.ts"],
    ["packages/connectors/src/harness.ts", "packages/connectors/test/conformance.test.ts"],
    ["packages/connectors/src/telegram.ts", "packages/connectors/test/telegram.test.ts", "packages/connectors/test/telegram-review.test.ts"],
    ["packages/ui/shell-state.mjs", "packages/ui/test/shell-state.test.mjs", "packages/ui/test/workspace-scope-regression.test.mjs"],
    ["packages/ui/transcript-search/model.ts", "packages/ui/transcript-search/model.test.ts"],
    ["packages/ui/transcript-search/view.ts", "packages/ui/transcript-search/model.test.ts"],
  ];
  for (const [source, ...required] of requiredBySource) {
    if (!tracked.has(source)) continue;
    for (const file of required) {
      if (!tracked.has(file)) throw Error("Landed source is missing its known test: " + file);
    }
  }
  if (tracked.has(wireProbe) && !tracked.has(wireContract)) {
    throw Error("Landed local wire probe requires the reviewed contract before integration");
  }
  return {
    suites,
    localWireProbe: tracked.has(wireProbe) ? "present" : "not-landed",
    nativeTypecheck: tracked.has(nativeConfig) ? "present" : "not-landed",
  };
}

function runNode(args) {
  console.log("Run:", JSON.stringify(["node", ...args]));
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", shell: false });
  if (result.error || result.status !== 0) {
    throw Error("Focused command failed: " + (result.signal ?? result.status ?? "spawn error"), { cause: result.error });
  }
}

function batches(files) {
  const result = [];
  let batch = [], length = 0;
  for (const file of files) {
    const cost = file.length * 2 + 4;
    if (cost > 12000) throw Error("Test filename exceeds the focused command limit");
    if (length + cost > 12000 && batch.length) {
      result.push(batch);
      batch = [];
      length = 0;
    }
    batch.push("./" + file);
    length += cost;
  }
  if (batch.length) result.push(batch);
  return result;
}

try {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === "--list")) throw Error("Usage: node scripts/test-focused.mjs [--list]");
  const work = plan();
  if (args.length) {
    console.log(JSON.stringify(work, null, 2));
  } else {
    if (work.nativeTypecheck === "present") {
      runNode(["node_modules/typescript/bin/tsc", "--noEmit", "--project", nativeConfig]);
    } else console.log("Native context typecheck: not landed on this checkout.");
    for (const suite of work.suites) {
      if (suite.status === "not-landed") {
        console.log(suite.path + ": not landed on this checkout.");
        continue;
      }
      console.log(suite.path + ": " + suite.tests.length + " tracked test file(s).");
      for (const files of batches(suite.tests)) runNode(["--test", "--test-concurrency=1", ...files]);
    }
    if (work.localWireProbe === "present") runNode([wireProbe, "packages/contracts"]);
    else console.log("Local wire compatibility probe: not landed on this checkout.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Focused test gate failed");
  process.exitCode = 1;
}
