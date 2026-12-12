import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { readEnvironment, requireJwtSecret } from "../src/env.js";

test("local setup creates a private, persistent key and never prints it", t => {
  const folder = mkdtempSync(join(tmpdir(), "unicompass-init-"));
  t.after(() => rmSync(folder, { recursive: true }));
  mkdirSync(join(folder, "scripts"));
  for (const path of ["scripts/init-env.mjs", ".env.example"]) {
    copyFileSync(new URL("../" + path, import.meta.url), join(folder, path));
  }
  const file = pathToFileURL(join(folder, ".env"));
  const setup = () => {
    const result = spawnSync(process.execPath, [join(folder, "scripts/init-env.mjs")], { encoding: "utf8" });
    assert.equal(result.status, 0);
    const key = requireJwtSecret(readEnvironment({}, file).JWT_SECRET);
    assert.ok(!result.stdout.includes(key) && !result.stderr.includes(key));
    return key;
  };
  const key = setup();
  assert.ok(/^[a-f0-9]{64}$/.test(key));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(setup() === key);
});

test("local settings are read only in development and shell values win", t => {
  const folder = mkdtempSync(join(tmpdir(), "unicompass-env-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = pathToFileURL(join(folder, ".env"));
  assert.equal(readEnvironment({}, file).PORT, 3001);
  writeFileSync(file, "NODE_ENV=production\nPORT=4000\nPGPORT=5433\nPGPASSWORD='local #1'\nAI_ENABLED=true\nGROQ_API_KEY=local\n");
  const local = readEnvironment({ PORT: "4001", GROQ_API_KEY: "override" }, file);
  assert.equal(local.NODE_ENV, "development");
  assert.equal(local.PORT, 4001);
  assert.equal(local.PGPORT, 5433);
  assert.equal(local.PGPASSWORD, "local #1");
  assert.equal(local.AI_ENABLED, true);
  assert.equal(local.GROQ_API_KEY, "override");
  for (const NODE_ENV of ["production", "test"]) {
    const isolated = readEnvironment({ NODE_ENV }, file);
    assert.equal(isolated.PORT, 3001);
    assert.equal(isolated.PGPASSWORD, undefined);
    assert.equal(isolated.GROQ_API_KEY, undefined);
    assert.equal(isolated.AI_ENABLED, false);
  }
});

test("configuration failures identify invalid fields without exposing values", () => {
  for (const [field, value] of Object.entries({
    NODE_ENV: "prod", PORT: "0", PGPORT: "65536", CLIENT_ORIGIN: "https://private-value:99999",
    DATABASE_URL: "https://private-value@example.org/db", GROQ_API_KEY: "private-value ",
    AI_ENABLED: "yes", AI_REQUEST_TIMEOUT_MS: "2147483648", AI_MAX_OUTPUT_TOKENS: "2.5",
    AI_MAX_INPUT_BYTES: "-1"
  })) {
    assert.throws(() => readEnvironment({ NODE_ENV: "test", [field]: value }), error => {
      assert.ok(error instanceof Error && error.message.includes(field));
      assert.doesNotMatch(inspect(error), /private-value/);
      return true;
    });
  }
  assert.throws(() => readEnvironment({ NODE_ENV: "test", AI_ENABLED: "true" }), /GROQ_API_KEY/);
  assert.throws(() => readEnvironment({ NODE_ENV: "test", CLIENT_ORIGIN: "https://example.org/path" }), /CLIENT_ORIGIN/);
  const settings = readEnvironment({
    NODE_ENV: "test", CLIENT_ORIGIN: "https://example.org/", DATABASE_URL: "postgresql://localhost/db"
  });
  assert.equal(settings.CLIENT_ORIGIN, "https://example.org");
  assert.equal(settings.DATABASE_URL, "postgresql://localhost/db");
});

test("signing requires an explicit secret without whitespace or padding", () => {
  for (const value of [undefined, "", "private-value", " ".repeat(40), "private-value".padEnd(40), "0".repeat(64)]) {
    assert.throws(() => requireJwtSecret(value), error => {
      assert.ok(error instanceof Error && error.message.includes("JWT_SECRET"));
      assert.doesNotMatch(inspect(error), /private-value/);
      return true;
    });
  }
  const key = randomBytes(32).toString("hex");
  assert.equal(requireJwtSecret(key), key);
});

test("production authentication fails before serving requests when no key is supplied", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--eval", "import('./src/middleware/auth.ts')"], {
    cwd: new URL("../", import.meta.url), env: { NODE_ENV: "production" }, encoding: "utf8"
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /JWT_SECRET/);
});
