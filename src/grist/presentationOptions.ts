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


export type FieldPresentationSource="column"|"field";
export type FieldPresentationChange={source:"field"}|{source:"column";confirmDiscardLocal:true};

// The simple native ownership transition has no helper-column effect.
// References, rule pairs, and display helpers need their own qualified transition.
function independentOptions(fields:JsonRecord):string|undefined {
  const raw=fields.widgetOptions;
  if(typeof raw!=="string"||raw.length>16_384)return undefined;
  if(!Object.hasOwn(fields,"visibleCol")||!Object.hasOwn(fields,"displayCol")||
     !Object.hasOwn(fields,"rules"))return undefined;
  if(![0,null].includes(fields.visibleCol as 0|null)||![0,null].includes(fields.displayCol as 0|null))return undefined;
  if(fields.rules!==null&&!(Array.isArray(fields.rules)&&fields.rules.length===1&&fields.rules[0]==="L"))return undefined;
  let options:JsonRecord|undefined;
  try {options=record(JSON.parse(raw||"{}"));}catch{return undefined;}
  if(!options||(Object.hasOwn(options,"rulesOptions")&&
      (!Array.isArray(options.rulesOptions)||options.rulesOptions.length!==0)))return undefined;
  return raw;
}
export function readFieldOwnership(metadata:StyleMetadata,tableId:string,columnId:string,widgetId:number,limit:number) {
  const {owner,column,section,source}=resolveFieldPresentation(metadata,tableId,columnId,widgetId,limit);
  const type=column.fields.type;
  const ordinary=typeof type==="string"&&(["Any","Text","Numeric","Int","Bool","Date","Choice","ChoiceList"].includes(type)||
    /^DateTime:[A-Za-z0-9_+/-]+$/.test(type));
  const nativeWidget=["record","single","detail"].includes(String(section.fields.parentKey));
  const commonOptions=independentOptions(column.fields),localOptions=independentOptions(owner.fields);
  const status=source==="unknown"?"incomplete" as const:
    ordinary&&nativeWidget&&commonOptions!==undefined&&localOptions!==undefined?"observed" as const:"protected" as const;
  return {source,status,fieldRef:owner.ref,commonOptions,localOptions,common:column.fields,
    field:owner.fields,section:section.fields,columnRef:column.ref,tableRef:column.tableRef};
}
export function inspectFieldOwnership(state:ReturnType<typeof readFieldOwnership>) {
  return {source:state.source,status:state.status,
    transitionSupported:state.status==="observed"};
}
export function planFieldOwnership(state:ReturnType<typeof readFieldOwnership>,change:FieldPresentationChange) {
  const requested=record(change);
  if(!requested||!(requested.source==="field"&&Object.keys(requested).length===1||
    requested.source==="column"&&requested.confirmDiscardLocal===true&&Object.keys(requested).length===2)) {
    throw new Error("Select separate settings or explicitly confirm discarding local settings.");
  }
  if(state.status!=="observed")throw new Error("Native field ownership transition is protected or incomplete.");
  if(state.source===change.source)return {changed:false,widgetOptions:state.localOptions!};
  return {changed:true,widgetOptions:change.source==="field"?(state.commonOptions||"{}"):""};
}
