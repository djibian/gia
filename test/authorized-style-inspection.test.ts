import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function harness(owner = true, allowed = true, opaque = false, drift = false, provenance:unknown=0) {
  const calls: string[] = [];
  const principal: Principal = {
    id: "style-test", transport: "mcp",
    grants: [{documentIds:["doc-1"],workspaceIds:[],capabilities:["doc:read"]}]
  };
  const inner = {
    maxReadRecords: 20,
    assertDocumentOwner: async (id: string) => {
      assert.equal(id, "doc-1");
      calls.push("owner");
      if (!owner) throw new Error("owner required");
    },
    queryRecords: async (id: string, table: string, options: unknown) => {
      assert.equal(id, "doc-1");
      assert.deepEqual(options, table==="Items"
        ? {filter:{id:[1,2]},limit:2,hidden:true,cellFormat:"typed"}
        : {hidden:true,limit:20});
      assert.deepEqual(calls.slice(0,2), ["doc:read","owner"]);
      calls.push(table);
      if (table === "_grist_Tables") return {records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:2,...(provenance==="missing"?{}:{summarySourceTable:provenance})}}]};
      if (table === "_grist_Tables_column") return {records:[
        {id:3,fields:{parentId:1,colId:"Name",rules:["L",4],
          widgetOptions:opaque
            ? '{"unrelated":"not-output","rulesOptions":[{"fontBold":true,"futureStyle":"private"}]}'
            : '{"unrelated":"not-output","rulesOptions":[{"fontBold":true}]}'}},
        {id:4,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Qty > 2"}},
        {id:5,fields:{parentId:1,colId:"gristHelper_RowConditionalRule",type:"Any",isFormula:true,formula:"$Qty < 0"}},
        {id:6,fields:{parentId:1,colId:"Plain",rules:null,widgetOptions:""}},
        {id:7,fields:{parentId:1,colId:"Broken",rules:"opaque",widgetOptions:""}}
      ]};
      if (table === "_grist_Views_section") return {records:[
        {id:2,fields:{tableRef:1,rules:["L",5],options:drift&&calls.filter(c=>c==="_grist_Views_section").length>1
          ?'{"rulesOptions":[{"fillColor":"#445566"}]}':'{"rulesOptions":[{"fillColor":"#112233"}]}'}},
        {id:8,fields:{tableRef:1,parentId:9}}
      ]};
      if (table === "_grist_Views_section_field") return {records:[
        {id:10,fields:{parentId:8,colRef:3,rules:null,widgetOptions:""}}
      ]};
      if (table==="Items") return {records:[{id:1,fields:{gristHelper_ConditionalRule:true,gristHelper_RowConditionalRule:false,Name:"private"}},{id:2,fields:{gristHelper_ConditionalRule:["E","private"],gristHelper_RowConditionalRule:true}}]};
      throw new Error("unexpected native read");
    }
  } as unknown as GristService;
  const auth = {
    assertDocumentAllowed: async (_p: Principal, id: string, capability: string) => {
      calls.push(capability);
      if (!allowed) throw new Error("grant denied");
      return id;
    }
  } as unknown as AuthorizationService;
  const audit = {nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  return {calls,service:new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter)};
}

test("Native style inspection requires document read grant and owner before helper metadata", async () => {
  const denied = harness(true,false);
  await assert.rejects(()=>denied.service.inspectStyleRules("doc-1","Items","Name"),/grant denied/);
  assert.deepEqual(denied.calls,["doc:read"]);
  const editor = harness(false);
  await assert.rejects(()=>editor.service.inspectStyleRules("doc-1","Items"),/owner required/);
  assert.deepEqual(editor.calls,["doc:read","owner"]);
  const metadata = harness();
  await assert.rejects(()=>metadata.service.inspectStyleRules("doc-1","_grist_Tables"),/metadata tables are internal/);
  assert.deepEqual(metadata.calls,["doc:read"]);
});

test("Native style inspection returns only the selected ordered ordinary formula/style pairs", async () => {
  const col = harness();
  assert.deepEqual(await col.service.inspectStyleRules("doc-1","Items","Name"),{
    documentId:"doc-1",tableId:"Items",columnId:"Name",scope:"column",
    rules:[{conditionFormula:"$Qty > 2",style:{fontBold:true}}],persistedStyleVerified:true
  });
  assert.equal(col.calls.includes("_grist_Views_section"),false);
  const row = harness();
  assert.deepEqual(await row.service.inspectStyleRules("doc-1","Items"),{
    documentId:"doc-1",tableId:"Items",scope:"raw_row",
    rules:[{conditionFormula:"$Qty < 0",style:{fillColor:"#112233"}}],persistedStyleVerified:true
  });
  assert.equal(row.calls.includes("_grist_Views_section"),true);
});


test("Style inspection preserves recognizable portions of a protected rule", async () => {
  const {service} = harness(true,true,true);
  const observed = await service.inspectStyleRules("doc-1","Items","Name");
  assert.deepEqual(observed,{
    documentId:"doc-1",tableId:"Items",columnId:"Name",scope:"column",
    rules:[{conditionFormula:"$Qty > 2",style:{fontBold:true},status:"protected"}],
    persistedStyleVerified:false,status:"incomplete",ruleCount:1
  });
  assert(!JSON.stringify(observed).includes("private"));
});

test("Widget-field style inspection distinguishes local state and inherited column rules", async () => {
  const {service} = harness();
  assert.deepEqual(await service.inspectStyleRules("doc-1","Items","Name",8),{
    documentId:"doc-1",tableId:"Items",columnId:"Name",widgetId:8,scope:"field",
    rules:[],persistedStyleVerified:true,source:"column",
    inherited:{rules:[{conditionFormula:"$Qty > 2",style:{fontBold:true}}],persistedStyleVerified:true}
  });
  await assert.rejects(()=>service.inspectStyleRules("doc-1","Items","Name",999),/identity/);
});


