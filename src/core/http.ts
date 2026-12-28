import { FinAnalysisError } from "../errors.js";

const TIMEOUT_MS = 30_000;

export type Params = Record<string, string | number>;

/**
 * Fetch JSON, turning every failure into a FinAnalysisError.
 *
 * Messages never contain the API key, so neither the URL nor the original error is included.
 */
export async function getJson(
  provider: string,
  url: string,
  params: Params,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const target = new URL(url);
  for (const [name, value] of Object.entries(params)) target.searchParams.set(name, String(value));

  let status: number;
  let body: string;
  try {
    const response = await fetch(target, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = response.status;
    body = await response.text();
  } catch (error) {
    throw new FinAnalysisError(`${provider} request failed (${describe(error)}).`, "NETWORK_ERROR");
  }
  if (status === 401) throw new FinAnalysisError(`${provider} rejected the API key.`, "INVALID_API_KEY");
  if (status === 403) {
    throw new FinAnalysisError(
      `${provider}: this data is not included in the current plan (non-US listings are not).`,
      "PLAN_REQUIRED",
    );
  }
  if (status === 429) throw new FinAnalysisError(`${provider} rate limit reached.`, "RATE_LIMITED");
  if (status !== 200) throw new FinAnalysisError(`${provider} returned HTTP ${status}.`, "PROVIDER_ERROR");
  try {
    return JSON.parse(body);
  } catch {
    throw new FinAnalysisError(`${provider} returned invalid JSON.`, "PROVIDER_ERROR");
  }
}

/** Name the failure by its code only, e.g. ENOTFOUND or TimeoutError. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const cause = error.cause as { code?: unknown } | undefined;
  return typeof cause?.code === "string" ? cause.code : error.name;
}
