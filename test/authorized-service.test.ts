import assert from "node:assert/strict";
import test from "node:test";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import { GristApiError } from "../src/grist/client.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function harness(publicQuery?: (...args: unknown[]) => Promise<unknown>, denied = false, maxReadRecords = 5000) {
  const queriedTables: string[] = [];
  const inner = {
    maxReadRecords,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    listTables: async (_documentId: string, options: { expandColumns?: boolean } = {}) => ({
      tables: [
        {
          id: "MCP_Test",
          fields: {
            tableRef: 1,
            primaryViewId: 99,
            rawViewSectionRef: 98,
            summarySourceTable: 0,
            onDemand: false,
            internalSecret: "must-not-leak"
          },
          ...(options.expandColumns
            ? {
                columns: [
                  {
                    id: "Amount",
                    fields: {
                      colRef: 11,
                      parentId: 1,
                      parentPos: 2,
                      label: "Amount",
                      type: "Numeric",
                      isFormula: false,
                      formula: "",
                      description: "Synthetic amount",
                      widgetOptions: "{}",
                      displayCol: 12,
                      rules: ["L", 13],
                      internalSecret: "must-not-leak"
                    }
                  }
                ]
              }
            : {})
        }
      ]
    }),
    listColumns: async () => ({
      columns: [
        {
          id: "Amount",
          fields: {
            colRef: 11,
            parentId: 1,
            label: "Amount",
            type: "Numeric",
            isFormula: false,
            formula: "",
            description: "Synthetic amount",
            widgetOptions: "{}",
            recalcWhen: 2,
            internalSecret: "must-not-leak"
          }
        }
      ]
    }),
    queryRecords: async (_documentId: string, tableId: string, options?: unknown) => {
      queriedTables.push(tableId);
      if (tableId === "_grist_Pages") {
        return { records: [{ id: 10, fields: { viewRef: 1, indentation: 0, pagePos: 1 } }] };
      }
      if (tableId === "_grist_Views") {
        return { records: [{ id: 1, fields: { name: "MCP_Test", type: "raw_data", layoutSpec: "" } }] };
      }
      if (tableId === "_grist_Views_section") {
        return {
          records: [
            {
              id: 20,
              fields: {
                parentId: 1,
                tableRef: 1,
                parentKey: "record",
                title: "MCP_Test",
                description: "",
                chartType: "",
                options: "{}",
                layoutSpec: "",
                sortColRefs: "[]",
                linkSrcSectionRef: 0,
                linkSrcColRef: 0,
                linkTargetColRef: 0
              }
            }
          ]
        };
      }
      return publicQuery ? publicQuery(_documentId, tableId, options) : { records: [] };
    }
  } as unknown as GristService;

  const authorization = {
    assertDocumentAllowed: async (
      _principal: Principal,
      documentId: string,
      capability: string
    ) => {
      assert.equal(capability, "doc:read");
      if (denied) throw new Error("bridge grant denied");
      return documentId;
    }
  } as unknown as AuthorizationService;

  const audit = {
    nextRequestId: () => "request-1",
    record: () => undefined
  } as unknown as AuditLogger;

  const principal: Principal = {
    id: "test-client",
    transport: "mcp",
    grants: [
      {
        documentIds: ["doc-1"],
        workspaceIds: [],
        capabilities: ["doc:read"]
      }
    ]
  };

  const uiActions = {
    createEmptyPage: async () => ({ pageId: 99 }),
    addPageWidget: async () => ({ pageId: 1, tableRef: 1, widgetId: 99 })
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(
      inner,
      authorization,
      audit,
      principal,
      uiActions
    ),
    queriedTables
  };
}

test("raw Grist metadata tables cannot be queried through model-facing query_records", async () => {
  const { service, queriedTables } = harness();

  await assert.rejects(
    () => service.queryRecords("doc-1", "_grist_Views", { limit: 10 }),
    /metadata tables are internal to the bridge/
  );
  assert.deepEqual(queriedTables, []);
});

