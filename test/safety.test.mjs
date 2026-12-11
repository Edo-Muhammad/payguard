// Checks that keep holding after you make the template yours: no key in the files, keys out of git, the workflow
// read-only and pinned, dependencies pinned.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("no file holds a secret-shaped value", () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", ".git"].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name !== "package-lock.json") files.push(full);
    }
  };
  walk(root);
  assert.ok(files.length > 5);
  // A transaction hash in a link to a public explorer is public; any other 64-hex value could be a key.
  const explorerTx = /https:\/\/stellar\.expert\/explorer\/(?:public|testnet)\/tx\/[0-9a-f]{64}\b/g;
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8").replace(explorerTx, "");
    assert.doesNotMatch(text, /\bS[A-Z2-7]{55}\b/, `${path.relative(root, file)} has a Stellar secret key shape`);
    assert.doesNotMatch(text, /\b[0-9a-f]{64}\b/, `${path.relative(root, file)} has a 64-hex value`);
  }
});

test(".gitignore keeps .env out of git", () => {
  const ignore = read(".gitignore").split("\n");
  for (const entry of ["node_modules/", ".env", ".env.*"]) assert.ok(ignore.includes(entry), entry);
});

test("the workflow stays read-only, with no secret, and every action is pinned to a commit", () => {
  const workflow = read(".github/workflows/wasit.yml");
  assert.doesNotMatch(workflow, /mainnet:\s*true/);
  assert.doesNotMatch(workflow, /tier:/, "the default tier is read-only");
  assert.doesNotMatch(workflow, /secrets\./);
  assert.match(workflow, /npm ci --ignore-scripts/);
  assert.match(workflow, /timeout-minutes:/);
  for (const line of workflow.split("\n").filter((l) => /^\s*-?\s*uses:/.test(l))) {
    assert.match(line, /@[0-9a-f]{40}\b/, `pinned to a commit: ${line.trim()}`);
  }
});

test("dependencies are pinned to exact versions, install scripts off", () => {
  const pkg = JSON.parse(read("package.json"));
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} ${version}`);
  }
  assert.match(read(".npmrc"), /ignore-scripts=true/);
  assert.ok(fs.existsSync(path.join(root, "package-lock.json")), "package-lock.json is committed");
});

test("the mainnet environment keeps its caps", () => {
  const config = JSON.parse(read("wasit.config.json"));
  for (const [name, environment] of Object.entries(config.environments)) {
    if (environment.network !== "stellar:pubnet") continue;
    assert.ok(environment.maxRunUsd > 0 && environment.maxRunUsd <= 1, `${name}: maxRunUsd at most 1`);
    assert.equal(environment.pinned.asset, "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75", `${name}: Circle USDC`);
  }
});
