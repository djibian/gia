import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function harness(owner = true, allowed = true, opaque = false) {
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
      if (table === "_grist_Tables") return {records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:2}}]};
      if (table === "_grist_Tables_column") return {records:[
        {id:3,fields:{parentId:1,colId:"Name",rules:["L",4],
          widgetOptions:opaque
            ? '{"unrelated":"not-output","rulesOptions":[{"fontBold":true,"futureStyle":"private"}]}'
            : '{"unrelated":"not-output","rulesOptions":[{"fontBold":true}]}'}},
        {id:4,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Qty > 2"}},
        {id:5,fields:{parentId:1,colId:"gristHelper_RowConditionalRule",type:"Any",isFormula:true,formula:"$Qty < 0"}}
      ]};
      if (table === "_grist_Views_section") return {records:[
        {id:2,fields:{tableRef:1,rules:["L",5],options:'{"rulesOptions":[{"fillColor":"#112233"}]}'}},
        {id:8,fields:{tableRef:1,parentId:9}}
      ]};
      if (table === "_grist_Views_section_field") return {records:[
        {id:10,fields:{parentId:8,colRef:3,rules:null,widgetOptions:""}}
      ]};
      if (table==="Items") return {records:[{id:1,fields:{gristHelper_ConditionalRule:true,Name:"private"}},{id:2,fields:{gristHelper_ConditionalRule:["E","private"]}}]};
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
