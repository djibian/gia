import assert from "node:assert/strict";
import test from "node:test";
import { GristApiError } from "../src/grist/client.js";
import { observeNativeCalculation } from "../src/grist/nativeCalculation.js";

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
