import { FinAnalysisError } from "../errors.js";

const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,11}$/;

/** Return the canonical (upper-case) ticker, rejecting anything malformed. */
export function normalizeSymbol(symbol: string): string {
  const normalized = symbol.trim().toUpperCase();
  if (!SYMBOL.test(normalized)) {
    throw new FinAnalysisError(`Invalid ticker symbol: ${JSON.stringify(symbol)}`, "BAD_INPUT");
  }
  return normalized;
}

export function checkRange(name: string, value: number, low: number, high: number): void {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw new FinAnalysisError(`${name} must be a whole number between ${low} and ${high}, got ${value}.`, "BAD_INPUT");
  }
}

export function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}
