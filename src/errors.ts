/**
 * An anticipated failure whose message is safe to show to callers.
 *
 * `code` is stable and machine-readable: BAD_INPUT, NO_INPUT, NO_API_KEY, INVALID_API_KEY,
 * PLAN_REQUIRED, RATE_LIMITED, NETWORK_ERROR, PROVIDER_ERROR, NOT_COLLECTED, NO_DATA,
 * BAD_CONFIG, BAD_DATABASE, SKILL_MODIFIED, WRITE_FAILED.
 */
export class FinAnalysisError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "FinAnalysisError";
    this.code = code;
  }
}

/** Diagnostics go to stderr so that stdout stays JSON-only. */
export function warn(message: string): void {
  console.error(message);
}
