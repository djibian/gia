import { isDeepStrictEqual } from "node:util";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";
import { readVisibleSchema } from "./visibleSchema.js";
import { selectNativeRows } from "./nativeCalculation.js";
import { nativeLookupKeySupported } from "./recordEnsure.js";

export type RecordExpectation={recordId:number;expected:Record<string,unknown>};
export type RecordReconciliation=RecordExpectation&{fields:Record<string,unknown>};
type ReferenceValue=["R",string,number]|["r",string,number[]];
type TemporalValue=["d",number]|["D",number,string];
type ReconciliationValue=string|number|boolean|string[]|ReferenceValue|TemporalValue|null;
// Bounded UTC epoch-second storage domain, not a calendar conversion.
export const MIN_RECONCILIATION_SECONDS=-62135596800;
export const MAX_RECONCILIATION_SECONDS=253402300800;
export const RECONCILIATION_TIMEZONE=/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/;
export const MAX_RECONCILIATION_TIMEZONE_LENGTH=128;
function temporalSeconds(value:unknown):value is number {
  return typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0)&&
    value>=MIN_RECONCILIATION_SECONDS&&value<MAX_RECONCILIATION_SECONDS;
}
function timezone(value:unknown):value is string {
  return typeof value==="string"&&value.length<=MAX_RECONCILIATION_TIMEZONE_LENGTH&&
    RECONCILIATION_TIMEZONE.test(value);
}
function temporalValue(value:unknown):value is TemporalValue {
  return Array.isArray(value)&&temporalSeconds(value[1])&&
    (value[0]==="d"&&value.length===2||value[0]==="D"&&value.length===3&&timezone(value[2]));
}
export const MAX_RECONCILIATION_COLUMNS=32;
export const MAX_RECONCILIATION_LIST_LABELS=64;
export const MAX_RECONCILIATION_LIST_LABEL_LENGTH=120;
export const MAX_RECONCILIATION_REFERENCE_IDS=64;
type Schema={tableRef:number;columns:{id:string;colRef:number;type:string;targetTableRef?:number}[]};

export class RecordReconciliationVerificationError extends Error {
  constructor(public readonly operation:"reconcile_record"|"reconcile_records"|"delete_verified_records"="reconcile_record",
    public readonly acknowledgedRecordIds?:number[]) {
    super("Acknowledged native record change could not be verified; reconcile before retrying.");
    this.name="RecordReconciliationVerificationError";
  }
}

/** Qualified native lookup domain; exact column types and reference destinations
 * are checked against the visible schema, not inferred from submitted values. */
function nativeMatchScalar(value:unknown):boolean {
  return typeof value==="string"&&value.length<=4096||typeof value==="boolean"||
    typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0);
}
function positiveNativeReference(value:unknown):value is ["R",string,number] {
  // Native Reference extends Id, whose storage domain is signed 32-bit.
  return referenceValue(value)&&value[0]==="R"&&value[2]>0&&value[2]<=2147483647;
}
function nativeMatchPair(expected:unknown,desired:unknown):boolean {
  return typeof expected===typeof desired&&nativeMatchScalar(expected)&&nativeMatchScalar(desired)||
    positiveNativeReference(expected)&&positiveNativeReference(desired)&&expected[1]===desired[1];
}
/** Translate a validated typed Ref to the native row-ID representation only at dispatch. */
export function nativeMatchValue(value:unknown):unknown {
  return positiveNativeReference(value)?value[2]:value;
}
export function nativeMatchSupported(expected:Record<string,unknown>,fields:Record<string,unknown>):boolean {
  const keys=Object.keys(fields);
  return keys.length>=1&&keys.length<=8&&Object.keys(expected).length===keys.length&&
    keys.every(key=>nativeLookupKeySupported(key)&&Object.hasOwn(expected,key)&&
      nativeMatchPair(expected[key],fields[key]));
}

export class NativeRecordMatchConflictError extends Error {
  constructor(public readonly recordId:number) {
    super("Native conditional record match failed; inspect before retrying.");
    this.name="NativeRecordMatchConflictError";
  }
}

/** Corroborated native batch slots, distinct from verified desired readback. */
export class NativeRecordBatchMatchError extends Error {
  constructor(public readonly acknowledgedRecordIds:number[],public readonly skippedRecordIds:number[],
    public readonly verifiedRecordIds:number[],public readonly unverifiedRecordIds:number[],
    public readonly notDispatchedRecordIds:number[]) {
    super("Native conditional batch did not fully reconcile; inspect before retrying.");
    this.name="NativeRecordBatchMatchError";
  }
}

