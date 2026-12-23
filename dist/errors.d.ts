export type EbirdErrorCode = "CONFIG" | "INVALID_INPUT" | "QUEUE_FULL" | "ABORTED" | "TIMEOUT" | "NETWORK" | "UPSTREAM" | "INVALID_RESPONSE";
export interface EbirdErrorOptions {
    code?: EbirdErrorCode;
    status?: number;
    retryAfterMs?: number;
    cause?: unknown;
}
/** An expected, user-presentable failure. Messages must never contain credentials or PII. */
export declare class EbirdError extends Error {
    readonly code: EbirdErrorCode;
    readonly status?: number;
    readonly retryAfterMs?: number;
    constructor(message: string, options?: EbirdErrorOptions);
}
export declare function isAbortError(error: unknown): boolean;
export declare function abortError(): Error;
/** Produce the only error detail that may be sent back to an MCP client. */
export declare function formatToolError(error: unknown): string;
