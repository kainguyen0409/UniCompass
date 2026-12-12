import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { z } from "zod";

const positiveInteger = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive());
const port = positiveInteger.pipe(z.int().max(65535));
const nonBlank = z.string().trim().min(1);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  PORT: port.default(3001),
  CLIENT_ORIGIN: z.url({ protocol: /^https?$/ })
    .transform(value => new URL(value))
    .refine(url => url.href === url.origin + "/")
    .transform(url => url.origin)
    .default("http://localhost:5173"),
  JWT_SECRET: z.string().optional(),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).pipe(z.string().regex(/^postgres(ql)?:\/\//)).optional(),
  PGHOST: nonBlank.default("localhost"),
  PGPORT: port.default(5432),
  PGDATABASE: nonBlank.default("lo_trinh"),
  PGUSER: nonBlank.optional(),
  PGPASSWORD: z.string().optional(),
  AI_ENABLED: z.enum(["true", "false"]).default("false").transform(value => value === "true"),
  GROQ_API_KEY: z.string().regex(/^\S+$/).optional(),
  AI_MODEL: nonBlank.default("openai/gpt-oss-120b"),
  AI_REQUEST_TIMEOUT_MS: positiveInteger.pipe(z.int().max(2_147_483_647)).default(45000),
  AI_MAX_OUTPUT_TOKENS: positiveInteger.default(4096),
  AI_MAX_INPUT_BYTES: positiveInteger.default(40000),
  AI_EVAL_REPORT: nonBlank.default("/tmp/unicompass-ai-evaluation.json")
}).refine(values => !values.AI_ENABLED || !!values.GROQ_API_KEY, { path: ["GROQ_API_KEY"] });

function localSettings(file: URL) {
  try {
    return parseEnv(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("Could not read server/.env");
  }
}

export function readEnvironment(shell: NodeJS.ProcessEnv, file = new URL("../.env", import.meta.url)) {
  // Only the launching process can select the mode. Never load local files in production or tests.
  const mode = shell.NODE_ENV ?? "development";
  const local = mode === "development" ? localSettings(file) : {};
  const result = schema.safeParse({ ...local, ...shell, NODE_ENV: mode });
  if (!result.success) {
    // Validation errors can include submitted values. Report only known field names.
    const names = new Set(result.error.issues.map(issue => issue.path[0]));
    throw new Error(`Invalid or missing server settings (${[...names].join(", ")})`);
  }
  return Object.freeze(result.data);
}

// Only HTTP authentication needs a signing key. Seed and verification jobs do not.
export function requireJwtSecret(value: string | undefined) {
  const secret = z.string().min(32).regex(/^\S+$/).refine(key => new Set(key).size > 1).safeParse(value);
  if (!secret.success) {
    throw new Error("Set JWT_SECRET to a private random value of at least 32 non-whitespace characters. For local development, run npm run env:init.");
  }
  return secret.data;
}

export const env = readEnvironment(process.env);
