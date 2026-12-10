import { isDeepStrictEqual } from "node:util";
import { readVisibleSchema, ordinaryUnpairedReferenceTarget, type VisibleTable } from "./visibleSchema.js";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";

type NativeObject = Record<string, unknown>;
export type SeedKey = string | readonly string[];
export function seedKeyColumns(key:SeedKey):readonly string[] {
  return typeof key==="string"?[key]:key;
}
export function compositeSeedKeySupported(key:readonly string[]):boolean {
  return key.length>=2&&key.length<=4&&new Set(key).size===key.length&&
    Array.from(key).every(id=>typeof id==="string"&&nativeLookupKeySupported(id));
}
type NativeReferenceKey=["R",string,number];
/** Native Reference extends Id, whose storage domain is signed 32-bit. */
export function positiveNativeReference(value:unknown):value is NativeReferenceKey {
  return Array.isArray(value)&&value.length===3&&value[0]==="R"&&
    typeof value[1]==="string"&&PUBLIC_FORMULA_COLUMN_ID.test(value[1])&&
    Number.isSafeInteger(value[2])&&value[2]>0&&value[2]<=2147483647;
}
/** Translate validated reference identity only at native dispatch/read. */
export function nativeLookupValue(value:unknown):unknown {
  return positiveNativeReference(value)?value[2]:value;
}
/** Encode an ordered typed tuple injectively; never concatenate with a delimiter. */
export function seedKeyTuple(key:SeedKey,fields:Record<string,unknown>):(string|NativeReferenceKey)[] {
  return seedKeyColumns(key).map(id=>{
    const value=fields?.[id];
    if(fields&&Object.hasOwn(fields,id)){
      if(typeof value==="string"&&value.trim()&&value.length<=128)return value;
      if(typeof key!=="string"&&positiveNativeReference(value))return value;
    }
    throw Error("A nonempty Text reconciliation key component of at most 128 characters or a qualified composite Ref is required.");
  });
}

function object(value: unknown): NativeObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as NativeObject : null;
}

/** Bind the key and all submitted fields to a complete, stable native visible table. */
export function readKeyedRecordSchema(
  response: unknown, tableId: string, key: SeedKey,
  records: readonly {fields: Record<string, unknown>}[]
) {
  const tables=readVisibleSchema(response);
  const table = tables.find(t => t.id === tableId);
  if (!table || table.columns.length === 0 || table.columns.length >= 2000) {
    throw new Error("Native table or column metadata is missing or exceeds the bounded read.");
  }
  const byId = new Map(table.columns.map(c => [c.id, c]));
  const referenceTargets:{columnId:string;tableRef:number}[]=[];
  const composite=typeof key!=="string";
  for(const id of seedKeyColumns(key)){
    const column=byId.get(id);
    const type=column?.fields.type;
    if(column&&column.fields.isFormula===false&&type==="Text"&&
      (typeof key==="string"||records.every(row=>typeof row.fields[id]==="string")))continue;
    if(composite&&column&&column.fields.isFormula===false&&column.fields.formula===""&&
      typeof type==="string"&&type.startsWith("Ref:")&&records.every(row=>{
        const value=row.fields[id];
        return positiveNativeReference(value)&&type==="Ref:"+value[1];
      }))continue;
    throw new Error("Each reconciliation key must be an existing non-formula Text or qualified composite Ref column.");
  }
  // Resolve each supplied destination once, whether the Ref is a key or
  // a payload field. Both preflight and recovery bind the same stable IDs.
  const supplied=[...new Set(records.flatMap(row=>Object.keys(row.fields)))].sort();
  for (const columnId of supplied) {
    const column = byId.get(columnId);
    if (!column || column.fields.isFormula !== false) {
      throw new Error("Every supplied record field must resolve to an existing writable column.");
    }
    const type=column.fields.type;
    if(composite&&typeof type==="string"&&type.startsWith("Ref:")){
      if(column.fields.formula!==""||!records.every(({fields})=>{
        const value=fields[columnId];
        return !Object.hasOwn(fields,columnId)||positiveNativeReference(value)&&type==="Ref:"+value[1];
      }))throw Error("Composite Ref fields require an exact positive typed destination and a plain stored column.");
      const target=ordinaryUnpairedReferenceTarget(tables,column,type.slice(4));
      referenceTargets.push({columnId,tableRef:target.fields.tableRef});
    }
  }
  return referenceTargets.length?{...table,referenceTargets}:table;
}

