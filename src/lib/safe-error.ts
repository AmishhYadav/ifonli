/**
 * "PostgresError 57014"-style summary of an error for logs: the error name plus its SQLSTATE / system code when
 * it has one, and never the message or the object itself. Drizzle and postgres.js messages echo the failed
 * query WITH its bound parameters (customer e-mail, phone, address), so a raw `console.error(e)` or
 * `e.message` in a log line is a privacy leak. Sentry capture is separate and already scrubbed.
 */
export function safeErrorSummary(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  const code = (e as { code?: unknown }).code ?? (e.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? `${e.name} ${code}` : e.name;
}