test("public table and column discovery removes internal Grist metadata refs", async () => {
  const { service } = harness();

  assert.deepEqual(await service.listTables("doc-1", { expandColumns: true }), {
    tables: [
      {
        id: "MCP_Test",
        fields: { onDemand: false, isSummary: false },
        columns: [
          {
            id: "Amount",
            fields: {
              label: "Amount",
              type: "Numeric",
              isFormula: false,
              formula: "",
              description: "Synthetic amount",
              widgetOptions: "{}",
              conditionalStyleRules: { status: "protected" }
            }
          }
        ]
      }
    ]
  });

  assert.deepEqual(await service.listColumns("doc-1", "MCP_Test"), {
    columns: [
      {
        id: "Amount",
        fields: {
          label: "Amount",
          type: "Numeric",
          isFormula: false,
          formula: "",
          description: "Synthetic amount",
          widgetOptions: "{}"
        }
      }
    ]
  });
});

test("semantic page inspection still reads raw internal table references", async () => {
  const { service, queriedTables } = harness();

  const result = (await service.getPages("doc-1")) as {
    pages: Array<{ id: number; name: string; widgetIds: number[] }>;
    navigationPageIds: number[];
  };

  assert.deepEqual(queriedTables, [
    "_grist_Pages",
    "_grist_Views",
    "_grist_Views_section",
    "_grist_Pages",
    "_grist_Views",
    "_grist_Tables"
  ]);
  assert.deepEqual(result.navigationPageIds, [1]);
  assert.deepEqual(result.pages[0], {
    id: 1,
    pageRecordId: 10,
    name: "MCP_Test",
    type: "raw_data",
    indentation: 0,
    pagePos: 1,
    widgetCount: 1,
    widgetIds: [20]
  });
});

test("native record observation preserves authority and distinguishes scoped observations without cells", async () => {
  const scope = {documentId: "doc-1", tableId: "Items", recordId: 7,
    operation: "read", channel: "native_rest_api", identity: "current_grist_credential",
    policyAttested: false};
  const cases = [
    [{records: [{id: 7, fields: {Secret: "must-not-leak"}}]}, "visible"],
    [{records: []}, "not_returned"],
    [{records: [{id: 8}]}, "unknown"],
    [{records: [{id: 7}, {id: 8}]}, "unknown"],
    [{unexpected: true}, "unknown"],
    [new GristApiError("private error", 403, "private response"), "http_403"],
    [new GristApiError("private error", 404, "private response"), "unknown"],
    [new Error("private transport failure"), "unknown"]
  ] as const;
  for (const [response, observation] of cases) {
    const {service} = harness(async (...args) => {
      assert.deepEqual(args, ["doc-1", "Items", {filter: {id: [7]}, limit: 1, hidden: false}]);
      if (response instanceof Error) throw response;
      return response;
    });
    assert.deepEqual(await service.observeRecordAccess("doc-1", "Items", 7), {...scope, observation});
  }
  const forbidden = harness(undefined, true);
  await assert.rejects(() => forbidden.service.observeRecordAccess("doc-1", "Items", 7), /bridge grant denied/);
  assert.deepEqual(forbidden.queriedTables, []);
  const guarded = harness();
  await assert.rejects(() => guarded.service.observeRecordAccess("doc-1", "_grist_ACLRules", 7), /metadata tables/);
  await assert.rejects(() => guarded.service.observeRecordAccess("https://example.invalid/doc/doc-1", "Items", 7), /plain document ID/);
  await assert.rejects(() => guarded.service.observeRecordAccess("doc-1", "Items", 0), /positive safe record ID/);
  assert.deepEqual(guarded.queriedTables, []);
});


