import { isDeepStrictEqual } from "node:util";
import { readFormColumnOptions } from "./formOptions.js";
import { resolveFieldPresentation, readStyleMutationState, type NativeStyleSequence, type StyleMetadata } from "./styleRules.js";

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


/** Project closed presentation keys independently of formula mutability or opaque siblings. */
export function inspectPresentationKeys(response:unknown,columnId:string,limit:number,
  accepts:(type:unknown)=>type is string,keysFor:(type:string)=>readonly string[],
  supportedValue:(key:string,value:unknown)=>boolean,projection:"format"|"appearance") {
  try {
    const options=readFormColumnOptions(response,columnId,limit);
    const columns=record(response)?.columns;
    const column=Array.isArray(columns)?columns.find(item=>record(item)?.id===columnId):undefined;
    const fields=record(record(column)?.fields);
    if(!fields||typeof fields.type!=="string"||!fields.type)return {status:"incomplete" as const};
    const type=fields.type;
    if(!accepts(type))return {status:"unsupported" as const};
    if(typeof fields.widgetOptions!=="string")return {status:"incomplete" as const,type};
    const values:JsonRecord={},protectedKeys:string[]=[];
    for(const key of keysFor(type)) {
      if(!Object.hasOwn(options,key))continue;
      if(supportedValue(key,options[key]))values[key]=options[key];
      else protectedKeys.push(key);
    }
    return {status:protectedKeys.length?"protected" as const:"observed" as const,type,[projection]:values,
      ...(protectedKeys.length?{protectedKeys}:{})};
  }catch{return {status:"incomplete" as const};}
}
export function finishPresentationPlan(before:PresentationState,options:JsonRecord):PresentationPlan {
  const widgetOptions=JSON.stringify(options);
  if(widgetOptions.length>16_384)throw new Error("Updated presentation options exceed the metadata bound.");
  return {changed:!isDeepStrictEqual(options,before.options),options,widgetOptions};
}

