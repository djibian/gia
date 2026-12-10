import { isDeepStrictEqual } from "node:util";
import { GristApiError } from "./client.js";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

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

export type TemporalValue=["d",number]|["D",number,string];
// Bounded UTC epoch-second storage domain, not a calendar conversion.
export const MIN_RECONCILIATION_SECONDS=-62135596800;
export const MAX_RECONCILIATION_SECONDS=253402300800;
export const RECONCILIATION_TIMEZONE=/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/;
export const MAX_RECONCILIATION_TIMEZONE_LENGTH=128;
function temporalSeconds(value:unknown):value is number {
  return typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0)&&
    value>=MIN_RECONCILIATION_SECONDS&&value<MAX_RECONCILIATION_SECONDS;
}
export function timezone(value:unknown):value is string {
  return typeof value==="string"&&value.length<=MAX_RECONCILIATION_TIMEZONE_LENGTH&&
    RECONCILIATION_TIMEZONE.test(value);
}
export function temporalValue(value:unknown):value is TemporalValue {
  return Array.isArray(value)&&temporalSeconds(value[1])&&
    (value[0]==="d"&&value.length===2||value[0]==="D"&&value.length===3&&timezone(value[2]));
}
export const MAX_RECONCILIATION_LIST_LABELS=64;
export const MAX_RECONCILIATION_LIST_LABEL_LENGTH=120;

export function choiceList(value:unknown):value is string[] {
  // DocApiUtils.applyQueryParameters -> reencodeAsTypedCellValue maps
  // a stored null ChoiceList to ["L"]. Use that exact typed REST encoding
  // for both input and comparison, including the empty list.
  // Never interpret censored/error/reference objects as writable lists.
  return Array.isArray(value)&&value[0]==="L"&&value.length>=1&&
    value.length<=MAX_RECONCILIATION_LIST_LABELS+1&&
    Array.from(value.slice(1)).every(label=>typeof label==="string"&&label.length>0&&
      label.length<=MAX_RECONCILIATION_LIST_LABEL_LENGTH)&&
    new Set(value.slice(1)).size===value.length-1;
}

type ReferenceValue=["R",string,number]|["r",string,number[]];
export const MAX_RECONCILIATION_REFERENCE_IDS=64;
export function referenceValue(value:unknown):value is ReferenceValue {
  if(!Array.isArray(value)||value.length!==3||typeof value[1]!=="string"||
    !PUBLIC_FORMULA_COLUMN_ID.test(value[1]))return false;
  const positive=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;
  if(value[0]==="R")return positive(value[2])||Object.is(value[2],0);
  return value[0]==="r"&&Array.isArray(value[2])&&
    value[2].length<=MAX_RECONCILIATION_REFERENCE_IDS&&Array.from(value[2]).every(positive)&&
    new Set(value[2]).size===value[2].length;
}

export type NativeComparableValue=string|number|boolean|null|TemporalValue|string[]|ReferenceValue;

export function isNativeComparableValue(value:unknown):value is NativeComparableValue {
  return value===null||isNativeComparableScalar(value)||choiceList(value)||temporalValue(value)||referenceValue(value);
}

export type CalculationExpectation = {
  recordId:number;
  columnId:string;
  expected:NativeComparableValue;
};

/** The shared exact scalar comparison domain; no coercion or tolerance. */
export function isNativeComparableScalar(value:unknown):value is string|number|boolean {
  return typeof value==="string"&&value.length<=4096||typeof value==="boolean"||
    typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0);
}

/** Only an explicitly requested structured domain opts into comparison.
 * Preserve scalar semantics and compare structured tags without traversing references. */
function compareCalculationValue(actual:unknown,expected:NativeComparableValue) {
  if(Array.isArray(expected)){
    const comparable=(choiceList(actual)||temporalValue(actual)||referenceValue(actual))&&
      actual[0]===expected[0];
    return comparable?(isDeepStrictEqual(actual,expected)?"match" as const:"mismatch" as const):
      "not_qualified" as const;
  }
  return actual===null||isNativeComparableScalar(actual)
    ? Object.is(actual,expected)?"match" as const:"mismatch" as const
    : "not_qualified" as const;
}

export function validCalculationExpectations(
  raw:unknown, recordIds:readonly number[]|undefined, columnIds:readonly string[]
): raw is CalculationExpectation[] {
  if (!recordIds || !Array.isArray(raw) || raw.length<1 ||
      raw.length>64 || raw.length>recordIds.length*columnIds.length) return false;
  const seen=new Set<string>();
  return Array.from(raw).every(value=>{
    const item=object(value);
    if (!item || Object.keys(item).length!==3 ||
        !["recordId","columnId","expected"].every(key=>Object.hasOwn(item,key)) ||
        typeof item.recordId!=="number" || !recordIds.includes(item.recordId) ||
        typeof item.columnId!=="string" || !columnIds.includes(item.columnId) ||
        !isNativeComparableValue(item.expected)) return false;
    const key=JSON.stringify([item.recordId,item.columnId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Compare only explicitly selected cells from an already authorized native read. */
export function projectNativeExpectations(
  rows:ReadonlyMap<number,Record<string,unknown>|undefined>,
  eligibleColumnIds:readonly (string|undefined)[],
  expectations:readonly CalculationExpectation[]
) {
  return expectations.map(({recordId,columnId,expected})=>{
    const fields=eligibleColumnIds.includes(columnId)?rows.get(recordId):undefined;
    const actual=fields&&Object.hasOwn(fields,columnId)?fields[columnId]:undefined;
    return {recordId,columnId,result:compareCalculationValue(actual,expected)};
  });
}

function projectNativeCalculation(
  response:unknown, ids:readonly number[], helperIds:readonly (string|undefined)[],
  expectations?:readonly CalculationExpectation[]
) {
  const rows=selectNativeRows(response,ids);
  if (!rows) return undefined;
  const classifications=ids.map(recordId=>{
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
  return {rows:classifications,...(expectations===undefined?{}:{
    expectations:projectNativeExpectations(rows,helperIds,expectations)
  })};
}

export function classifyNativeCalculation(response:unknown,ids:readonly number[],helperIds:readonly (string|undefined)[]) {
  return projectNativeCalculation(response,ids,helperIds)?.rows;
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
  before: unknown, ids: readonly number[], columnIds: readonly (string | undefined)[],
  expectations?:readonly CalculationExpectation[]
) {
  return observeNativeResult(async()=>projectNativeCalculation(
    await readRows(),ids,columnIds,expectations),readMetadata,before);
}

export function assertCalculationRecordIds(ids: readonly number[], limit: number): void {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > Math.min(8, limit) ||
      new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error("Provide one to eight distinct positive record IDs within the configured read limit.");
  }
}