test("native field observation reports only the requested field's typed disclosure", async () => {
  const scope = {documentId: "doc-1", tableId: "Items", recordId: 7, columnId: "Secret",
    operation: "read", channel: "native_rest_api", identity: "current_grist_credential",
    policyAttested: false};
  const cases = [
    [{records: [{id: 7, fields: {Secret: "private-value", Other: "private-other"}}]}, "visible", "returned"],
    [{records: [{id: 7, fields: {Secret: null}}]}, "visible", "returned"],
    [{records: [{id: 7, fields: {Secret: "C"}}]}, "visible", "returned"],
    [{records: [{id: 7, fields: {Secret: ["C"]}}]}, "visible", "censored"],
    [{records: [{id: 7, fields: {Secret: ["C", "private-value"]}}]}, "visible", "unknown"],
    [{records: [{id: 7, fields: {Other: "private-value"}}]}, "visible", "not_returned"],
    [{records: [{id: 7}]}, "visible", "unknown"],
    [{records: []}, "not_returned", "unknown"],
    [{records: [{id: 8, fields: {Secret: "private-value"}}]}, "unknown", "unknown"],
    [new GristApiError("private error", 403, "private response"), "http_403", "unknown"]
  ] as const;
  for (const [response, observation, fieldObservation] of cases) {
    const {service} = harness(async (...args) => {
      assert.deepEqual(args, ["doc-1", "Items", {filter: {id: [7]}, limit: 1, hidden: false, cellFormat: "typed"}]);
      if (response instanceof Error) throw response;
      return response;
    });
    assert.deepEqual(await service.observeRecordAccess("doc-1", "Items", 7, "Secret"),
      {...scope, observation, fieldObservation});
  }
  const guarded = harness();
  for (const column of ["id", "_grist_Secret", "gristHelper_Display", "secret=value"]) {
    await assert.rejects(() => guarded.service.observeRecordAccess("doc-1", "Items", 7, column), /public field ID/);
  }
  assert.deepEqual(guarded.queriedTables, []);
  const forbidden = harness(undefined, true);
  await assert.rejects(() => forbidden.service.observeRecordAccess("doc-1", "Items", 7, "Secret"), /bridge grant denied/);
  assert.deepEqual(forbidden.queriedTables, []);
});

