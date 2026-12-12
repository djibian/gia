import assert from "node:assert/strict";
import test from "node:test";
import { normalizeChartConfig,resolveChartConfigUpdate,planGuardedChartConfig,verifyChartFieldPreservation,normalizeChartAppearance,resolveChartAppearanceUpdate,type ChartAppearanceInput } from "../src/grist/chartConfig.js";

import { planGuardedPresentation } from "../src/grist/presentationOptions.js";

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


test("area, pie, donut and scatter reuse ordered roles with distinct native cardinalities",()=>{
  const area={...widget,chartType:"area"};
  assert.deepEqual(normalizeChartConfig(area,tables,fields),{chartConfig:baseConfig});
  const pie={...widget,chartType:"pie"};
  const count={xColumnId:"Category",seriesColumnIds:[]};
  const weighted={xColumnId:"Category",seriesColumnIds:["Amount"]};
  assert.deepEqual(resolveChartConfigUpdate(pie,tables,fields,count).fields.removeFieldIds,[32,33]);
  assert.deepEqual(normalizeChartConfig(pie,tables,{records:[fields.records[0]]}),{chartConfig:count});
  assert.deepEqual(resolveChartConfigUpdate({...pie,chartType:"donut"},tables,fields,weighted).fields.removeFieldIds,[33]);
  assert.throws(()=>resolveChartConfigUpdate(pie,tables,fields,baseConfig),/supported chart roles/);
  assert.throws(()=>resolveChartConfigUpdate(pie,tables,fields,{...weighted,splitColumnId:"Group"}),/supported chart roles/);
  assert.throws(()=>resolveChartConfigUpdate(area,tables,fields,count),/supported chart roles/);
  const scatter={...widget,chartType:"scatter"};
  const points={labelColumnId:"Category",xColumnId:"Amount",seriesColumnIds:["Second"]};
  assert.deepEqual(normalizeChartConfig(scatter,tables,fields),{chartConfig:points});
  assert.deepEqual(resolveChartConfigUpdate(scatter,tables,fields,points).fields.expected.map(field=>field.columnId),["Category","Amount","Second"]);
  assert.throws(()=>resolveChartConfigUpdate(scatter,tables,fields,baseConfig),/supported chart roles/);
  assert.throws(()=>resolveChartConfigUpdate(scatter,tables,fields,{...points,xColumnId:"Group"}),/compatible types/);
  assert.throws(()=>resolveChartConfigUpdate(scatter,tables,fields,{...points,splitColumnId:"Group"}),/supported chart roles/);
  assert.throws(()=>resolveChartConfigUpdate(area,tables,fields,points),/supported chart roles/);
  assert.deepEqual(normalizeChartConfig({...widget,chartType:"kaplan_meier"},tables,fields),{chartConfigNormalizationIncomplete:true});
});


test("chart appearance patches independently of unsupported roles and preserves opaque options",()=>{
  const target={...widget,options:{errorBars:"symmetric",multiseries:true,opaque:{keep:true},
    stacked:true,orientation:"v",logYAxis:"invalid",lineMarkers:true}};
  assert.deepEqual(normalizeChartAppearance(target),{chartAppearance:{orientation:"v",stacked:true},chartAppearanceNormalizationIncomplete:true});
  assert.deepEqual(normalizeChartConfig(target,tables,fields),{chartConfigNormalizationIncomplete:true});
  const patch={orientation:"h" as const,stacked:false,logYAxis:null};
  const plan=resolveChartAppearanceUpdate(target,patch);
  assert.deepEqual(plan.options,{errorBars:"symmetric",multiseries:true,opaque:{keep:true},stacked:false,orientation:"h",lineMarkers:true});
  assert.equal(resolveChartAppearanceUpdate({...target,options:plan.options},patch).changed,false);
  assert.throws(()=>resolveChartAppearanceUpdate(target,{lineMarkers:true}),/current chart type/);
  assert.throws(()=>resolveChartAppearanceUpdate(target,{orientation:"x" as never}),/current chart type/);
  assert.throws(()=>resolveChartAppearanceUpdate({...target,chartType:"kaplan_meier"},{invertYAxis:true}),/supported chart options/);
  assert.throws(()=>resolveChartAppearanceUpdate({...target,options:"malformed"},{stacked:true}),/supported chart options/);
  const donut={...widget,chartType:"donut"};
  assert.deepEqual(resolveChartAppearanceUpdate(donut,{donutHoleSize:0.4,showTotal:true,textSize:24}).options,
    {...widget.options,donutHoleSize:0.4,showTotal:true,textSize:24});
  assert.throws(()=>resolveChartAppearanceUpdate(donut,{donutHoleSize:1}),/current chart type/);
  assert.throws(()=>resolveChartAppearanceUpdate(donut,{textSize:97}),/current chart type/);
});

