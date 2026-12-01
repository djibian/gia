import { isDeepStrictEqual } from "node:util";
import { readFormColumnOptions } from "./formColumnOptions.js";
import { readColumnPresentation, type PresentationState } from "./presentationOptions.js";

// Closed native modes and commonly useful date/time patterns. Grist performs all formatting.
export const NUMBER_MODES=["currency","decimal","percent","scientific"] as const;
export const DATE_PATTERNS=["YYYY-MM-DD","DD/MM/YYYY","DD-MM-YYYY","DD.MM.YYYY","MM/DD/YYYY","MM-DD-YYYY",
  "MM-DD-YY","MM/DD/YY","MMMM Do, YYYY","DD MMM YYYY","YYYY","YYYY-MM"] as const;
export const TIME_PATTERNS=["h:mma","h:mma z","HH:mm","HH:mm z","HH:mm:ss","HH:mm:ss z"] as const;
export type FormatUpdate={
  numMode?:typeof NUMBER_MODES[number]|null|undefined;
  decimals?:number|null|undefined;maxDecimals?:number|null|undefined;
  numSign?:"parens"|null|undefined;currency?:string|null|undefined;
  dateFormat?:typeof DATE_PATTERNS[number]|undefined;
  timeFormat?:typeof TIME_PATTERNS[number]|undefined;
};
const numericKeys=["numMode","decimals","maxDecimals","numSign","currency"] as const;
const dateKeys=["dateFormat","timeFormat"] as const;
function record(value:unknown):Record<string,unknown>|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
}
function numeric(type:unknown):boolean {return type==="Numeric"||type==="Int";}
function datetime(type:unknown):boolean {return typeof type==="string"&&/^DateTime:[A-Za-z0-9_+/-]+$/.test(type);}
function supportedType(type:unknown):type is string {return numeric(type)||type==="Date"||datetime(type);}
function supportedValue(key:string,value:unknown):boolean {
  switch(key) {
    case "numMode":return value===null||NUMBER_MODES.some(mode=>mode===value);
    case "numSign":return value===null||value==="parens";
    case "currency":return value===null||(typeof value==="string"&&/^[A-Z]{3}$/.test(value));
    case "decimals":case "maxDecimals":return value===null||(typeof value==="number"&&Number.isInteger(value)&&value>=0&&value<=20);
    case "dateFormat":return DATE_PATTERNS.some(pattern=>pattern===value);
    case "timeFormat":return TIME_PATTERNS.some(pattern=>pattern===value);
    default:return false;
  }
}
function keysFor(type:string):readonly string[] {
  return numeric(type)?numericKeys:datetime(type)?dateKeys:["dateFormat"];
}
export function inspectFormatColumn(response:unknown,columnId:string,limit:number) {
  try {
    const options=readFormColumnOptions(response,columnId,limit);
    const columns=record(response)?.columns;
    const column=Array.isArray(columns)?columns.find(item=>record(item)?.id===columnId):undefined;
    const fields=record(record(column)?.fields);
    if(!fields||typeof fields.type!=="string"||!fields.type)return {status:"incomplete" as const};
    const type=fields.type;
    if(!supportedType(type))return {status:"unsupported" as const};
    if(typeof fields.widgetOptions!=="string")return {status:"incomplete" as const,type};
    const format:Record<string,unknown>={};const protectedKeys:string[]=[];
    for(const key of keysFor(type)) {
      if(!Object.hasOwn(options,key))continue;
      if(supportedValue(key,options[key]))format[key]=options[key];
      else protectedKeys.push(key);
    }
    return {status:protectedKeys.length?"protected" as const:"observed" as const,type,format,
      ...(protectedKeys.length?{protectedKeys}:{})};
  }catch{return {status:"incomplete" as const};}
}
export function readFormatColumnState(response:unknown,columnId:string,limit:number) {
  return readColumnPresentation(response,columnId,limit,supportedType,"Scalar format options");
}
export function planFormatUpdate(before:PresentationState,update:FormatUpdate) {
  const requested=record(update);
  const keys=Object.keys(requested??{});
  if(!requested||!keys.length||keys.some(key=>!keysFor(before.type).includes(key)||!supportedValue(key,requested[key]))) {
    throw new Error("Provide only supported format fields for the native column type.");
  }
  const options={...before.options};
  for(const key of keys) {
    const value=requested[key];
    // Null explicitly clears a numeric override. Date and time patterns use closed strings.
    if(value===null)delete options[key];else options[key]=value;
    if(key==="dateFormat")options.isCustomDateFormat=value==="YYYY"||value==="YYYY-MM";
    if(key==="timeFormat")options.isCustomTimeFormat=false;
  }
  if(numeric(before.type)) {
    const min=options.decimals,max=options.maxDecimals;
    if((Object.hasOwn(options,"decimals")&&!supportedValue("decimals",min))||
       (Object.hasOwn(options,"maxDecimals")&&!supportedValue("maxDecimals",max))||
       (typeof min==="number"&&typeof max==="number"&&min>max)) {
      throw new Error("Native fraction digit settings are malformed or inconsistent; specify a compatible pair.");
    }
  }
  const widgetOptions=JSON.stringify(options);
  if(widgetOptions.length>16_384)throw new Error("Updated format options exceed the metadata bound.");
  return {changed:!isDeepStrictEqual(options,before.options),options,widgetOptions};
}
