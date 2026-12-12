import { isDeepStrictEqual } from "node:util";
import { PUBLIC_FORMULA_COLUMN_ID } from "./columnFormulaReplacement.js";
import { tableColumnMaps } from "./tableColumnMaps.js";
import { existingWidgetFields, resolveWidgetFieldsUpdate, nativeFieldRows, withoutPosition } from "./widgetFields.js";

export const MAX_CHART_SERIES=12;
export interface ChartConfigInput {
  xColumnId:string;
  seriesColumnIds:readonly string[];
  splitColumnId?:string|undefined;
  labelColumnId?:string|undefined;
}
type JsonRecord=Record<string,unknown>;
interface ChartWidgetTarget {
  id:number;
  tableRef:number;
  tableId?:string|undefined;
  type:string;
  chartType?:string|undefined;
  options?:unknown;
}
function record(value:unknown):JsonRecord|undefined {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as JsonRecord:undefined;
}
function supportedChartOptions(widget:ChartWidgetTarget):JsonRecord|undefined {
  if(widget.type!=="chart"||!["bar","line","area","pie","donut","scatter"].includes(widget.chartType??"bar"))return undefined;
  return record(widget.options);
}
function chartOptions(widget:ChartWidgetTarget):JsonRecord|undefined {
  const options=supportedChartOptions(widget);
  if(!options||(options.errorBars!==undefined&&options.errorBars!=="")||
    ["multiseries","isXAxisUndefined"].some(key=>options[key]!==undefined&&typeof options[key]!=="boolean"))return undefined;
  return options;
}
function roleColumns(config:ChartConfigInput):string[] {
  return [...(config.splitColumnId!==undefined?[config.splitColumnId]:[]),
    ...(config.labelColumnId!==undefined?[config.labelColumnId]:[]),config.xColumnId,...config.seriesColumnIds];
}
function categoryType(type:unknown):boolean {
  return typeof type==="string"&&(["Text","Choice","Numeric","Int","Bool","Date"].includes(type)||
    /^DateTime:[A-Za-z0-9_+/-]+$/.test(type));
}
function validConfig(widget:ChartWidgetTarget,tableResponse:unknown,config:ChartConfigInput):boolean {
  if(!config||!Array.isArray(config.seriesColumnIds)||config.seriesColumnIds.length>MAX_CHART_SERIES)return false;
  const typeName=widget.chartType??"bar";
  const pie=typeName==="pie"||typeName==="donut",scatter=typeName==="scatter";
  if(pie?(config.seriesColumnIds.length>1||config.splitColumnId!==undefined):
    config.seriesColumnIds.length<1)return false;
  if(scatter?(config.labelColumnId===undefined||config.splitColumnId!==undefined):config.labelColumnId!==undefined)return false;
  const maps=tableColumnMaps(widget,tableResponse);
  const ids=roleColumns(config);
  if(!maps||ids.some(id=>typeof id!=="string"||!PUBLIC_FORMULA_COLUMN_ID.test(id)||!maps.byId.has(id))||
    new Set(ids).size!==ids.length)return false;
  const type=(id:string)=>maps.fieldsById.get(id)?.type;
  const numeric=(id:string)=>type(id)==="Numeric"||type(id)==="Int";
  return (scatter?numeric(config.xColumnId):categoryType(type(config.xColumnId)))&&
    (config.labelColumnId===undefined||categoryType(type(config.labelColumnId)))&&
    (config.splitColumnId===undefined||categoryType(type(config.splitColumnId)))&&
    config.seriesColumnIds.every(numeric);
}

