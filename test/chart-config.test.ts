import assert from "node:assert/strict";
import test from "node:test";
import { normalizeChartConfig,resolveChartConfigUpdate,verifyChartFieldPreservation } from "../src/grist/chartConfig.js";

const widget={id:7,tableRef:1,tableId:"Items",type:"chart",chartType:"bar",options:{stacked:true,opaque:{keep:true}}};
const tables={tables:[{id:"Items",fields:{tableRef:1},columns:[
  {id:"Category",fields:{colRef:11,type:"Text"}},
  {id:"Group",fields:{colRef:12,type:"Choice"}},
  {id:"Amount",fields:{colRef:13,type:"Numeric"}},
  {id:"Second",fields:{colRef:14,type:"Int"}}
]}]};
const field=(id:number,colRef:number,parentPos:number)=>({id,fields:{parentId:7,colRef,parentPos,width:100,
  widgetOptions:"",rules:null,displayCol:0,visibleCol:0}});
const fields={records:[field(31,11,1),field(32,13,2),field(33,14,3)]};
const baseConfig={xColumnId:"Category",seriesColumnIds:["Amount","Second"]};
test("chart roles compose existing ordered fields and preserve unrelated options and field identity",()=>{
  assert.deepEqual(normalizeChartConfig(widget,tables,fields),{chartConfig:baseConfig});
  const config={...baseConfig,splitColumnId:"Group"};
  const plan=resolveChartConfigUpdate(widget,tables,fields,config);
  assert.deepEqual(plan.options,{...widget.options,multiseries:true,isXAxisUndefined:false});
  assert.deepEqual(plan.fields.expected.map(field=>field.columnId),["Group","Category","Amount","Second"]);
  assert.deepEqual(plan.fields.add,[{columnRef:12,parentPos:1,width:0}]);
  assert.deepEqual(plan.fields.removeFieldIds,[]);
  const after={records:[field(31,11,2),field(32,13,3),field(33,14,4),{...field(34,12,1),fields:{...field(34,12,1).fields,width:0}}]};
  const updated={...widget,options:plan.options};
  assert.deepEqual(normalizeChartConfig(updated,tables,after),{chartConfig:config});
  assert(verifyChartFieldPreservation(updated,after,plan));
  assert.equal(resolveChartConfigUpdate(updated,tables,after,config).changed,false);
  after.records[0]!.fields.widgetOptions='{"alignment":"left"}';
  assert(!verifyChartFieldPreservation(updated,after,plan));
});
test("chart role mapping protects error bars, incompatible types and discarded local helpers",()=>{
  const desired={xColumnId:"Category",seriesColumnIds:["Amount"]};
  assert.throws(()=>resolveChartConfigUpdate({...widget,options:{errorBars:"symmetric"}},tables,fields,desired),/error bars/);
  assert.throws(()=>resolveChartConfigUpdate(widget,tables,fields,{...desired,seriesColumnIds:["Group"]}),/compatible types/);
  assert.throws(()=>resolveChartConfigUpdate(widget,tables,fields,{...desired,splitColumnId:"Category"}),/distinct/);
  const protectedFields=structuredClone(fields);
  protectedFields.records[2]!.fields.widgetOptions='{"opaque":true}';
  assert.throws(()=>resolveChartConfigUpdate(widget,tables,protectedFields,desired),/protected local/);
  assert.deepEqual(normalizeChartConfig({...widget,options:{isXAxisUndefined:true}},tables,fields),{chartConfigNormalizationIncomplete:true});
  assert.deepEqual(normalizeChartConfig({...widget,chartType:"pie"},tables,fields),{chartConfigNormalizationIncomplete:true});
});
