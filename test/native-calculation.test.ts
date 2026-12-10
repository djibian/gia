import assert from "node:assert/strict";
import test from "node:test";
import { GristApiError } from "../src/grist/client.js";
import { observeNativeCalculation, validCalculationExpectations } from "../src/grist/nativeCalculation.js";

test("shared native calculation rejects unexpected, duplicate and drifting observations", async () => {
  const before = {columns:[{id:"Total"}]};
  const rows = {records:[{id:1,fields:{Total:["E","secret"],Other:"secret"}},
    {id:2,fields:{Total:["C"]}}]};
  const read = async()=>before;
  const observed = await observeNativeCalculation(async()=>rows,read,before,[1,2,3],["Total"]);
  assert.deepEqual(observed,{status:"observed",rows:[
    {recordId:1,observation:"returned",results:["error"]},
    {recordId:2,observation:"returned",results:["censored"]},
    {recordId:3,observation:"not_returned"}]});
  assert(!JSON.stringify(observed).includes("secret"));
  assert.deepEqual(await observeNativeCalculation(async()=>rows,async()=>({}),before,[1,2],["Total"]),{status:"unknown"});
  assert.deepEqual(await observeNativeCalculation(async()=>rows,read,before,[1],["Total"]),{status:"unknown"});
  assert.deepEqual(await observeNativeCalculation(async()=>({records:[rows.records[0],rows.records[0]]}),read,before,[1,2],["Total"]),{status:"unknown"});
  assert.deepEqual(await observeNativeCalculation(async()=>{throw new GristApiError("secret",403)},read,before,[1],["Total"]),{status:"http_403"});
});

test("sparse scalar expectations use one native read, distinguish exact mismatch and redact unqualified cells",async()=>{
  const before={columns:[{id:"A"},{id:"B"}]};
  const rows={records:[{id:1,fields:{A:42,B:"42",C:true,D:null,E:["E","secret"],F:["C"],G:["L","secret"],H:"secret"}},
    {id:2,fields:{A:false,B:0,C:"x".repeat(4097),D:undefined,E:Infinity,F:-0}}]};
  const ids=[1,2,3],columns=["A","B","C","D","E","F","G"];
  const expectations=[
    {recordId:1,columnId:"A",expected:42},
    {recordId:1,columnId:"B",expected:42},
    {recordId:1,columnId:"C",expected:true},
    {recordId:1,columnId:"D",expected:null},
    {recordId:1,columnId:"E",expected:"secret"},
    {recordId:1,columnId:"F",expected:null},
    {recordId:1,columnId:"G",expected:"secret"},
    {recordId:1,columnId:"H",expected:"secret"},
    {recordId:2,columnId:"A",expected:false},
    {recordId:2,columnId:"B",expected:"0"},
    {recordId:2,columnId:"C",expected:"x"},
    {recordId:2,columnId:"D",expected:null},
    {recordId:2,columnId:"E",expected:0},
    {recordId:2,columnId:"F",expected:0},
    {recordId:3,columnId:"A",expected:42}
  ];
  const selected=[...columns,"H"];
  assert(validCalculationExpectations(expectations,ids,selected));
  let reads=0;
  const observed=await observeNativeCalculation(async()=>{reads++;return rows;},async()=>before,before,ids,columns,expectations);
  assert.equal(reads,1);
  assert.equal(observed.status,"observed");
  if(observed.status!=="observed")throw Error("Expected observed calculation");
  assert.deepEqual(observed.expectations,expectations.map(({recordId,columnId},i)=>({
    recordId,columnId,result:["match","mismatch","match","match","not_qualified","not_qualified","not_qualified",
      "not_qualified","match","mismatch","not_qualified","not_qualified","not_qualified","not_qualified","not_qualified"][i]
  })));
  assert(!JSON.stringify(observed).includes("secret"));
  assert.deepEqual(await observeNativeCalculation(async()=>rows,async()=>({}),before,ids,columns,expectations),{status:"unknown"});
  assert.deepEqual(await observeNativeCalculation(async()=>{throw new GristApiError("secret",403)},async()=>before,before,ids,columns,expectations),{status:"http_403"});
  for(const invalid of [[],[expectations[0],expectations[0]],
    [{recordId:4,columnId:"A",expected:42}],[{recordId:1,columnId:"X",expected:42}],
    [{recordId:1,columnId:"A",expected:["C"]}],[{recordId:1,columnId:"A",expected:-0}],
    [{recordId:1,columnId:"A",expected:NaN}],[{recordId:1,columnId:"A",expected:"x".repeat(4097)}],
    [{recordId:1,columnId:"A",expected:42,extra:true}]]){
    assert(!validCalculationExpectations(invalid,ids,selected));
  }
  assert(!validCalculationExpectations(expectations,undefined,selected));
});
