// Runs the compiled test suite. `tsc -p tsconfig.test.json` emits CommonJS
// JavaScript into .test-build/; the package.json written here keeps Node from
// treating those files as ES modules, which the repository's "type": "module"
// would otherwise force.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";

mkdirSync(".test-build", { recursive: true });
writeFileSync(".test-build/package.json", `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`);

const files = readdirSync(".test-build/tests")
  .filter((name) => name.endsWith(".test.js"))
  .sort()
  .map((name) => `.test-build/tests/${name}`);
if (files.length === 0) {
  console.error("no compiled tests found in .test-build/tests");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