function choiceList(value:unknown):value is string[] {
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
function referenceValue(value:unknown):value is ReferenceValue {
  if(!Array.isArray(value)||value.length!==3||typeof value[1]!=="string"||
    !PUBLIC_FORMULA_COLUMN_ID.test(value[1]))return false;
  const positive=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;
  if(value[0]==="R")return positive(value[2])||Object.is(value[2],0);
  return value[0]==="r"&&Array.isArray(value[2])&&
    value[2].length<=MAX_RECONCILIATION_REFERENCE_IDS&&Array.from(value[2]).every(positive)&&
    new Set(value[2]).size===value[2].length;
}
function supportedValue(value:unknown):value is ReconciliationValue {
  return typeof value==="string"&&value.length<=4096||
    typeof value==="boolean"||
    typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0)||
    choiceList(value)||referenceValue(value)||temporalValue(value)||value===null;
}
function matchesType(value:unknown,type:string,nativeMatch=false):value is ReconciliationValue {
  // Native Int lookup converts through float to signed 32-bit storage. Do not
  // accept an out-of-domain typed observation even after acknowledgement.
  if(nativeMatch&&(type.startsWith("Ref:")?!positiveNativeReference(value):
    !nativeMatchScalar(value)||!["Text","Choice","Bool","Int","Numeric"].includes(type)||
    (type==="Int"&&(typeof value!=="number"||value< -2147483648||value>2147483647))))return false;
  return supportedValue(value)&&(type==="Text"||type==="Choice"?typeof value==="string":
    type==="Bool"?typeof value==="boolean":
    type==="Int"?Number.isSafeInteger(value):
    type==="Numeric"?typeof value==="number":
    type==="ChoiceList"?choiceList(value):
    type==="Date"?value===null||temporalValue(value)&&value[0]==="d":
    type.startsWith("DateTime:")?timezone(type.slice(9))&&
      (value===null||temporalValue(value)&&value[0]==="D"&&value[2]===type.slice(9)):
    referenceValue(value)&&(value[0]==="R"?"Ref:":"RefList:")+value[1]===type);
}
export function validateRecordReconciliation(recordId:number,expected:Record<string,unknown>,fields:Record<string,unknown>):string[] {
  if(!Number.isSafeInteger(recordId)||recordId<1||
    !fields||typeof fields!=="object"||Array.isArray(fields)||
    !expected||typeof expected!=="object"||Array.isArray(expected))
    throw Error("Record reconciliation requires one safe positive ID and explicit supported field maps.");
  const keys=Object.keys(fields);
  if(keys.length<1||keys.length>MAX_RECONCILIATION_COLUMNS||Object.keys(expected).length!==keys.length||
    keys.some(key=>!PUBLIC_FORMULA_COLUMN_ID.test(key)||!Object.hasOwn(expected,key)||
      !supportedValue(fields[key])||!supportedValue(expected[key])))
    throw Error("Record reconciliation requires matching sets of 1–32 public supported fields.");
  return keys.sort();
}

/** Stable visible endpoints only; no formulas, triggers, summaries, on-demand
 * tables or reciprocal references. Bind unpaired reference destination identity. */
export function recordReconciliationSchema(response:unknown,tableId:string,keys:string[],
  records:readonly RecordReconciliation[],nativeMatch=false):Schema {
  const tables=readVisibleSchema(response);
  const table=tables.find(t=>t.id===tableId);
  if(!table||!PUBLIC_FORMULA_COLUMN_ID.test(table.id)||table.fields.summarySourceTable!==0||
    table.fields.onDemand!==false||(table.fields.locked!==undefined&&table.fields.locked!==false))
    throw Error("Record reconciliation requires an existing ordinary native table.");
  const columns=keys.map(id=>{
    const col=table.columns.find(c=>c.id===id);
    const type=col?.fields.type;
    if(!col||col.fields.isFormula!==false||col.fields.formula!==""||
      typeof type!=="string"||!records.every(({expected,fields})=>!Object.hasOwn(fields,id)||
        matchesType(expected[id],type,nativeMatch)&&matchesType(fields[id],type,nativeMatch)))
      throw Error("Record reconciliation requires plain writable supported columns with exact native types.");
    const targetId=/^(?:Ref|RefList):(.+)$/.exec(type)?.[1];
    if(targetId!==undefined){
      const target=tables.find(t=>t.id===targetId);
      if(!target||target.fields.summarySourceTable!==0||target.fields.onDemand!==false||
        (target.fields.locked!==undefined&&target.fields.locked!==false)||col.fields.reverseCol!==0)
        throw Error("Record reconciliation requires an ordinary visible unpaired reference destination.");
      return {id,colRef:col.fields.colRef,type,targetTableRef:target.fields.tableRef};
    }
    return {id,colRef:col.fields.colRef,type};
  });
  return {tableRef:table.fields.tableRef,columns};
}
export function readReconciliationValues(response:unknown,records:readonly RecordReconciliation[],schema:Schema,nativeMatch=false):Record<string,ReconciliationValue>[] {
  const rows=selectNativeRows(response,records.map(record=>record.recordId));
  return records.map(({recordId,fields})=>{
    const row=rows?.get(recordId);
    if(!row)throw Error("Native reconciliation row is not uniquely visible.");
    return Object.fromEntries(schema.columns.filter(({id})=>Object.hasOwn(fields,id)).map(({id,type})=>{
      const value=row[id];
      if(!Object.hasOwn(row,id)||!matchesType(value,type,nativeMatch))
        throw Error("Native reconciliation field is unavailable or not an exact supported value.");
      return [id,value];
    }));
  });
}
export function planRecordReconciliation(values:Record<string,ReconciliationValue>,expected:Record<string,unknown>,
    fields:Record<string,unknown>,nativeMatch=false):Record<string,unknown> {
  const patch=Object.entries(fields).filter(([id,value])=>{
    if(isDeepStrictEqual(values[id],value))return false;
    if(!isDeepStrictEqual(values[id],expected[id]))throw Error("Native reconciliation conflict; no update dispatched.");
    return true;
  });
  // Keep the conditional guard and patch in the same typed domain until the
  // bounded native dispatcher validates their matching reference destinations.
  if(nativeMatch)return Object.fromEntries(patch);
  // Native data actions accept compact references and numeric temporal storage.
  // Never send temporal object tags for decoding or perform timezone conversion.
  return Object.fromEntries(patch.map(([id,value])=>[id,referenceValue(value)
    ? value[0]==="R"?value[2]:["L",...value[2]] : temporalValue(value)?value[1]:value]));
}