/** Read exactly zero or one owner-visible native row; never guess between duplicates. */
export function readUniqueKeyRecord(
  response: unknown, fields: Record<string, unknown>
): number | undefined {
  const records = object(response)?.records;
  if (!Array.isArray(records) || records.length > 2) {
    throw new Error("Native filtered record read is missing or malformed.");
  }
  if (records.length > 1) {
    throw new Error("The supplied record key is ambiguous; duplicate native rows exist.");
  }
  if (records.length === 0) return undefined;
  const row = object(records[0]);
  const nativeFields = object(row?.fields);
  if (typeof row?.id !== "number" || !Number.isSafeInteger(row.id) || row.id < 1 ||
      !nativeFields) {
    throw new Error("Native record identity or fields are incomplete.");
  }
  for (const [columnId, expected] of Object.entries(fields)) {
    if (!Object.hasOwn(nativeFields, columnId) ||
        !isDeepStrictEqual(nativeFields[columnId], expected)) {
      throw new Error("Existing keyed record conflicts with the requested values.");
    }
  }
  return row.id;
}

/** Complete Owner-visible filtered batch: reject truncation, unrequested keys and duplicates. */
export function readUniqueTextKeyRecords(
  response: unknown, keyColumnId: string,
  requested: readonly { fields: Record<string, unknown> }[], limit: number
): (number | undefined)[] {
  const rows = object(response)?.records;
  if (!Array.isArray(rows) || rows.length >= limit) {
    throw new Error("Native keyed batch read is missing or may be truncated.");
  }
  const wanted = new Set(requested.map(row => row.fields[keyColumnId]));
  const byKey = new Map<string, unknown[]>();
  const ids = new Set<number>();
  for (const row of rows) {
    const item = object(row), fields = object(item?.fields);
    const key = fields?.[keyColumnId], id = item?.id;
    if (typeof key !== "string" || !wanted.has(key) ||
        typeof id !== "number" || !Number.isSafeInteger(id) ||
        id < 1 || ids.has(id)) {
      throw new Error("Native keyed batch contains unknown or ambiguous row identity.");
    }
    ids.add(id);
    const bucket = byKey.get(key) ?? [];
    bucket.push(row);
    byKey.set(key, bucket);
  }
  return requested.map(row => readUniqueKeyRecord(
    { records: byKey.get(row.fields[keyColumnId] as string) ?? [] }, row.fields
  ));
}

/** Decode Gia's normalized createRecords result in native dispatch order.
 * An incomplete acknowledgement is not proof of any request-to-row mapping. */
export function acknowledgedRecordIds(response: unknown, expectedCount: number): number[] {
  const root = object(response);
  const invalid = () => new Error("Native record creation acknowledgement is incomplete or ambiguous.");
  if (!root || !Number.isSafeInteger(expectedCount) || expectedCount < 1 || expectedCount > 16)
    throw invalid();
  const grouped = Object.hasOwn(root, "batches") || Object.hasOwn(root, "results");
  const groups = grouped ? root.results : [root];
  if (!Array.isArray(groups) || groups.length < 1 || groups.length > expectedCount ||
      (grouped && (root.batches !== groups.length || Object.hasOwn(root, "records") ||
        Object.hasOwn(root, "resultNormalizationIncomplete")))) throw invalid();
  const ids = new Set<number>();
  for (const raw of groups) {
    const group = object(raw);
    const records = group?.records;
    if (!group || Object.hasOwn(group, "resultNormalizationIncomplete") ||
        !Array.isArray(records) || records.length < 1 || records.length > expectedCount - ids.size)
      throw invalid();
    for (const rawRecord of records) {
      const id = object(rawRecord)?.id;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || ids.has(id))
        throw invalid();
      ids.add(id);
    }
  }
  if (ids.size !== expectedCount) throw invalid();
  return [...ids];
}