test("Native style calculation exposes only classified current-credential helper values",async()=>{
  const editor=harness(false);
  await assert.rejects(()=>editor.service.inspectStyleRules("doc-1","Items","Name",undefined,false,[1,2]),/owner required/);
  assert.deepEqual(editor.calls,["doc:read","owner"]);
  const {service,calls}=harness();
  const result=await service.inspectStyleRules("doc-1","Items","Name",undefined,false,[1,2]);
  assert.deepEqual((result as {calculation:unknown}).calculation,{
    channel:"native_rest_api",identity:"current_grist_credential",renderingQualified:false,
    source:"column",recordIds:[1,2],status:"observed",
    rows:[{recordId:1,observation:"returned",results:["true"]},
      {recordId:2,observation:"returned",results:["error"]}]
  });
  assert(!JSON.stringify(result).includes("private"));
  assert.equal(calls.filter(call=>call==="Items").length,1);
});

test("style owner sets reuse one acquisition and native row read with exact independent projections",async()=>{
  const targets=[{columnId:"Name",widgetId:8},{},{columnId:"Name"},{columnId:"Plain"},{columnId:"Broken"}];
  const grouped=harness(true,true,true);
  const control=harness(true,true,true);
  const result=await grouped.service.inspectStyleRuleSet("doc-1","Items",targets,true,[1,2]) as {
    documentId:string;tableId:string;observations:Array<{calculation:{status:string}}>
  };
  const observations=[];
  for(const {columnId,widgetId} of targets){
    const {documentId,tableId,...observation}=await control.service.inspectStyleRules("doc-1","Items",columnId,widgetId,true,[1,2]) as Record<string,unknown>;
    observations.push(observation);
  }
  assert.deepEqual(result,{documentId:"doc-1",tableId:"Items",observations});
  assert.deepEqual(result.observations.map(o=>o.calculation.status),["observed","observed","observed","no_rules","unsupported"]);
  assert.deepEqual(grouped.calls.slice(0,2),["doc:read","owner"]);
  assert.equal(grouped.calls.filter(c=>c==="Items").length,1);
  for(const table of ["_grist_Tables","_grist_Tables_column","_grist_Views_section","_grist_Views_section_field"])
    assert.equal(grouped.calls.filter(c=>c===table).length,2);
  assert.doesNotMatch(JSON.stringify(result),/gristHelper_|private|not-output/);
  const metadataOnly=harness();
  await metadataOnly.service.inspectStyleRuleSet("doc-1","Items",[{columnId:"Name"},{columnId:"Plain"}]);
  assert.deepEqual(metadataOnly.calls,["doc:read","owner","_grist_Tables","_grist_Tables_column"]);
  const noEligible=harness();
  const unsupported=await noEligible.service.inspectStyleRuleSet("doc-1","Items",[{columnId:"Plain"},{columnId:"Broken"}],false,[1,2]) as typeof result;
  assert.deepEqual(unsupported.observations.map(o=>o.calculation.status),["no_rules","unsupported"]);
  assert.deepEqual(noEligible.calls,["doc:read","owner","_grist_Tables","_grist_Tables_column"]);
  const stale=harness(true,true,false,true);
  const drifted=await stale.service.inspectStyleRuleSet("doc-1","Items",targets,false,[1,2]) as typeof result;
  assert.deepEqual(drifted.observations.map(o=>o.calculation.status),["unknown","unknown","unknown","no_rules","unsupported"]);
  assert.ok(drifted.observations.every(o=>!("rows" in o.calculation)));
});

test("style owner sets refuse invalid selectors and preserve the existing read/Owner gate",async()=>{
  const targets=[{}, {columnId:"Name"}];
  const denied=harness(true,false);
  await assert.rejects(denied.service.inspectStyleRuleSet("doc-1","Items",targets),/grant denied/);
  assert.deepEqual(denied.calls,["doc:read"]);
  const editor=harness(false);
  await assert.rejects(editor.service.inspectStyleRuleSet("doc-1","Items",targets),/owner required/);
  assert.deepEqual(editor.calls,["doc:read","owner"]);
  for(const invalid of [[],[{}],[{},{}],Array(9).fill({}),[{}, {widgetId:8}],
    [{columnId:"gristHelper_Private"},{}],[{columnId:"Name",widgetId:0},{}],
    [{columnId:"Name",helperRef:1},{}]]){
    const bad=harness();
    await assert.rejects(bad.service.inspectStyleRuleSet("doc-1","Items",invalid as never),/distinct public/);
    assert.deepEqual(bad.calls,[]);
  }
  const missing=harness();
  await assert.rejects(missing.service.inspectStyleRuleSet("doc-1","Items",[{columnId:"Name"},{columnId:"Missing"}],false,[1,2]),/identity/);
  assert.equal(missing.calls.includes("Items"),false);
});

test("grouped style inspection requires verified ordinary-table provenance without changing legacy scope",async()=>{
  for(const provenance of [1,null,["C"],"0","missing"]){
    const grouped=harness(true,true,false,false,provenance);
    await assert.rejects(grouped.service.inspectStyleRuleSet("doc-1","Items",[{columnId:"Name"},{}],false,[1,2]),
      /verified ordinary table/);
    assert(!grouped.calls.includes("Items"));
    const legacy=harness(true,true,false,false,provenance);
    const result=await legacy.service.inspectStyleRules("doc-1","Items","Name") as {scope:string};
    assert.equal(result.scope,"column");
  }
});
