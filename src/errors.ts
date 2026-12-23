export type EbirdErrorCode =
  | "CONFIG"
  | "INVALID_INPUT"
  | "QUEUE_FULL"
  | "ABORTED"
  | "TIMEOUT"
  | "NETWORK"
  | "UPSTREAM"
  | "INVALID_RESPONSE";

export interface EbirdErrorOptions {
  code?: EbirdErrorCode;
  status?: number;
  retryAfterMs?: number;
  cause?: unknown;
}

/** An expected, user-presentable failure. Messages must never contain credentials or PII. */
export class EbirdError extends Error {
  readonly code: EbirdErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(message: string, options: EbirdErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "EbirdError";
    this.code = options.code ?? "UPSTREAM";
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function abortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

/** Produce the only error detail that may be sent back to an MCP client. */
export function formatToolError(error: unknown): string {
  if (error instanceof EbirdError) return error.message;
  if (isAbortError(error)) return "Request cancelled.";
  return "Unexpected eBird MCP server error. Check the server logs for a diagnostic code.";
}
