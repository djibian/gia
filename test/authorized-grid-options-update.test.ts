import assert from "node:assert/strict";
import test from "node:test";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";
import { GristApiError, GristTransportError } from "../src/grist/client.js";
import { errorResult } from "../src/mcp/results.js";

function harness(applyWrite = true, changeFieldsOnWrite = false,
  fault: {writeError?: Error; failReadAt?: number; denyGrant?: boolean} = {}) {
  let reads=0;
  let reordered=false;
  let options: Record<string, unknown> = {
    verticalGridlines: true,
    horizontalGridlines: true,
    zebraStripes: false,
    unrelated: { keep: [1, 2, 3] }
  };
  const writes: unknown[] = [];

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    listTables: async () => ({
      tables: [{ id: "People", fields: { tableRef: 2 }, columns:["A","B","C"].map((id,i)=>({id,fields:{colRef:11+i}})) }]
    }),
    queryRecords: async (_documentId: string, tableId: string) => {
      if (tableId === "_grist_Pages") {
        if (++reads===fault.failReadAt) throw new Error("private native grid diagnostic");
        return { records: [{ id: 12, fields: { viewRef: 7, indentation: 0, pagePos: 1 } }] };
      }
      if (tableId === "_grist_Views") {
        return { records: [{ id: 7, fields: { name: "Page", type: "empty", layoutSpec: "" } }] };
      }
      if(tableId==="_grist_Views_section_field"){
        return {records:[1,2,3].map((pos,i)=>({id:31+i,fields:{parentId:21,colRef:11+i,
          parentPos:reordered?4-pos:pos,width:100}}))};
      }
      if (tableId === "_grist_Views_section") {
        return {
          records: [{
            id: 21,
            fields: {
              parentId: 7,
              tableRef: 2,
              parentKey: "record",
              title: "People",
              description: "",
              chartType: "",
              options: JSON.stringify(options),
              layoutSpec: "",
              sortColRefs: "[]",
              linkSrcSectionRef: 0,
              linkSrcColRef: 0,
              linkTargetColRef: 0
            }
          }]
        };
      }
      return { records: [] };
    }
  } as unknown as GristService;

  const authorization = {
    assertDocumentAllowed: async (_principal: Principal, documentId: string, capability: string) => {
      if (fault.denyGrant) {
        assert.equal(capability,"doc.schema:write");
        throw new Error("Missing schema-write grant.");
      }
      return documentId;
    }
  } as unknown as AuthorizationService;
  const audit = {
    nextRequestId: () => "request-grid-options",
    record: () => undefined
  } as unknown as AuditLogger;
  const principal: Principal = {
    id: "test-client",
    transport: "mcp",
    grants: [{
      documentIds: ["doc-1"],
      workspaceIds: [],
      capabilities: ["doc.schema:write"]
    }]
  };
  const previewAdapter = new GristUiActionsAdapter({
    applyUserActions: async () => { throw new Error("Preview dispatched a native write."); }
  });
  const uiActions = {
    previewPageWidgetUpdate: previewAdapter.previewPageWidgetUpdate.bind(previewAdapter),
    updatePageWidget: async (
      documentId: string,
      widgetId: number,
      update: { optionsJson?: string }
    ) => {
      writes.push({ documentId, widgetId, update });
      if(fault.writeError)throw fault.writeError;
      if(changeFieldsOnWrite)reordered=true;
      if (applyWrite && update.optionsJson !== undefined) {
        options = JSON.parse(update.optionsJson) as Record<string, unknown>;
      }
      return true;
    }
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(inner, authorization, audit, principal, uiActions),
    writes,
    currentOptions: () => options,
    getReads: () => reads
  };
}

