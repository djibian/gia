import assert from "node:assert/strict";
import test from "node:test";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import {
  UiWriteVerificationError,
  type GristUiActionsAdapter
} from "../src/grist/uiActionsAdapter.js";

const principal: Principal = {
  id: "authorized-page-layout-test",
  transport: "mcp",
  grants: [
    {
      documentIds: ["doc-1"],
      workspaceIds: [],
      capabilities: ["doc.schema:write"]
    }
  ]
};

const authorization = {
  assertDocumentAllowed: async (
    _principal: Principal,
    documentId: string
  ) => documentId
} as unknown as AuthorizationService;

const audit = {
  nextRequestId: () => "request-page-layout",
  record: () => undefined
} as unknown as AuditLogger;

function sectionRecord(id: number) {
  return {
    id,
    fields: {
      parentId: 7,
      tableRef: 2,
      parentKey: "record",
      title: `Widget ${id}`,
      description: "",
      chartType: "",
      options: "{}",
      layoutSpec: "",
      sortColRefs: "[]",
      linkSrcSectionRef: 0,
      linkSrcColRef: 0,
      linkTargetColRef: 0
    }
  };
}

function harness(options: {
  applyWrite?: boolean;
  initialLayoutSpec?: string;
  denyGrant?:boolean;
} = {}) {
  const applyWrite = options.applyWrite ?? true;
  let pageName="Dashboard";
  const renameWrites:unknown[]=[];
  let reads=0;
  let layoutSpec = options.initialLayoutSpec ?? JSON.stringify({
    children: [{ leaf: 11 }, { leaf: 12 }]
  });
  const writes: Array<{
    documentId: string;
    pageId: number;
    layoutSpecJson: string;
  }> = [];

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    listTables: async () => ({
      tables: [{ id: "People", fields: { tableRef: 2 } }]
    }),
    queryRecords: async (_documentId: string, tableId: string) => {
      reads++;
      if (tableId === "_grist_Pages") {
        return {
          records: [
            {
              id: 17,
              fields: { viewRef: 7, indentation: 0, pagePos: 1 }
            }
          ]
        };
      }
      if (tableId === "_grist_Views") {
        return {
          records: [
            {
              id: 7,
              fields: { name: pageName, type: "raw_data", layoutSpec }
            }
          ]
        };
      }
      if (tableId === "_grist_Views_section") {
        return { records: [sectionRecord(11), sectionRecord(12)] };
      }
      return { records: [] };
    }
  } as unknown as GristService;

  const uiActions = {
    renamePage:async(_id:string,pageId:number,name:string)=>{renameWrites.push({pageId,name});pageName=name;},
    updatePageLayout: async (
      documentId: string,
      pageId: number,
      layoutSpecJson: string
    ) => {
      writes.push({ documentId, pageId, layoutSpecJson });
      if (applyWrite) layoutSpec = layoutSpecJson;
    }
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(
      inner,
      options.denyGrant?{assertDocumentAllowed:async()=>{throw Error("DENIED");}} as unknown as AuthorizationService:authorization,
      audit,
      principal,
      uiActions
    ),
    writes,renameWrites,reads:()=>reads
  };
}

test("authorized page layout update emits one bounded BoxSpec write and verifies exact normalized state", async () => {
  const { service, writes } = harness();

  const result = await service.updatePageLayout("doc-1", 7, {
    root: { kind: "widget", widgetId: 11, size: 75 },
    collapsedWidgetIds: [12]
  }) as {
    documentId: string;
    changed: boolean;
    page: {
      id: number;
      layoutNormalized?: unknown;
      widgetCount: number;
      widgetIds: number[];
    };
  };

  assert.deepEqual(writes, [
    {
      documentId: "doc-1",
      pageId: 7,
      layoutSpecJson: JSON.stringify({
        leaf: 11,
        size: 75,
        collapsed: [{ leaf: 12 }]
      })
    }
  ]);
  assert.equal(result.documentId, "doc-1");
  assert.equal(result.changed, true);
  assert.equal(result.page.id, 7);
  assert.deepEqual(result.page.widgetIds, [11, 12]);
  assert.equal(result.page.widgetCount, 2);
  assert.deepEqual(result.page.layoutNormalized, {
    root: { kind: "widget", widgetId: 11, size: 75 },
    collapsedWidgetIds: [12],
    unplacedWidgetIds: []
  });
});

