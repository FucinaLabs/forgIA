import type { LocationQuery, LocationQueryRaw } from "vue-router";
import { pageSizes } from "../../shared/schemas/pagination";

function firstQueryValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

export function readEnumParam<T extends string>(
  query: LocationQuery,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = firstQueryValue(query[key]);
  return raw && allowed.includes(raw as T) ? (raw as T) : fallback;
}

export function readStringParam(
  query: LocationQuery,
  key: string,
  maxLength = 160,
): string {
  const raw = firstQueryValue(query[key]);
  return raw ? raw.trim().slice(0, maxLength) : "";
}

export function readIntParam(
  query: LocationQuery,
  key: string,
  fallback = 1,
  min = 1,
  max = 100000,
): number {
  const raw = firstQueryValue(query[key]);
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= min && num <= max ? num : fallback;
}

export function readPageSizeParam(
  query: LocationQuery,
  key: string,
  fallback: (typeof pageSizes)[number] = 20,
): (typeof pageSizes)[number] {
  const raw = firstQueryValue(query[key]);
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  const num = Number(raw) as (typeof pageSizes)[number];
  return (pageSizes as readonly number[]).includes(num) ? num : fallback;
}

export function mergeUrlQuery(
  current: LocationQuery,
  updates: Record<string, string | number | undefined | null>,
): { next: LocationQueryRaw; changed: boolean } {
  const next: LocationQueryRaw = { ...current };
  let changed = false;
  for (const [key, value] of Object.entries(updates)) {
    const serialized =
      value === undefined || value === null || value === ""
        ? undefined
        : String(value);
    const prev = firstQueryValue(current[key]);
    if (serialized === undefined) {
      if (key in next) {
        delete next[key];
        changed = true;
      }
    } else if (prev !== serialized) {
      next[key] = serialized;
      changed = true;
    }
  }
  return { next, changed };
}