test("authorized grid update preserves unrelated options and returns normalized effective state", async () => {
  const { service, writes, currentOptions } = harness();

  const result = await service.updatePageWidget("doc-1", 7, 21, {
    gridOptions: {
      verticalGridlines: false,
      zebraStripes: true,
      rowNumbers: "rowId"
    }
  }) as {
    widget: {
      options: unknown;
      gridOptions?: unknown;
      gridOptionsNormalizationIncomplete?: boolean;
    };
  };

  assert.equal(writes.length, 1);
  const written = writes[0] as {
    documentId: string;
    widgetId: number;
    update: { optionsJson: string };
  };
  assert.equal(written.documentId, "doc-1");
  assert.equal(written.widgetId, 21);
  assert.deepEqual(JSON.parse(written.update.optionsJson), {
    verticalGridlines: false,
    horizontalGridlines: true,
    zebraStripes: true,
    rowNumbers: "rowId",
    unrelated: { keep: [1, 2, 3] }
  });
  assert.deepEqual(currentOptions(), JSON.parse(written.update.optionsJson));
  assert.deepEqual(result.widget.options, {
    verticalGridlines: false,
    horizontalGridlines: true,
    zebraStripes: true,
    rowNumbers: "rowId"
  });
  assert.deepEqual(result.widget.gridOptions, {
    verticalGridlines: false,
    horizontalGridlines: true,
    zebraStripes: true,
    rowNumbers: "rowId"
  });
  assert.equal(result.widget.gridOptionsNormalizationIncomplete, undefined);
});

test("grid option post-write divergence is a non-retryable verification failure", async () => {
  const { service } = harness(false);

  await assert.rejects(
    () => service.updatePageWidget("doc-1", 7, 21, {
      gridOptions: { rowNumbers: "hidden" }
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "UiWriteVerificationError");
      const result=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(result.effectState,"APPLIED");
      assert.equal(result.postconditionVerified,false);
      assert.equal(result.retryWholeOperation,false);
      assert.match(error.message, /did not preserve the exact expected options/);
      assert.match(error.message, /do not retry the whole operation blindly/i);
      return true;
    }
  );
});

test("authorized frozen-prefix update verifies readback and replay without writing fields",async()=>{
  const {service,writes,currentOptions}=harness();
  const update={gridOptions:{frozenColumnIds:["A","B"]}};
  const first=await service.updatePageWidget("doc-1",7,21,update) as
    {changed:boolean;persistedFrozenColumnsVerified:boolean;widget:{frozenColumns:unknown}};
  assert(first.changed&&first.persistedFrozenColumnsVerified);
  assert.deepEqual(first.widget.frozenColumns,{status:"observed",columnIds:["A","B"],clamped:false});
  assert.equal(currentOptions().numFrozen,2);
  assert.equal(writes.length,1);
  const replay=await service.updatePageWidget("doc-1",7,21,update) as {changed:boolean};
  assert.equal(replay.changed,false);
  assert.equal(writes.length,1);
  await assert.rejects(()=>service.updatePageWidget("doc-1",7,21,{gridOptions:{frozenColumnIds:["B"]}}));
  await assert.rejects(()=>service.updatePageWidget("doc-1",7,21,{...update,visibleFields:[{columnId:"C"}]}));
  assert.equal(writes.length,1);
  await service.updatePageWidget("doc-1",7,21,{gridOptions:{frozenColumnIds:[]}});
  assert.equal(currentOptions().numFrozen,0);
  assert.equal(writes.length,2);
});

test("frozen-prefix update refuses uncertain field preservation",async()=>{
  const {service}=harness(true,true);
  await assert.rejects(()=>service.updatePageWidget("doc-1",7,21,{gridOptions:{frozenColumnIds:["A"]}}),
    (error:unknown)=>error instanceof Error&&error.name==="UiWriteVerificationError");
});

test("verified grid row height uses shared replay and field preservation",async()=>{
  const {service,writes,currentOptions}=harness();
  const update={gridOptions:{rowHeight:{mode:"uniform" as const,lines:3}}};
  const first=await service.updatePageWidget("doc-1",7,21,update) as
    {changed:boolean;persistedRowHeightVerified:boolean;widget:{gridRowHeight:unknown}};
  assert(first.changed&&first.persistedRowHeightVerified);
  assert.deepEqual(first.widget.gridRowHeight,{status:"observed",mode:"uniform",lines:3});
  assert.equal(currentOptions().rowHeight,3);
  assert.equal(currentOptions().rowHeightUniform,true);
  assert.equal((await service.updatePageWidget("doc-1",7,21,update) as {changed:boolean}).changed,false);
  assert.equal(writes.length,1);
  await assert.rejects(()=>service.updatePageWidget("doc-1",7,21,{...update,visibleFields:[{columnId:"C"}]}));
  await service.updatePageWidget("doc-1",7,21,{gridOptions:{rowHeight:{mode:"auto"}}});
  assert.equal(currentOptions().rowHeight,undefined);
  assert.equal(currentOptions().rowHeightUniform,true);
  assert.equal(writes.length,2);
  await assert.rejects(()=>harness(true,true).service.updatePageWidget("doc-1",7,21,update),
    (error:unknown)=>error instanceof Error&&error.name==="UiWriteVerificationError");
});


