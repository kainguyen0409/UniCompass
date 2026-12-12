import { randomBytes } from "node:crypto";

// Keep the unit tests independent of a developer's database, provider, and limits.
for (const name of [
  "DATABASE_URL", "PGUSER", "PGPASSWORD", "PGHOST", "PGPORT", "PGDATABASE",
  "PORT", "CLIENT_ORIGIN", "GROQ_API_KEY", "AI_ENABLED", "AI_MODEL",
  "AI_REQUEST_TIMEOUT_MS", "AI_MAX_INPUT_BYTES", "AI_MAX_OUTPUT_TOKENS", "AI_EVAL_REPORT"
]) delete process.env[name];
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomBytes(32).toString("hex");