/** Native lookup_records reserves these keyword arguments. */
export function nativeLookupKeySupported(key:string):boolean {
  return PUBLIC_FORMULA_COLUMN_ID.test(key)&&!["self","sort_by","order_by"].includes(key);
}

export function createOnlyRecordsSupported(key:SeedKey,records:readonly {fields:Record<string,unknown>}[]):boolean {
  if((typeof key==="string"?!nativeLookupKeySupported(key):!compositeSeedKeySupported(key))||
    records.length<1||records.length>16)return false;
  const keys=Object.keys(records[0]!.fields).sort();
  let tuples:string[];
  try { tuples=records.map(row=>JSON.stringify(seedKeyTuple(key,row.fields))); }
  catch { return false; }
  return keys.length>=1&&keys.length<=32&&seedKeyColumns(key).every(id=>keys.includes(id))&&
    keys.every(id=>PUBLIC_FORMULA_COLUMN_ID.test(id))&&new Set(tuples).size===tuples.length&&records.every(row=>
      isDeepStrictEqual(Object.keys(row.fields).sort(),keys)&&Object.values(row.fields).every(value=>
        typeof value==="string"||typeof value==="boolean"||
        typeof value==="number"&&Number.isFinite(value)&&!Object.is(value,-0)||
        typeof key!=="string"&&positiveNativeReference(value)));
}

export function useNativeCreateOnly(table:VisibleTable,key:SeedKey,
  records:readonly {fields:Record<string,unknown>}[],batchLimit:number):boolean {
  if(!PUBLIC_FORMULA_COLUMN_ID.test(table.id)||table.fields.summarySourceTable!==0||table.fields.onDemand!==false||
    (table.fields.locked!==undefined&&table.fields.locked!==false)||
    records.length>batchLimit||!createOnlyRecordsSupported(key,records))return false;
  const byId=new Map(table.columns.map(c=>[c.id,c.fields]));
  return records.every(row=>Object.entries(row.fields).every(([id,value])=>{
    const col=byId.get(id);
    return col?.isFormula===false&&col.formula===""&&(
      col.type==="Text"||typeof key!=="string"&&col.type==="Choice"&&!seedKeyColumns(key).includes(id)?typeof value==="string":
      col.type==="Int"?Number.isSafeInteger(value)&&(typeof key==="string"||
        typeof value==="number"&&value>= -2147483648&&value<=2147483647):
      col.type==="Numeric"?typeof value==="number":
      col.type==="Bool"?typeof value==="boolean":
      typeof key!=="string"&&positiveNativeReference(value)&&
        col.type==="Ref:"+value[1]&&col.reverseCol===0);
  }));
}

/** Native create-only returns one slot per request; empty means definitely
 * skipped, not a row ID or proof that an equivalent row currently exists. */
export function acknowledgedCreateOnlyIds(response:unknown,count:number):(number|null)[] {
  const root=object(response);
  const invalid=()=>new Error("Native create-only acknowledgement is incomplete or ambiguous.");
  if(!root||!Number.isSafeInteger(count)||count<1||count>16||
    !Array.isArray(root.recordIds)||root.recordIds.length!==count||
    !Array.isArray(root.addRecordIds)||!Array.isArray(root.updateRecordIds)||
    root.updateRecordIds.length!==0)throw invalid();
  const positive=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;
  const ids:(number|null)[]=Array.from(root.recordIds,slot=>{
    if(!Array.isArray(slot)||slot.length>1||slot.length===1&&!positive(slot[0]))throw invalid();
    return slot.length===0?null:slot[0];
  });
  const created=ids.filter((id):id is number=>id!==null);
  if(new Set(created).size!==created.length||
    !Array.from(root.addRecordIds).every(positive)||
    !isDeepStrictEqual([...created].sort((a,b)=>a-b),[...root.addRecordIds].sort((a,b)=>a-b)))throw invalid();
  return ids;
}