test("verified grid update preserves the native acknowledgement boundary and redacts failed readback",async()=>{
  for(const scenario of ["acknowledged","http","transport","no-op"] as const){
    const fault: {writeError?:Error;failReadAt?:number}={};
    const h=harness(true,false,fault);
    const update={gridOptions:{frozenColumnIds:["A"]}};
    if(scenario==="no-op")await h.service.updatePageWidget("doc-1",7,21,update);
    h.writes.length=0;
    const beforeReads=h.getReads();
    if(scenario==="acknowledged"||scenario==="no-op")fault.failReadAt=beforeReads+3;
    if(scenario==="http")fault.writeError=new GristApiError("HTTP 503",503,"private native grid diagnostic","UNCERTAIN");
    if(scenario==="transport")fault.writeError=new GristTransportError("Transport error","UNCERTAIN",new Error("private native grid diagnostic"));
    await assert.rejects(h.service.updatePageWidget("doc-1",7,21,update),error=>{
      const result=JSON.parse(errorResult(error).content[0]!.text);
      if(scenario==="no-op"){
        assert.deepEqual(result,{code:"operation_failed",error:"Widget state could not be verified; no native write was dispatched. Inspect before retry."});
      }else{
        assert.equal(result.effectState,scenario==="acknowledged"?"APPLIED":"UNCERTAIN");
        assert.equal(result.postconditionVerified,scenario==="acknowledged"?false:undefined);
        assert.equal(result.status,scenario==="http"?503:undefined);
        assert.equal(result.retryWholeOperation,false);
        assert.equal(Object.hasOwn(result,"createdId"),false);
      }
      assert.equal(JSON.stringify(result).includes("private native grid diagnostic"),false);
      return true;
    });
    assert.equal(h.writes.length,scenario==="no-op"?0:1);
    assert.equal(h.getReads()-beforeReads,scenario==="http"||scenario==="transport"?2:3);
  }
});

test("verified grid preview retains freshness and replay without dispatch or readback",async()=>{
  const fault:{failReadAt?:number}={};
  const h=harness(true,false,fault);
  const update={gridOptions:{frozenColumnIds:["A"]}};
  const before=structuredClone(h.currentOptions());
  const base={documentId:"doc-1",pageId:7,widgetId:21,preview:true};
  assert.deepEqual(await h.service.updatePageWidget("doc-1",7,21,update,{preview:true}),
    {...base,pendingNativeDispatch:true});
  assert.equal(h.getReads(),2);
  assert.deepEqual(h.currentOptions(),before);
  assert.deepEqual(h.writes,[]);
  await h.service.updatePageWidget("doc-1",7,21,update);
  assert.deepEqual(await h.service.updatePageWidget("doc-1",7,21,update,{preview:true}),
    {...base,pendingNativeDispatch:false});
  fault.failReadAt=h.getReads()+2;
  await assert.rejects(h.service.updatePageWidget("doc-1",7,21,update,{preview:true}));
  assert.equal(h.writes.length,1);
});

test("widget preview requires the execution grant before any native metadata read",async()=>{
  const h=harness(true,false,{denyGrant:true});
  await assert.rejects(h.service.updatePageWidget("doc-1",7,21,
    {gridOptions:{frozenColumnIds:["A"]}},{preview:true}),/Missing schema-write grant/);
  assert.equal(h.getReads(),0);
  assert.deepEqual(h.writes,[]);
});
