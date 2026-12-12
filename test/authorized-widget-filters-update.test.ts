import assert from "node:assert/strict";
import test from "node:test";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";
import type { WidgetFilterMutationPlan } from "../src/grist/widgetFilters.js";
import { errorResult } from "../src/mcp/results.js";

function harness(applyWrite = true, protectedNeighbor=false,corruptNeighbor=false, failPostRead=false,driftOnRead?:number) {
  let filterReads=0;
  let nextFilterId = 200;
  let filters = [
    {
      id: 101,
      fields: {
        viewSectionRef: 21,
        colRef: 11,
        filter: "{\"excluded\":[\"Archive\"]}",
        pinned: false
      }
    },
    {
      id: 102,
      fields: {
        viewSectionRef: 21,
        colRef: 12,
        filter: "{\"min\":18}",
        pinned: true
      }
    }
  ];
  if(protectedNeighbor)filters[1]!.fields.filter='{"futureOption":"PRIVATE_MARKER"}';
  const writes: unknown[] = [];

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    listTables: async () => ({
      tables: [
        {
          id: "People",
          fields: { tableRef: 2 },
          columns: [
            { id: "Name", fields: { colRef: 11, type: "Text" } },
            { id: "Age", fields: { colRef: 12, type: "Numeric" } },
            { id: "City", fields: { colRef: 13, type: "Text" } }
          ]
        }
      ]
    }),
    queryRecords: async (_documentId: string, tableId: string) => {
      if (tableId === "_grist_Pages") {
        if(failPostRead&&writes.length)throw new Error("private native filter diagnostic");
        return {
          records: [{ id: 12, fields: { viewRef: 7, indentation: 0, pagePos: 1 } }]
        };
      }
      if (tableId === "_grist_Views") {
        return {
          records: [{ id: 7, fields: { name: "Page", type: "empty", layoutSpec: "" } }]
        };
      }
      if (tableId === "_grist_Views_section") {
        return {
          records: [
            {
              id: 21,
              fields: {
                parentId: 7,
                tableRef: 2,
                parentKey: "record",
                title: "People",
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
      if (tableId === "_grist_Filters") {
        if(++filterReads===driftOnRead)filters=filters.map(row=>row.id===101?
          {...row,fields:{...row.fields,pinned:!row.fields.pinned}}:row);
        return { records: structuredClone(filters) };
      }
      return { records: [] };
    }
  } as unknown as GristService;

  const authorization = {
    assertDocumentAllowed: async (_principal: Principal, documentId: string) => documentId
  } as unknown as AuthorizationService;
  const audit = {
    nextRequestId: () => "request-widget-filters",
    record: () => undefined
  } as unknown as AuditLogger;
  const principal: Principal = {
    id: "test-client",
    transport: "mcp",
    grants: [
      {
        documentIds: ["doc-1"],
        workspaceIds: [],
        capabilities: ["doc.schema:write"]
      }
    ]
  };

  const previewAdapter = new GristUiActionsAdapter({
    applyUserActions: async () => { throw new Error("Preview dispatched a native write."); }
  });
  const uiActions = {
    previewPageWidgetUpdate: previewAdapter.previewPageWidgetUpdate.bind(previewAdapter),
    updatePageWidget: async (
      documentId: string,
      widgetId: number,
      update: { filters?: WidgetFilterMutationPlan }
    ) => {
      writes.push({ documentId, widgetId, update });
      const plan = update.filters;
      if (!plan) throw new Error("Expected filter plan.");
      if (!plan.removeFilterIds.length&&!plan.update.length&&!plan.add.length)return false;
      if (!applyWrite) return true;

      const removed = new Set(plan.removeFilterIds);
      filters = filters.filter((filter) => !removed.has(filter.id));
      for (const change of plan.update) {
        const filter = filters.find((candidate) => candidate.id === change.filterId);
        if (!filter) continue;
        if (change.filterJson !== undefined) filter.fields.filter = change.filterJson;
        if (change.pinned !== undefined) filter.fields.pinned = change.pinned;
      }
      if(corruptNeighbor)filters.find(filter=>filter.id===102)!.fields.filter='{"futureOption":"CHANGED"}';
      for (const change of plan.add) {
        filters.push({
          id: nextFilterId++,
          fields: {
            viewSectionRef: widgetId,
            colRef: change.columnRef,
            filter: change.filterJson,
            pinned: change.pinned
          }
        });
      }
      return true;
    }
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(inner, authorization, audit, principal, uiActions),
    writes,
    currentFilters: () => filters
  };
}

test("authorized widget-filter update preserves untargeted filters and verifies exact re-read state", async () => {
  const { service, writes, currentFilters } = harness();

  const result = await service.updatePageWidget("doc-1", 7, 21, {
    filters: [
      {
        columnId: "City",
        mode: "include",
        values: ["Nantes"],
        pinned: true
      },
      { columnId: "Name", mode: "remove" }
    ]
  }) as {
    widget: {
      filters?: unknown[];
      filtersNormalizationIncomplete?: boolean;
    };
  };

  assert.deepEqual(result.widget.filters, [
    { columnId: "Age", mode: "range", min: 18, pinned: true },
    {
      columnId: "City",
      mode: "include",
      values: ["Nantes"],
      pinned: true
    }
  ]);
  assert.equal(result.widget.filtersNormalizationIncomplete, undefined);
  assert.equal(writes.length, 1);

  const plan = (writes[0] as {
    update: { filters: WidgetFilterMutationPlan };
  }).update.filters;
  assert.deepEqual(plan.removeFilterIds, [101]);
  assert.deepEqual(plan.add, [
    {
      columnRef: 13,
      filterJson: "{\"included\":[\"Nantes\"]}",
      pinned: true
    }
  ]);
  assert.ok(currentFilters().some((filter) => filter.id === 102));
});

test("authorized widget-filter update fails closed when the write cannot be verified", async () => {
  const { service, writes } = harness(false);

  await assert.rejects(
    () =>
      service.updatePageWidget("doc-1", 7, 21, {
        filters: [
          {
            columnId: "City",
            mode: "include",
            values: ["Nantes"]
          }
        ]
      }),
    /did not match the requested persistent filters/
  );

  assert.equal(writes.length, 1);
});


test("authorized differential update preserves and redacts protected native filters",async()=>{
  const {service,currentFilters,writes}=harness(true,true);
  const before=structuredClone(currentFilters().find(row=>row.id===102));
  const result=await service.updatePageWidget("doc-1",7,21,{filters:[{columnId:"Name",mode:"remove"}]}) as
    {widget:{filters:unknown[];protectedFilterColumnIds:string[];filtersNormalizationIncomplete:boolean}};
  assert.deepEqual(result.widget.filters,[]);
  assert.deepEqual(result.widget.protectedFilterColumnIds,["Age"]);
  assert.equal(result.widget.filtersNormalizationIncomplete,true);
  assert(!JSON.stringify(result).includes("PRIVATE_MARKER"));
  assert.deepEqual(currentFilters().find(row=>row.id===102),before);
  await assert.rejects(()=>service.updatePageWidget("doc-1",7,21,{filters:[{columnId:"Age",mode:"remove"}]}),/protected/);
  assert.equal(writes.length,1);
});
test("protected neighbor readback detects collateral native changes",async()=>{
  const {service}=harness(true,true,true);
  await assert.rejects(()=>service.updatePageWidget("doc-1",7,21,{filters:[{columnId:"Name",mode:"remove"}]}),
    /did not match the requested persistent filters/);
});


test("empty differential filter plan cannot be reported as an uncertain or acknowledged mutation",async()=>{
  const {service,writes}=harness(true,false,false,true);
  await assert.rejects(service.updatePageWidget("doc-1",7,21,{filters:[{columnId:"City",mode:"remove"}]}),error=>{
    assert.deepEqual(JSON.parse(errorResult(error).content[0]!.text),
      {code:"operation_failed",error:"Widget state could not be verified; no native write was dispatched. Inspect before retry."});
    return true;
  });
  const plan=(writes[0] as {update:{filters:WidgetFilterMutationPlan}}).update.filters;
  assert.equal(writes.length,1); // Adapter invoked, but the native bundle is empty.
  assert.deepEqual([plan.removeFilterIds,plan.update,plan.add],[[],[],[]]);
});

test("widget filter previews share the differential plan and never dispatch",async()=>{
  const {service,currentFilters,writes}=harness(true,true);
  const before=structuredClone(currentFilters());
  const pending={filters:[{columnId:"City",mode:"include" as const,values:["Nantes"]}]};
  const base={documentId:"doc-1",pageId:7,widgetId:21,preview:true};
  assert.deepEqual(await service.updatePageWidget("doc-1",7,21,pending,{preview:true}),
    {...base,pendingNativeDispatch:true});
  assert.deepEqual(await service.updatePageWidget("doc-1",7,21,
    {filters:[{columnId:"City",mode:"remove"}]},{preview:true}),
    {...base,pendingNativeDispatch:false});
  await assert.rejects(service.updatePageWidget("doc-1",7,21,
    {filters:[{columnId:"Age",mode:"remove"}]},{preview:true}),/protected/);
  assert.deepEqual(currentFilters(),before);
  assert.deepEqual(writes,[]);
  await service.updatePageWidget("doc-1",7,21,pending);
  assert.deepEqual(await service.updatePageWidget("doc-1",7,21,pending,{preview:true}),
    {...base,pendingNativeDispatch:false});
  assert.equal(writes.length,1);
});

test("guarded filter patches require whole expected or desired state, explicit pinning and absence",async()=>{
  const {service,writes,currentFilters}=harness(true,true);
  const old=structuredClone(currentFilters());
  const name={columnId:"Name",mode:"exclude" as const,values:["Archive"],pinned:false};
  const city={columnId:"City",mode:"include" as const,values:["Nantes"],pinned:true};
  const input={filters:[{columnId:"Name",mode:"remove" as const},city],
    expectedFilters:[{columnId:"City",mode:"remove" as const},name]};
  const mixed={...input,expectedFilters:[city,name]};
  const preview={documentId:"doc-1",pageId:7,widgetId:21,preview:true};
  await assert.rejects(service.updatePageWidget("doc-1",7,21,mixed,{preview:true}),/conflict/);
  await assert.rejects(service.updatePageWidget("doc-1",7,21,mixed),/conflict/);
  await assert.rejects(service.updatePageWidget("doc-1",7,21,{...input,expectedFilters:[name]}),/same distinct/);
  await assert.rejects(service.updatePageWidget("doc-1",7,21,{...input,filters:[{...city,pinned:undefined},input.filters[0]!] } as never),/explicit pinning/);
  assert.deepEqual(await service.updatePageWidget("doc-1",7,21,input,{preview:true}),{...preview,pendingNativeDispatch:true});
  assert.deepEqual(currentFilters(),old);
  assert.equal(writes.length,0);
  const applied=await service.updatePageWidget("doc-1",7,21,input) as {changed:boolean;persistedFiltersVerified:boolean};
  assert.equal(applied.changed,true);
  assert.equal(applied.persistedFiltersVerified,true);
  assert.deepEqual(currentFilters().find(row=>row.id===102),old.find(row=>row.id===102));
  const replay=await service.updatePageWidget("doc-1",7,21,input) as {changed:boolean;persistedFiltersVerified:boolean};
  assert.equal(replay.changed,false);
  assert.equal(replay.persistedFiltersVerified,true);
  assert.deepEqual(await service.updatePageWidget("doc-1",7,21,input,{preview:true}),{...preview,pendingNativeDispatch:false});
  await assert.rejects(service.updatePageWidget("doc-1",7,21,{...input,expectedFilters:[input.expectedFilters[0]!,{...name,values:["Archive","Archive"]}]}),/duplicates/);
  const protectedInput={filters:[{columnId:"Age",mode:"remove" as const}],expectedFilters:[{columnId:"Age",mode:"remove" as const}]};
  await assert.rejects(service.updatePageWidget("doc-1",7,21,protectedInput),/protected/);
  assert.equal(writes.length,1);
});

test("guarded filters reject raw metadata drift before preview or dispatch and retain verified readback",async()=>{
  const input={filters:[{columnId:"Name",mode:"remove" as const}],
    expectedFilters:[{columnId:"Name",mode:"exclude" as const,values:["Archive"],pinned:false}]};
  const drift=harness(true,false,false,false,2);
  await assert.rejects(drift.service.updatePageWidget("doc-1",7,21,input,{preview:true}),/changed before writing/);
  assert.equal(drift.writes.length,0);
  const unverified=harness(false);
  await assert.rejects(unverified.service.updatePageWidget("doc-1",7,21,input),/did not match the requested persistent filters/);
  assert.equal(unverified.writes.length,1);
});
