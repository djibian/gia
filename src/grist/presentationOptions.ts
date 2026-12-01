import { readFormColumnOptions } from "./formColumnOptions.js";
import { resolveFieldPresentation, type StyleMetadata } from "./styleRules.js";

type JsonRecord = Record<string,unknown>;
export type PresentationState = {type:string;metadata:JsonRecord;options:JsonRecord;fieldRef?:number};
export type PresentationPlan = {changed:boolean;options:JsonRecord;widgetOptions:string};
function record(value:unknown):JsonRecord|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as JsonRecord:undefined;
}

/** A complete typed native schema read must precede every presentation mutation. */
export function readColumnPresentation<T extends string>(
  response: unknown, columnId: string, limit: number, accepts: (type: unknown) => type is T, description: string
): PresentationState & {type:T} {
  const options = readFormColumnOptions(response, columnId, limit);
  const columns = record(response)?.columns;
  const column = Array.isArray(columns)
    ? columns.find(item => record(item)?.id === columnId) : undefined;
  const fields = record(record(column)?.fields);
  if (!fields || !accepts(fields.type) ||
      typeof fields.isFormula !== "boolean" ||
      (fields.isFormula && (typeof fields.formula !== "string" || !fields.formula.trim()))) {
    throw new Error(`${description} require an existing supported column with complete formula metadata.`);
  }
  if (typeof fields.widgetOptions !== "string") {
    throw new Error("Native presentation options are incomplete.");
  }
  // Presentation edits must not change formula ownership, expression or other schema metadata.
  const { widgetOptions: _options, ...metadata } = fields;
  return {
    type: fields.type,
    metadata,
    options
  };
}


export function inspectFieldPresentation<T extends object>(metadata:StyleMetadata,tableId:string,columnId:string,
  widgetId:number,limit:number,inspect:(response:unknown,columnId:string,limit:number)=>T) {
  const {owner,column,source}=resolveFieldPresentation(metadata,tableId,columnId,widgetId,limit);
  if(source==="unknown")return {source,status:"incomplete" as const};
  const fields={...column.fields,widgetOptions:source==="column"?column.fields.widgetOptions:owner.fields.widgetOptions};
  return {source,...inspect({columns:[{id:columnId,fields}]},columnId,limit)};
}
export function readFieldPresentation<T extends PresentationState>(metadata:StyleMetadata,tableId:string,columnId:string,
  widgetId:number,limit:number,read:(response:unknown,columnId:string,limit:number)=>T):T & {fieldRef:number} {
  const {owner,column,source}=resolveFieldPresentation(metadata,tableId,columnId,widgetId,limit);
  if(source!=="field")throw new Error("Presentation field requires existing separate field settings.");
  const state=read({columns:[{id:columnId,fields:{...column.fields,widgetOptions:owner.fields.widgetOptions}}]},columnId,limit);
  const {widgetOptions:_options,...field}=owner.fields;
  return {...state,fieldRef:owner.ref,metadata:{columnRef:column.ref,tableRef:column.tableRef,column:column.fields,field}};
}
