// Database errors can include connection strings, SQL, and submitted account data.
const safeCodes = new Set([
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT",
  "23503", "23505", "28P01", "3D000", "42P01", "53300", "57P01"
]);

export function logError(operation: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(JSON.stringify({
    event: "server_error", operation,
    code: typeof code === "string" && safeCodes.has(code) ? code : undefined
  }));
}
