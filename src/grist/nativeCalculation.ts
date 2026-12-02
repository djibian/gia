import { isDeepStrictEqual } from "node:util";
import { GristApiError } from "./client.js";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** Reject unexpected and duplicate native rows before projecting any cell. */
export function selectNativeRows(response:unknown,ids:readonly number[]) {
  const rows=object(response)?.records;
  if (!Array.isArray(rows) || rows.some(row=>!ids.includes(object(row)?.id as number)) ||
      new Set(rows.map(row=>object(row)?.id)).size!==rows.length) return undefined;
  return new Map<number,Record<string,unknown>|undefined>(
    rows.map(row=>[object(row)!.id as number,object(object(row)?.fields)]));
}

export function classifyNativeCalculation(response:unknown,ids:readonly number[],helperIds:readonly (string|undefined)[]) {
  const rows=selectNativeRows(response,ids);
  if (!rows) return undefined;
  return ids.map(recordId=>{
    if (!rows.has(recordId)) return {recordId,observation:"not_returned" as const};
    const fields=rows.get(recordId);
    return {recordId,observation:"returned" as const,results:helperIds.map(id=>{
      if (!id || !fields || !Object.hasOwn(fields,id)) return "unknown";
      const value=fields[id];
      if (value===true) return "true";
      if (value===false) return "false";
      if (value===null) return "null";
      if (Array.isArray(value) && value[0]==="C") return value.length===1?"censored":"unknown";
      if (Array.isArray(value) && value[0]==="E") return "error";
      return value===undefined?"unknown":"non_boolean";
    })};
  });
}

/** Bind a bounded native projection to unchanged metadata, never evaluate it. */
export async function observeNativeResult<T extends object>(
  project: () => Promise<T|undefined>, readMetadata: () => Promise<unknown>, before: unknown
) {
  try {
    const result = await project();
    if (!result || !isDeepStrictEqual(await readMetadata(), before)) {
      return { status: "unknown" as const };
    }
    return { status: "observed" as const, ...result };
  } catch (error) {
    return { status: error instanceof GristApiError && error.status === 403
      ? "http_403" as const : "unknown" as const };
  }
}

export async function observeNativeCalculation(
  readRows: () => Promise<unknown>, readMetadata: () => Promise<unknown>,
  before: unknown, ids: readonly number[], columnIds: readonly (string | undefined)[]
) {
  return observeNativeResult(async()=>{
    const rows=classifyNativeCalculation(await readRows(),ids,columnIds);
    return rows ? {rows} : undefined;
  },readMetadata,before);
}

export function assertCalculationRecordIds(ids: readonly number[], limit: number): void {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > Math.min(8, limit) ||
      new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error("Provide one to eight distinct positive record IDs within the configured read limit.");
  }
}
