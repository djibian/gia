import assert from "node:assert/strict";
import test from "node:test";
import { inspectColumnDependencies } from "../src/grist/schemaDependencies.js";

const col=(id:string,colRef:number,fields:Record<string,unknown>={})=>({id,fields:{
  colRef,type:"Text",isFormula:false,formula:"",visibleCol:0,reverseCol:0,summarySourceCol:0,...fields}});
const table=(id:string,tableRef:number,columns:ReturnType<typeof col>[],summarySourceTable=0)=>({
  id,fields:{tableRef,summarySourceTable,onDemand:false},columns});
const source=table("Items",1,[col("Name",10),col("Parent",11,{type:"Ref:Parents",reverseCol:21}),
  col("Trigger",12,{formula:"$Name",recalcWhen:0,recalcDeps:["L",10]})]);
const peer=table("Parents",2,[col("Children",21,{type:"RefList:Items",reverseCol:11,visibleCol:10})]);
const summary=table("Items_summary_Name",3,[col("Name",30,{summarySourceCol:10})],1);
const visible={tables:[source,peer,summary]};
const native={records:visible.tables.flatMap(t=>t.columns.map(c=>({id:c.fields.colRef,fields:{
  parentId:t.fields.tableRef,colId:c.id,summarySourceCol:c.fields.summarySourceCol
}})))};

test("incoming direct dependencies combine only public native evidence",()=>{
  const result=inspectColumnDependencies(visible,native,5000,"Items","Name");
  assert.deepEqual(result.referenceDisplay,{references:[{tableId:"Parents",columnId:"Children"}],incomplete:false,truncated:false});
  assert.deepEqual(result.triggerRecalculation,{references:[{tableId:"Items",columnId:"Trigger"}],incomplete:false,truncated:false});
  assert.deepEqual(result.summaryGrouping,{references:[{tableId:"Items_summary_Name"}],incomplete:false,truncated:false});
  assert.equal(result.completeDependencyGraph,false);
  assert.equal(result.mutationImpactQualified,false);
  assert.deepEqual(inspectColumnDependencies(visible,native,5000,"Items","Parent").reciprocalReference.references,
    [{tableId:"Parents",columnId:"Children"}]);
  assert.equal(JSON.stringify(result).includes("colRef"),false);
  assert.equal(JSON.stringify(result).includes("$Name"),false);
});
test("unavailable grouping and malformed trigger evidence do not erase independent references",()=>{
  const malformed=structuredClone(visible);
  Object.assign(malformed.tables[0]!.columns[2]!.fields,{recalcDeps:["L",999]});
  const result=inspectColumnDependencies(malformed,undefined,5000,"Items","Name");
  assert.equal(result.summaryGrouping.incomplete,true);
  assert.equal(result.triggerRecalculation.incomplete,true);
  assert.equal(result.referenceDisplay.references.length,1);
  assert.throws(()=>inspectColumnDependencies(visible,native,5000,"Items","gristHelper_Private"));
  assert.throws(()=>inspectColumnDependencies({tables:[source,source]},native,5000,"Items","Name"));
});
test("incoming display identities are bounded and private references remain unreported",()=>{
  const references=table("Many",4,Array.from({length:101},(_,i)=>col("Ref"+String(i).padStart(3,"0"),100+i,
    {type:"Ref:Items",visibleCol:10})).concat(col("gristHelper_Private",300,{type:"Ref:Items",visibleCol:10})));
  const result=inspectColumnDependencies({tables:[source,references]},undefined,5000,"Items","Name");
  assert.equal(result.referenceDisplay.references.length,100);
  assert.equal(result.referenceDisplay.truncated,true);
  assert.equal(result.referenceDisplay.incomplete,true);
  assert.equal(JSON.stringify(result).includes("gristHelper"),false);
});
