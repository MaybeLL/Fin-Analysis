import { FinAnalysisError } from "../errors.js";

const TIMEOUT_MS = 30_000;

export class HttpError extends FinAnalysisError {
  constructor(provider: string, readonly status: number) {
    super(`${provider} returned HTTP ${status}.`, "PROVIDER_ERROR");
  }
}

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

  return parseJson(provider, await requestText(provider, target, { headers }, true));
}

/** Public data endpoints do not use keys or subscription plans. */
export async function postPublicJson(provider: string, url: string, data: object): Promise<unknown> {
  const text = await requestText(provider, new URL(url), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(data),
  });
  return parseJson(provider, text);
}

export async function requestText(
  provider: string, target: URL, options: RequestInit = {}, keyed = false,
): Promise<string> {
  let status: number;
  let body: string;
  try {
    const response = await fetch(target, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = response.status;
    body = await response.text();
  } catch (error) {
    throw new FinAnalysisError(`${provider} request failed (${describe(error)}).`, "NETWORK_ERROR");
  }
  if (keyed && status === 401) throw new FinAnalysisError(`${provider} rejected the API key.`, "INVALID_API_KEY");
  if (keyed && status === 403) {
    throw new FinAnalysisError(
      `${provider}: this data is not included in the current plan (non-US listings are not).`,
      "PLAN_REQUIRED",
    );
  }
  if (status === 429) throw new FinAnalysisError(`${provider} rate limit reached.`, "RATE_LIMITED");
  if (status !== 200) throw new HttpError(provider, status);
  return body;
}

function parseJson(provider: string, body: string): unknown {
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
