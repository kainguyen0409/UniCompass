import { env } from '../env.js';

/** Only expose selected error fields, never SDK headers or request objects. */
export function verificationError(error: unknown, secret = env.GROQ_API_KEY) {
  const e = error as { status?: unknown; message?: unknown; error?: { message?: unknown; type?: unknown; code?: unknown; param?: unknown } } | null;
  const redact = (value: unknown) => {
    if (typeof value !== 'string') return undefined;
    let text = value;
    for (const credential of [secret, env.DATABASE_URL, env.PGPASSWORD, env.JWT_SECRET]) {
      if (credential) text = text.split(credential).join('[REDACTED]');
    }
    text = text.replace(/\bpostgres(?:ql)?:\/\/\S+/gi, '[REDACTED]');
    return text.replace(/\b(?:gsk_|sk-)[A-Za-z0-9_-]+/g, '[REDACTED]').replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').slice(0, 1600);
  };
  return {
    status: typeof e?.status === 'number' ? e.status : undefined,
    message: redact(e?.error?.message ?? e?.message) ?? 'Unknown verification failure',
    type: redact(e?.error?.type), code: redact(e?.error?.code), param: redact(e?.error?.param)
  };
}