/** Native ChartView consumes optional split, scatter labels, X/category, then ordered numeric series. */
export function normalizeChartConfig(widget:ChartWidgetTarget,tableResponse:unknown,sectionFields:unknown):
  {chartConfig:ChartConfigInput}|{chartConfigNormalizationIncomplete:true}|undefined {
  if(widget.type!=="chart")return undefined;
  const options=chartOptions(widget);
  const fields=existingWidgetFields(widget,tableResponse,sectionFields);
  if(!options||options.isXAxisUndefined===true||!fields)return {chartConfigNormalizationIncomplete:true};
  const ids=fields.map(field=>field.columnId);
  const split=options.multiseries===true;
  const scatter=widget.chartType==="scatter";
  const offset=Number(split)+Number(scatter);
  const config={xColumnId:ids[offset]??"",seriesColumnIds:ids.slice(offset+1),
    ...(split?{splitColumnId:ids[0]??""}:{}),
    ...(scatter?{labelColumnId:ids[Number(split)]??""}:{})};
  return validConfig(widget,tableResponse,config)?{chartConfig:config}:{chartConfigNormalizationIncomplete:true};
}

function removableField(fields:JsonRecord):boolean {
  // A role replacement must not implicitly discard separate field options or native helper ownership.
  return (fields.widgetOptions===""||fields.widgetOptions==="{}"||fields.widgetOptions===null)&&
    (fields.visibleCol===0||fields.visibleCol===null)&&(fields.displayCol===0||fields.displayCol===null)&&
    (fields.rules===null||isDeepStrictEqual(fields.rules,["L"]));
}

export function resolveChartConfigUpdate(widget:ChartWidgetTarget,tableResponse:unknown,sectionFields:unknown,config:ChartConfigInput) {
  const options=chartOptions(widget);
  if(!options||!validConfig(widget,tableResponse,config))throw new Error("Chart configuration requires supported chart roles, distinct stable columns and compatible types, without error bars.");
  const current=existingWidgetFields(widget,tableResponse,sectionFields);
  if(!current)throw new Error("Native chart field inventory is incomplete.");
  const native=nativeFieldRows(widget,sectionFields);
  const ids=roleColumns(config);
  const fields=resolveWidgetFieldsUpdate(widget,tableResponse,sectionFields,ids.map(columnId=>({columnId})));
  if(isDeepStrictEqual(current.map(field=>field.columnId),ids))fields.reposition=[];
  for(const id of fields.removeFieldIds) {
    const row=native.get(id);
    if(!row||!removableField(row))throw new Error("Omitted chart field has protected local presentation or helper dependencies; resolve it explicitly first.");
  }
  const retainedFields=current.filter(field=>ids.includes(field.columnId)).map(field=>{
    const row=native.get(field.fieldId);
    if(!row)throw new Error("Native chart field identity is incomplete.");
    return {id:field.fieldId,fields:withoutPosition(row)};
  });
  const expectedOptions={...options,multiseries:config.splitColumnId!==undefined,isXAxisUndefined:false};
  const optionsJson=JSON.stringify(expectedOptions);
  if(optionsJson.length>16_384)throw new Error("Native chart options exceed the metadata bound.");
  const optionsChanged=!isDeepStrictEqual(options,expectedOptions);
  return {chartConfig:{xColumnId:config.xColumnId,seriesColumnIds:[...config.seriesColumnIds],
    ...(config.splitColumnId!==undefined?{splitColumnId:config.splitColumnId}:{}),
    ...(config.labelColumnId!==undefined?{labelColumnId:config.labelColumnId}:{})},
    fields,retainedFields,options:expectedOptions,optionsJson,optionsChanged,
    changed:optionsChanged||fields.add.length>0||fields.removeFieldIds.length>0||fields.reposition.length>0};
}

/** Compare exact native role plans without reimplementing chart semantics. */
export function planGuardedChartConfig(widget:ChartWidgetTarget,tables:unknown,sectionFields:unknown,
  desired:ChartConfigInput,expected?:ChartConfigInput) {
  const plan=resolveChartConfigUpdate(widget,tables,sectionFields,desired);
  if(expected!==undefined) {
    const current=existingWidgetFields(widget,tables,sectionFields);
    const options=chartOptions(widget);
    if(!widget.tableId||!PUBLIC_FORMULA_COLUMN_ID.test(widget.tableId)||!current||
      new Set(current.map(field=>field.parentPos)).size!==current.length||
      typeof options?.multiseries!=="boolean"||options.isXAxisUndefined!==false)
      throw Error("Guarded chart roles require complete public native role metadata and distinct field positions.");
    const prior=resolveChartConfigUpdate(widget,tables,sectionFields,expected);
    if(plan.changed&&prior.changed)
      throw Error("Native chart roles conflict with expected and desired state; reconcile first.");
  }
  return plan;
}