test("paired native read observation uses one bounded query and rejects unusable evidence", async () => {
  const scope = {documentId: "doc-1", tableId: "Items", recordId: 7, columnId: "Secret",
    operation: "read", channel: "native_rest_api", identity: "current_grist_credential",
    policyAttested: false};
  const visible = {id: 8, fields: {Secret: "private-control"}};
  const masked = {id: 7, fields: {Secret: ["C"]}};
  const cases = [
    [{records: [visible]}, "not_returned", "unknown", "visible", "returned"],
    [{records: [visible, masked]}, "visible", "censored", "visible", "returned"],
    [{records: [masked, visible]}, "visible", "censored", "visible", "returned"],
    [{records: []}, "not_returned", "unknown", "not_returned", "unknown"],
    [{records: [visible, visible]}, "unknown", "unknown", "unknown", "unknown"],
    [{records: [visible, {id: 9}]}, "unknown", "unknown", "unknown", "unknown"],
    [new GristApiError("private", 403, "private response"), "http_403", "unknown", "http_403", "unknown"],
    [new Error("private transport"), "unknown", "unknown", "unknown", "unknown"]
  ] as const;
  for (const [response, observation, fieldObservation, controlObservation, controlField] of cases) {
    const {service, queriedTables} = harness(async (...args) => {
      assert.deepEqual(args, ["doc-1", "Items", {filter: {id: [7, 8]}, limit: 2, hidden: false, cellFormat: "typed"}]);
      if (response instanceof Error) throw response;
      return response;
    });
    assert.deepEqual(await service.observeRecordAccess("doc-1", "Items", 7, "Secret", 8),
      {...scope, observation, fieldObservation,
        control: {recordId: 8, observation: controlObservation, fieldObservation: controlField}});
    assert.deepEqual(queriedTables, ["Items"]);
  }
  const guarded = harness(undefined, false, 1);
  for (const controlId of [0, 7, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(() => guarded.service.observeRecordAccess("doc-1", "Items", 7, undefined, controlId), /control record ID/);
  }
  await assert.rejects(() => guarded.service.observeRecordAccess("doc-1", "Items", 7, undefined, 8), /configured read limit/);
  assert.deepEqual(guarded.queriedTables, []);
  const forbidden = harness(undefined, true);
  await assert.rejects(() => forbidden.service.observeRecordAccess("doc-1", "Items", 7, undefined, 8), /bridge grant denied/);
  assert.deepEqual(forbidden.queriedTables, []);
});

test("native access matrix shares one authorized read and returns no cell values", async () => {
  const scope = {documentId: "doc-1", tableId: "Items", operation: "read",
    channel: "native_rest_api", identity: "current_grist_credential", policyAttested: false,
    columnIds: ["Secret", "Other"]};
  const visible = {id: 8, fields: {Secret: "private-value", Other: null}};
  const masked = {id: 7, fields: {Secret: ["C"]}};
  const row = (recordId: number, observation: string, first: string, second: string) => ({
    recordId, observation, fields: [{columnId: "Secret", observation: first},
      {columnId: "Other", observation: second}]
  });
  const cases = [
    [{records: [visible, masked]}, [row(7,"visible","censored","not_returned"),
      row(9,"not_returned","unknown","unknown"), row(8,"visible","returned","returned")]],
    [{records: [masked, masked]}, [7,9,8].map(id=>row(id,"unknown","unknown","unknown"))],
    [{records: [{id: 10}]}, [7,9,8].map(id=>row(id,"unknown","unknown","unknown"))],
    [new GristApiError("private",403,"private response"), [7,9,8].map(id=>row(id,"http_403","unknown","unknown"))],
    [new Error("private"), [7,9,8].map(id=>row(id,"unknown","unknown","unknown"))]
  ] as const;
  for (const [response, rows] of cases) {
    const {service, queriedTables} = harness(async (...args) => {
      assert.deepEqual(args, ["doc-1", "Items", {filter: {id: [7,9,8]}, limit: 3, hidden: false, cellFormat: "typed"}]);
      if (response instanceof Error) throw response;
      return response;
    });
    assert.deepEqual(await service.observeRecordsAccess("doc-1","Items",[7,9,8],["Secret","Other"]),
      {...scope, rows});
    assert.deepEqual(queriedTables, ["Items"]);
  }
  const empty = harness(async (...args) => {
    assert.deepEqual(args, ["doc-1","Items",{filter:{id:[7]},limit:1,hidden:false}]);
    return {records:[masked]};
  });
  assert.deepEqual(await empty.service.observeRecordsAccess("doc-1","Items",[7],[]),
    {...scope,columnIds:[],rows:[{recordId:7,observation:"visible",fields:[]}]});
  const guarded = harness(undefined,false,1);
  for (const ids of [[],[7,7],[0],Array.from({length:17},(_,i)=>i+1)]) {
    await assert.rejects(()=>guarded.service.observeRecordsAccess("doc-1","Items",ids,[]));
  }
  for (const columns of [["id"],["Secret","Secret"],["gristHelper_X"],Array.from({length:17},(_,i)=>"C"+i)]) {
    await assert.rejects(()=>guarded.service.observeRecordsAccess("doc-1","Items",[7],columns));
  }
  await assert.rejects(()=>guarded.service.observeRecordsAccess("doc-1","Items",[7,8],[]), /configured read limit/);
  assert.deepEqual(guarded.queriedTables,[]);
  const forbidden = harness(undefined,true);
  await assert.rejects(()=>forbidden.service.observeRecordsAccess("doc-1","Items",[7],[]), /bridge grant denied/);
  assert.deepEqual(forbidden.queriedTables,[]);
});

test("record access expectations reuse the native typed read and never qualify unavailable cells",async()=>{
  const ids=[7,8,9],columns=["Secret","Other","Date","Ref"];
  const expectations=[
    {recordId:7,columnId:"Secret",expected:"private-value"},
    {recordId:7,columnId:"Other",expected:null},
    {recordId:8,columnId:"Secret",expected:"wrong"},
    {recordId:8,columnId:"Other",expected:null},
    {recordId:8,columnId:"Date",expected:["d",0] as ["d",number]},
    {recordId:8,columnId:"Ref",expected:["R","Items",3] as ["R",string,number]},
    {recordId:9,columnId:"Secret",expected:"private-value"}
  ];
  const rows={records:[{id:8,fields:{Secret:"private-value",Other:["E","private-error"],
    Date:["d",0],Ref:["R","Items",4]}},{id:7,fields:{Secret:["C"]}}]};
  const h=harness(async(...args)=>{
    assert.deepEqual(args,["doc-1","Items",{filter:{id:ids},limit:3,hidden:false,cellFormat:"typed"}]);
    return rows;
  });
  const result=await h.service.observeRecordsAccess("doc-1","Items",ids,columns,expectations) as {expectations:unknown};
  assert.deepEqual(result.expectations,expectations.map(({recordId,columnId},i)=>({
    recordId,columnId,result:["not_qualified","not_qualified","mismatch","not_qualified","match","mismatch","not_qualified"][i]
  })));
  assert(!JSON.stringify(result).includes("private-value"));
  assert(!JSON.stringify(result).includes("private-error"));
  assert(!JSON.stringify(result).includes("wrong"));
  assert.deepEqual(h.queriedTables,["Items"]);
  for(const response of [{records:[rows.records[0],rows.records[0]]},{records:[{id:10}]},
    new GristApiError("private",403,"private response"),new Error("private")]){
    const bad=harness(async()=>{if(response instanceof Error)throw response;return response;});
    const result=await bad.service.observeRecordsAccess("doc-1","Items",ids,columns,expectations);
    assert(!Object.hasOwn(result as object,"expectations"));
    assert.deepEqual(bad.queriedTables,["Items"]);
  }
  const invalid=harness();
  for(const cells of [[],[expectations[0]!,expectations[0]!],
    [{recordId:10,columnId:"Secret",expected:"x"}],
    [{recordId:7,columnId:"manualSort",expected:1}],
    [{recordId:7,columnId:"Secret",expected:["C"]}]]){
    await assert.rejects(()=>invalid.service.observeRecordsAccess("doc-1","Items",ids,[...columns,"manualSort"],cells as typeof expectations));
  }
  assert.deepEqual(invalid.queriedTables,[]);
  const denied=harness(undefined,true);
  await assert.rejects(()=>denied.service.observeRecordsAccess("doc-1","Items",ids,columns,expectations),/bridge grant denied/);
  assert.deepEqual(denied.queriedTables,[]);
});

test("conditional style preview retains native ownership, freshness and grant checks without helper creation",async()=>{
  const make=(opts:{denied?:boolean;editor?:boolean;drift?:boolean;shared?:boolean}={})=>{
    const calls:string[]=[];
    const metadata:Record<string,unknown>={
      _grist_Tables:{records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:2}}]},
      _grist_Tables_column:{records:[
        {id:3,fields:{parentId:1,colId:"Name",type:"Text",rules:["L",4],widgetOptions:'{"rulesOptions":[{"fontBold":true}],"untargeted":"private"}'}},
        {id:4,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Qty > 0",rules:null}}
      ]},
      _grist_Views_section:{records:[{id:2,fields:{tableRef:1,rules:opts.shared?["L",4]:null,options:"{}"}}]},
      _grist_Views_section_field:{records:[]}
    };
    let reads=0;
    const inner={maxReadRecords:100,maxSchemaItems:100,
      assertDocumentOwner:async()=>{calls.push("owner");if(opts.editor)throw Error("Owner required");},
      queryRecords:async(_id:string,table:string)=>{
        calls.push(table);
        const value=structuredClone(metadata[table]);
        if(table==="_grist_Tables_column"&&++reads>1&&opts.drift){
          (value as {records:Array<{fields:Record<string,unknown>}>}).records[0]!.fields.widgetOptions='{"rulesOptions":[{"fontBold":true}],"untargeted":"changed"}';
        }
        return value;
      }
    } as unknown as GristService;
    const auth={assertDocumentAllowed:async(_principal:Principal,id:string,capability:string)=>{
      calls.push(capability);if(opts.denied)throw Error("DENIED");return id;
    }} as unknown as AuthorizationService;
    const audit={nextRequestId:()=>"request",record:()=>undefined} as unknown as AuditLogger;
    const principal:Principal={id:"test",transport:"mcp",grants:[]};
    const ui={addStyleRule:async()=>{calls.push("write");throw Error("unexpected write");},
      writeStyleMutation:async()=>{calls.push("write");throw Error("unexpected write");}} as unknown as GristUiActionsAdapter;
    return {service:new AuthorizedGristService(inner,auth,audit,principal,ui),calls};
  };
  const target={tableId:"Items",columnId:"Name"},preview={preview:true};
  const patch={kind:"append",conditionFormula:"$Qty < 0",style:{fontItalic:true}} as const;
  const h=make();
  assert.deepEqual(await h.service.patchStyleRules("doc",target,patch,preview),
    {documentId:"doc",...target,source:"column",preview:true,pendingChange:true});
  assert.equal(h.calls.filter(c=>c==="_grist_Tables_column").length,2);
  assert(!h.calls.includes("write"));
  const noop=make();
  assert.deepEqual(await noop.service.patchStyleRules("doc",target,{kind:"append",conditionFormula:"$Qty > 0",style:{fontBold:true}},preview),
    {documentId:"doc",...target,source:"column",preview:true,pendingChange:false});
  assert.equal(noop.calls.filter(c=>c==="_grist_Tables_column").length,1);
  for(const [opts,error] of [[{denied:true},/DENIED/],[{editor:true},/Owner required/],[{drift:true},/changed before mutation/]] as const){
    const failed=make(opts);
    await assert.rejects(()=>failed.service.patchStyleRules("doc",target,patch,preview),error);
    assert(!failed.calls.includes("write"));
  }
  const shared=make({shared:true});
  await assert.rejects(()=>shared.service.patchStyleRules("doc",target,{kind:"remove",conditionFormula:"$Qty > 0",confirmRemoveRule:true},preview),/shared or foreign ownership/);
  assert(!shared.calls.includes("write"));
  const privateTarget=make();
  await assert.rejects(()=>privateTarget.service.patchStyleRules("doc",{tableId:"Items",columnId:"gristHelper_ConditionalRule"},patch,preview),/public column/);
  assert(!privateTarget.calls.includes("_grist_Tables_column"));

  const update={kind:"update",conditionFormula:"$Qty > 0",style:{fontBold:false}} as const;
  const guarded=make();
  assert.deepEqual(await guarded.service.patchStyleRules("doc",target,update,{preview:true,expected:{fontBold:true}}),
    {documentId:"doc",...target,source:"column",preview:true,pendingChange:true});
  assert.equal(guarded.calls.filter(c=>c==="_grist_Tables_column").length,2);
  assert(!guarded.calls.includes("write"));
  const already=make();
  assert.deepEqual(await already.service.patchStyleRules("doc",target,{...update,style:{fontBold:true}},
    {preview:true,expected:{fontBold:false}}),{documentId:"doc",...target,source:"column",preview:true,pendingChange:false});
  assert.equal(already.calls.filter(c=>c==="_grist_Tables_column").length,1);
  const conflictPatch={...update,style:{fontBold:false,fontItalic:true}};
  for(const preview of [true,false]){
    const conflict=make();
    await assert.rejects(conflict.service.patchStyleRules("doc",target,conflictPatch,
      {preview,expected:{fontBold:true,fontItalic:false}}),/differs from expected and desired/);
    assert.equal(conflict.calls.filter(c=>c==="_grist_Tables_column").length,1);
    assert(!conflict.calls.includes("write"));
  }
  for(const [opts,error] of [[{denied:true},/DENIED/],[{editor:true},/Owner required/],[{drift:true},/changed before mutation/]] as const){
    const failed=make(opts);
    await assert.rejects(failed.service.patchStyleRules("doc",target,update,{preview:true,expected:{fontBold:true}}),error);
    assert(!failed.calls.includes("write"));
  }
  const invalidGuard=make();
  await assert.rejects(invalidGuard.service.patchStyleRules("doc",target,patch,{expected:{fontItalic:true}}),/requires an attribute update/);
  await assert.rejects(invalidGuard.service.patchStyleRules("doc",{tableId:"Items",columnId:"gristHelper_Private"},update,
    {expected:{fontBold:true}}),/public target IDs/);
  assert(!invalidGuard.calls.includes("_grist_Tables_column"));
  await assert.rejects(make().service.patchStyleRules("doc",target,{...update,style:{fontBold:true}},
    {expected:{fontItalic:true}}),/exactly match/);
  await assert.rejects(make().service.patchStyleRules("doc",target,{...update,style:{fontBold:true}},
    {expected:{fontBold:"bad" as unknown as boolean}}),/attributes are invalid/);
});

