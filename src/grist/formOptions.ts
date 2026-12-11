import { isDeepStrictEqual } from "node:util";
import { safeNativeFormText } from "./formInspection.js";

type JsonRecord = Record<string, unknown>;
export interface FormOptionsUpdate {
  question?: string | null | undefined;
  required?: boolean | undefined;
  acceptFromUrl?: boolean | undefined;
}
const MAX_OPTIONS = 16_384;
function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord : undefined;
}

/** Parse only the bounded native option object; both owners share this domain. */
function parseFormOptions(raw:unknown):JsonRecord {
  if(raw===undefined||raw==="")return {};
  if(typeof raw!=="string"||raw.length>MAX_OPTIONS)
    throw new Error("Native Form widget options are incomplete or over budget.");
  let parsed:unknown;
  try {parsed=JSON.parse(raw) as unknown;}
  catch {throw new Error("Native Form widget options are malformed.");}
  const options=record(parsed);
  if(!options)throw new Error("Native Form widget options are not an object.");
  return options;
}

/** Demand a complete, unambiguous native snapshot before any read-modify-write. */
export function readFormColumnOptions(response: unknown, columnId: string, limit: number): JsonRecord {
  const columns = record(response)?.columns;
  if (!Array.isArray(columns) || !Number.isInteger(limit) || limit < 1 || columns.length >= limit) {
    throw new Error("Native column metadata is missing or may be truncated.");
  }
  const seen = new Set<string>();
  let raw: unknown;
  let found = false;
  for (const entry of columns) {
    const item = record(entry);
    if (typeof item?.id !== "string" || !item.id || !record(item.fields) || seen.has(item.id)) {
      throw new Error("Native column metadata is malformed or ambiguous.");
    }
    seen.add(item.id);
    if (item.id === columnId) { raw = record(item.fields)!.widgetOptions; found = true; }
  }
  if (!found) throw new Error("Requested column is absent from the complete native snapshot.");
  return parseFormOptions(raw);
}

/** Validate a whole bounded metadata snapshot and the exact private section-field identity. */
export function readFormFieldOptions(
  snapshot: unknown, sectionId: number, fieldId: number,
  columnRef: number, limit: number
): JsonRecord {
  const records = record(snapshot)?.records;
  if (!Array.isArray(records) || records.length >= limit || limit < 1) {
    throw new Error("Native Form field metadata is missing or truncated.");
  }
  const seen = new Set<number>();
  let raw: unknown;
  let found = false;
  for (const entry of records) {
    const row = record(entry), fields = record(row?.fields), id = row?.id;
    if (!Number.isInteger(id) || (id as number) < 1 || seen.has(id as number) || !fields) {
      throw new Error("Native Form field metadata is malformed or ambiguous.");
    }
    seen.add(id as number);
    if (id === fieldId) {
      if (fields.parentId !== sectionId || fields.colRef !== columnRef) {
        throw new Error("Native Form field identity no longer matches its target column.");
      }
      raw = fields.widgetOptions;
      found = true;
    }
  }
  if (!found) throw new Error("Native Form field no longer exists.");
  return parseFormOptions(raw);
}

/** Only Form-owned keys change; opaque Grist display/style/dropdown keys survive. */
export function planFormOptions(
  before: JsonRecord, update: FormOptionsUpdate
): { options: JsonRecord; changed: boolean; widgetOptions: string } {
  const keys = Object.keys(update);
  if (!keys.length || keys.some(key => !["question", "required", "acceptFromUrl"].includes(key))) {
    throw new Error("Provide only supported Form option changes.");
  }
  const options = { ...before };
  if (update.question !== undefined) {
    if (update.question === null) delete options.question;
    else {
      if (typeof update.question !== "string" || !update.question.trim() ||
        safeNativeFormText(update.question, 300) !== update.question) {
        throw new Error("Form question must be bounded non-link-bearing text.");
      }
      options.question = update.question;
    }
  }
  if (update.required !== undefined) {
    if (typeof update.required !== "boolean") throw new Error("Form required flag must be boolean.");
    options.formRequired = update.required;
  }
  if (update.acceptFromUrl !== undefined) {
    if (typeof update.acceptFromUrl !== "boolean") throw new Error("Form prefill flag must be boolean.");
    options.formAcceptFromUrl = update.acceptFromUrl;
  }
  const widgetOptions = JSON.stringify(options);
  if (widgetOptions.length > MAX_OPTIONS) {
    throw new Error("Updated Form widget options exceed the native read bound.");
  }
  return { options, changed: !isDeepStrictEqual(before, options), widgetOptions };
}
