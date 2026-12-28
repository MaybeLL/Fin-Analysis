/** Untyped JSON from providers, the config file, or the database. */
export type Json = Record<string, any>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