export function verifyChartFieldPreservation(widget:ChartWidgetTarget,sectionFields:unknown,
  plan:ReturnType<typeof resolveChartConfigUpdate>):boolean {
  const native=nativeFieldRows(widget,sectionFields);
  return plan.retainedFields.every(row=>{
    const current=native.get(row.id);
    return current!==undefined&&isDeepStrictEqual(withoutPosition(current),row.fields);
  });
}


export type ChartAppearanceInput=Partial<Record<"invertYAxis"|"logYAxis"|"stacked"|"lineMarkers"|"lineConnectGaps"|"showTotal",boolean|null|undefined>>&{
  orientation?:"h"|"v"|null|undefined;
  donutHoleSize?:number|null|undefined;
  textSize?:number|null|undefined;
};
type ChartAppearanceKey=keyof ChartAppearanceInput;
const AXIS_KEYS=["orientation","invertYAxis","logYAxis"] as const;
function appearanceKeys(widget:ChartWidgetTarget):readonly ChartAppearanceKey[] {
  switch(widget.chartType??"bar"){
    case "bar":return [...AXIS_KEYS,"stacked"];
    case "line":return [...AXIS_KEYS,"stacked","lineMarkers","lineConnectGaps"];
    case "area":case "scatter":return AXIS_KEYS;
    case "donut":return ["donutHoleSize","showTotal","textSize"];
    default:return [];
  }
}
function validAppearanceValue(key:ChartAppearanceKey,value:unknown):boolean {
  if(key==="orientation")return value==="h"||value==="v";
  if(key==="donutHoleSize")return typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=0.99;
  if(key==="textSize")return typeof value==="number"&&Number.isFinite(value)&&value>=1&&value<=96;
  return typeof value==="boolean";
}
/** Observe only applicable persisted display keys, independently of chart role support. */
export function normalizeChartAppearance(widget:ChartWidgetTarget) {
  if(widget.type!=="chart")return undefined;
  const options=supportedChartOptions(widget);
  if(!options)return {chartAppearanceNormalizationIncomplete:true as const};
  const chartAppearance:ChartAppearanceInput={};
  let incomplete=false;
  for(const key of appearanceKeys(widget)){
    if(!Object.hasOwn(options,key))continue;
    const value=options[key];
    if(validAppearanceValue(key,value))Object.assign(chartAppearance,{[key]:value});
    else incomplete=true;
  }
  return {chartAppearance,...(incomplete?{chartAppearanceNormalizationIncomplete:true as const}:{})};
}
export function resolveChartAppearanceUpdate(widget:ChartWidgetTarget,update:ChartAppearanceInput) {
  const options=supportedChartOptions(widget);
  const input=record(update),keys=appearanceKeys(widget);
  const entries=Object.entries(input??{}).filter(([,value])=>value!==undefined);
  if(!options||!entries.length)throw new Error("Native chart appearance requires supported chart options and a nonempty patch.");
  const next=structuredClone(options);
  for(const [key,value] of entries){
    if(!keys.includes(key as ChartAppearanceKey)||(value!==null&&!validAppearanceValue(key as ChartAppearanceKey,value)))
      throw new Error("Chart appearance key or value is not supported for the current chart type.");
    if(value===null)delete next[key];
    else next[key]=value;
  }
  const optionsJson=JSON.stringify(next);
  if(optionsJson.length>16_384)throw new Error("Native chart options exceed the metadata bound.");
  const changed=!isDeepStrictEqual(options,next);
  return {options:next,optionsJson,optionsChanged:changed,changed};
}