test("guarded chart appearance matches exact persisted selected options without default inference",()=>{
  const target={...widget,options:{orientation:"v",stacked:true,opaque:{keep:true},errorBars:"symmetric"}};
  const desired:ChartAppearanceInput={orientation:"h",stacked:false},expected:ChartAppearanceInput={orientation:"v",stacked:true};
  const plan=planGuardedPresentation(target,desired,expected,resolveChartAppearanceUpdate,"chart appearance");
  assert.deepEqual(plan.options,{...target.options,...desired});
  assert.equal(planGuardedPresentation({...target,options:plan.options},desired,expected,resolveChartAppearanceUpdate,"chart appearance").changed,false);
  assert.throws(()=>planGuardedPresentation(target,desired,{orientation:"v",stacked:false},resolveChartAppearanceUpdate,"chart appearance"),/differs from expected and desired/);
  assert.throws(()=>planGuardedPresentation(target,desired,{orientation:"v"},resolveChartAppearanceUpdate,"chart appearance"),/exactly match/);
  assert.throws(()=>planGuardedPresentation({...target,options:plan.options},desired,{orientation:"bad" as never,stacked:true},resolveChartAppearanceUpdate,"chart appearance"),/current chart type/);
  const empty={...target,options:{opaque:true}};
  assert.throws(()=>planGuardedPresentation(empty,{stacked:true},{stacked:false},resolveChartAppearanceUpdate,"chart appearance"),/differs from expected and desired/);
  assert.equal(planGuardedPresentation(empty,{stacked:true} as ChartAppearanceInput,{stacked:null},resolveChartAppearanceUpdate,"chart appearance").changed,true);
  assert.equal(planGuardedPresentation(empty,{stacked:null} as ChartAppearanceInput,{stacked:true},resolveChartAppearanceUpdate,"chart appearance").changed,false);
});

test("guarded chart roles compare complete native plans with explicit flags and protected ownership",()=>{
  const target={...widget,options:{...widget.options,multiseries:false,isXAxisUndefined:false}};
  const desired={...baseConfig,seriesColumnIds:["Second","Amount"]};
  const third={xColumnId:"Category",seriesColumnIds:["Amount"]};
  const plan=planGuardedChartConfig(target,tables,fields,desired,baseConfig);
  assert.equal(plan.changed,true);
  assert.equal(plan.fields.reposition.length,2);
  assert.throws(()=>planGuardedChartConfig(target,tables,fields,desired,third),/conflict/);
  const reordered={records:[field(31,11,1),field(32,13,3),field(33,14,2)]};
  assert.equal(planGuardedChartConfig(target,tables,reordered,desired,baseConfig).changed,false);
  assert.throws(()=>planGuardedChartConfig(target,tables,reordered,desired,{...third,seriesColumnIds:["Group"]}),/compatible types/);
  const protectedRows=structuredClone(reordered);
  protectedRows.records[2]!.fields.widgetOptions='{"protected":true}';
  assert.throws(()=>planGuardedChartConfig(target,tables,protectedRows,desired,third),/protected local/);
  assert.throws(()=>planGuardedChartConfig(widget,tables,fields,desired,baseConfig),/complete public native role metadata/);
  const ambiguous={records:[field(31,11,1),field(32,13,2),field(33,14,2)]};
  assert.throws(()=>planGuardedChartConfig(target,tables,ambiguous,desired,baseConfig),/distinct field positions/);
});