test("incoming dependency sets reuse the authorized native acquisition across tables",async()=>{
  const col=(id:string,colRef:number,fields:Record<string,unknown>={})=>({id,fields:{
    colRef,type:"Text",isFormula:false,formula:"",visibleCol:0,reverseCol:0,summarySourceCol:0,...fields}});
  const tables=[{id:"Items",fields:{tableRef:1,summarySourceTable:0,onDemand:false},columns:[col("Name",10)]},
    {id:"Other",fields:{tableRef:2,summarySourceTable:0,onDemand:false},columns:[
      col("Name",20),col("Item",21,{type:"Ref:Items",visibleCol:10})]}];
  const nativeColumns={records:tables.flatMap(table=>table.columns.map(c=>({id:c.fields.colRef,
    fields:{parentId:table.fields.tableRef,colId:c.id,summarySourceCol:c.fields.summarySourceCol}})))};
  function make(fault?:"grant"|"owner"|"metadata"){
    const calls:string[]=[];
    const inner={maxReadRecords:100,
      assertDocumentOwner:async()=>{calls.push("owner");if(fault==="owner")throw Error("Owner required");},
      listTables:async(_id:string,options:unknown)=>{calls.push("visible");assert.deepEqual(options,{expandColumns:true});return {tables};},
      queryRecords:async(_id:string,table:string,options:unknown)=>{
        calls.push(table);assert.deepEqual(options,{limit:100,hidden:true});
        if(fault==="metadata"&&table==="_grist_Views_section_field")throw Error("unavailable");
        return table==="_grist_Tables_column"?nativeColumns:{records:[]};
      }
    } as unknown as GristService;
    const auth={assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
      calls.push(capability);if(fault==="grant")throw Error("DENIED");return id;
    }} as unknown as AuthorizationService;
    const audit={nextRequestId:()=>"request",record:()=>undefined} as unknown as AuditLogger;
    const principal:Principal={id:"test",transport:"mcp",grants:[]};
    return {calls,service:new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter)};
  }
  const targets=[{tableId:"Other",columnId:"Name"},{tableId:"Items",columnId:"Name"}];
  for(const fault of [undefined,"metadata"] as const){
    const h=make(fault);
    const result=await h.service.inspectColumnDependencySet("doc",targets) as {documentId:string;observations:Record<string,unknown>[]};
    assert.deepEqual(h.calls,["doc:read","owner","visible","_grist_Tables_column","_grist_Pages","_grist_Views",
      "_grist_Views_section","_grist_Views_section_field","_grist_Filters","_grist_Tables"]);
    const singles=await Promise.all(targets.map(async ({tableId,columnId})=>{
      const {documentId,...rest}=await make(fault).service.inspectColumnDependencies("doc",tableId,columnId) as Record<string,unknown>;
      assert.equal(documentId,"doc");return rest;
    }));
    assert.deepEqual(result,{documentId:"doc",observations:singles});
    assert.deepEqual(result.observations[1]!.referenceDisplay,{references:[{tableId:"Other",columnId:"Item"}],incomplete:false,truncated:false});
    assert.deepEqual(result.observations[0]!.referenceDisplay,{references:[],incomplete:false,truncated:false});
    if(fault==="metadata")assert.equal((result.observations[1]!.widgetField as {incomplete:boolean}).incomplete,true);
  }
  for(const fault of ["grant","owner"] as const){
    const h=make(fault);
    await assert.rejects(h.service.inspectColumnDependencySet("doc",targets),/DENIED|Owner/);
    assert.deepEqual(h.calls,fault==="grant"?["doc:read"]:["doc:read","owner"]);
  }
  for(const invalid of [[],[targets[0]!],[targets[0]!,targets[0]!],
    [...targets,{tableId:"Items",columnId:"gristHelper_Private"}],
    Array.from({length:9},(_,i)=>({tableId:"Items",columnId:"C"+i}))]){
    const h=make();await assert.rejects(h.service.inspectColumnDependencySet("doc",invalid));
    assert(!h.calls.includes("visible"));
  }
  const absent=make();
  await assert.rejects(absent.service.inspectColumnDependencySet("doc",[targets[0]!,{tableId:"Items",columnId:"Absent"}]),/existing visible ordinary column/);
  assert(!absent.calls.includes("_grist_Pages"));
});

test("document metadata preview retains the schema-write authorization before native preflight",async()=>{
  let denied=true;
  const calls:unknown[][]=[];
  const inner={updateDocument:async(...args:unknown[])=>{calls.push(args);return {};}} as unknown as GristService;
  const authorization={assertDocumentAllowed:async(_principal:Principal,id:string,capability:string)=>{
    assert.equal(capability,"doc.schema:write");
    if(denied)throw Error("schema write denied");
    return id;
  }} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"request-preview",record:()=>undefined} as unknown as AuditLogger;
  const principal:Principal={id:"test-client",transport:"mcp",grants:[]};
  const service=new AuthorizedGristService(inner,authorization,audit,principal,{} as GristUiActionsAdapter);
  const update={locale:"fr-FR"};
  await assert.rejects(service.updateDocument("doc-1",update,{preview:true}),/schema write denied/);
  assert.deepEqual(calls,[]);
  denied=false;
  await service.updateDocument("doc-1",update,{preview:true});
  await service.updateDocument("doc-1",update);
  assert.deepEqual(calls,[["doc-1",update,{preview:true}],["doc-1",update]]);
});