/** Compare the same requested domain through its existing closed native planner. */
export function samePresentationPatchKeys(update:unknown,expected:unknown):boolean {
  const a=record(update),b=record(expected);
  return !!a&&!!b&&isDeepStrictEqual(Object.keys(a).sort(),Object.keys(b).sort());
}
export function planGuardedPresentation<S,T extends object,P extends {changed:boolean}>(
  before:S,update:T,expected:T|undefined,plan:(before:S,update:T)=>P,domain:"presentation"|"Form"|"chart appearance"="presentation"
):P {
  const desired=plan(before,update);
  if(expected===undefined)return desired;
  if(!samePresentationPatchKeys(update,expected))
    throw new Error(`Expected ${domain} fields must exactly match the desired patch keys.`);
  // Validate the expected domain even on replay. The existing planner also
  // compares implicit native format flags, option deletion and coupled bounds.
  const observed=plan(before,expected);
  if(desired.changed&&observed.changed)
    throw new Error(`Native ${domain} differs from expected and desired options; reconcile first.`);
  return desired;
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
export type FieldPresentationChange={source:"field";confirmExcludeInheritedRules?:true|undefined}|{source:"column";confirmDiscardLocal:true};

// Native display helpers remain protected. Local rule helpers must be removed
// explicitly with the existing exclusive style mutation before switching owner.
function boundedOptions(fields:JsonRecord):{raw:string;options:JsonRecord}|undefined {
  const raw=fields.widgetOptions;
  if(typeof raw!=="string"||raw.length>16_384)return undefined;
  if(!Object.hasOwn(fields,"visibleCol")||!Object.hasOwn(fields,"displayCol")||
     !Object.hasOwn(fields,"rules"))return undefined;
  if(![0,null].includes(fields.visibleCol as 0|null)||![0,null].includes(fields.displayCol as 0|null))return undefined;
  let options:JsonRecord|undefined;
  try {options=record(JSON.parse(raw||"{}"));}catch{return undefined;}
  return options?{raw,options}:undefined;
}
function independentOptions(fields:JsonRecord):string|undefined {
  const snapshot=boundedOptions(fields);
  if(!snapshot)return undefined;
  if(fields.rules!==null&&!(Array.isArray(fields.rules)&&fields.rules.length===1&&fields.rules[0]==="L"))return undefined;
  const {raw,options}=snapshot;
  if(Object.hasOwn(options,"rulesOptions")&&
      (!Array.isArray(options.rulesOptions)||options.rulesOptions.length!==0))return undefined;
  return raw;
}
export function readFieldOwnership(metadata:StyleMetadata,tableId:string,columnId:string,widgetId:number,limit:number) {
  const {owner,column,section,source}=resolveFieldPresentation(metadata,tableId,columnId,widgetId,limit);
  const type=column.fields.type;
  const ordinary=typeof type==="string"&&(["Any","Text","Numeric","Int","Bool","Date","Choice","ChoiceList"].includes(type)||
    /^DateTime:[A-Za-z0-9_+/-]+$/.test(type));
  const nativeWidget=["record","single","detail"].includes(String(section.fields.parentKey));
  let commonOptions=independentOptions(column.fields);
  const localOptions=independentOptions(owner.fields);
  let commonRuleSequence:NativeStyleSequence|undefined;
  const commonSnapshot=boundedOptions(column.fields);
  if(commonOptions===undefined&&commonSnapshot&&ordinary&&nativeWidget) {
    try {
      const sequence=readStyleMutationState(metadata,{tableId,columnId},limit,true).sequence;
      // Use the existing verified ordered formula/style pairs; do not copy any
      // private rule references or orphaned rulesOptions to the new field owner.
      if(sequence.rules.length>0) {
        commonRuleSequence=sequence;
        commonOptions=commonSnapshot.raw;
      }
    } catch { /* malformed or ambiguous common rule metadata remains protected */ }
  }
  const status=source==="unknown"?"incomplete" as const:
    ordinary&&nativeWidget&&commonOptions!==undefined&&localOptions!==undefined?"observed" as const:"protected" as const;
  return {source,status,fieldRef:owner.ref,commonOptions,localOptions,commonRuleSequence,common:column.fields,
    field:owner.fields,section:section.fields,columnRef:column.ref,tableRef:column.tableRef};
}
export function inspectFieldOwnership(state:ReturnType<typeof readFieldOwnership>) {
  return {source:state.source,status:state.status,
    transitionSupported:state.status==="observed",
    ...(state.commonRuleSequence?{commonRuleCount:state.commonRuleSequence.rules.length,
      separationRequiresExcludeInheritedRules:state.source==="column"}:{})};
}
export function planFieldOwnership(state:ReturnType<typeof readFieldOwnership>,change:FieldPresentationChange) {
  const requested=record(change);
  if(!requested||!(requested.source==="field"&&
    (Object.keys(requested).length===1||Object.keys(requested).length===2&&requested.confirmExcludeInheritedRules===true)||
    requested.source==="column"&&requested.confirmDiscardLocal===true&&Object.keys(requested).length===2)) {
    throw new Error("Select separate settings or explicitly confirm discarding local settings.");
  }
  if(state.status!=="observed")throw new Error("Native field ownership transition is protected or incomplete.");
  if(state.source===change.source)return {changed:false,widgetOptions:state.localOptions!};
  if(change.source==="column")return {changed:true,widgetOptions:""};
  if(state.commonRuleSequence) {
    if(change.confirmExcludeInheritedRules!==true)throw new Error("Confirm excluding inherited conditional rules when enabling separate settings.");
    const {rulesOptions:_rulesOptions,...options}=state.commonRuleSequence.options;
    return {changed:true,widgetOptions:JSON.stringify(options)};
  }
  return {changed:true,widgetOptions:state.commonOptions||"{}"};
}