test("page layout replay preserves native collapsed size and performs no write", async () => {
  const { service, writes } = harness({
    initialLayoutSpec: JSON.stringify({leaf: 11, size: 75, collapsed: [{leaf: 12, size: 25}]})
  });
  const result = await service.updatePageLayout("doc-1", 7, {
    root: {kind: "widget", widgetId: 11, size: 75},
    collapsedWidgetIds: [12]
  }) as {changed: boolean; page: {widgetIds: number[]}};
  assert.equal(result.changed, false);
  assert.deepEqual(result.page.widgetIds, [11, 12]);
  assert.deepEqual(writes, []);
});

test("page layout post-write divergence is a non-retryable verification failure", async () => {
  const { service, writes } = harness({ applyWrite: false });

  await assert.rejects(
    () =>
      service.updatePageLayout("doc-1", 7, {
        root: { kind: "widget", widgetId: 11 },
        collapsedWidgetIds: [12]
      }),
    (error: unknown) => {
      assert.ok(error instanceof UiWriteVerificationError);
      assert.match(error.message, /did not match the requested normalized layout/i);
      assert.match(error.message, /do not retry the whole operation blindly/i);
      return true;
    }
  );
  assert.equal(writes.length, 1);
});

test("page layout update refuses incomplete current layout before writing", async () => {
  const { service, writes } = harness({
    initialLayoutSpec: JSON.stringify({
      children: [{ leaf: 11 }, { leaf: 999 }]
    })
  });

  await assert.rejects(
    () =>
      service.updatePageLayout("doc-1", 7, {
        root: {
          kind: "group",
          children: [
            { kind: "widget", widgetId: 11 },
            { kind: "widget", widgetId: 12 }
          ]
        }
      }),
    /incomplete or unsupported current layout metadata/i
  );
  assert.deepEqual(writes, []);
});

test("page layout and rename previews preserve native metadata and dispatch distinction",async()=>{
  const p={preview:true};
  const h=harness();
  const layout={root:{kind:"widget" as const,widgetId:11,size:75},collapsedWidgetIds:[12]};
  assert.deepEqual(await h.service.updatePageLayout("doc-1",7,layout,p),{documentId:"doc-1",pageId:7,preview:true,pendingChange:true});
  for(const name of ["Dashboard","New name"])assert.deepEqual(await h.service.renamePage("doc-1",7,name,p),{documentId:"doc-1",pageId:7,preview:true,pendingNativeDispatch:true});
  await assert.rejects(h.service.renamePage("doc-1",99,"New",p),/does not exist/);
  await assert.rejects(h.service.renamePage("doc-1",7," ",p),/empty/);
  await assert.rejects(h.service.updatePageLayout("doc-1",7,{root:{kind:"widget",widgetId:999}},p));
  assert.deepEqual(h.writes,[]);assert.deepEqual(h.renameWrites,[]);
  await h.service.updatePageLayout("doc-1",7,layout);
  assert.deepEqual(await h.service.updatePageLayout("doc-1",7,layout,p),{documentId:"doc-1",pageId:7,preview:true,pendingChange:false});
  assert.equal(h.writes.length,1);
  const opaque=harness({initialLayoutSpec:JSON.stringify({children:[{leaf:11},{leaf:999}]})});
  await assert.rejects(opaque.service.updatePageLayout("doc-1",7,layout,p),/incomplete/);
  assert.deepEqual(opaque.writes,[]);
  const denied=harness({denyGrant:true});
  await assert.rejects(denied.service.renamePage("doc-1",7,"New",p),/DENIED/);
  await assert.rejects(denied.service.updatePageLayout("doc-1",7,layout,p),/DENIED/);
  assert.equal(denied.reads(),0);
});
