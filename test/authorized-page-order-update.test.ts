import assert from "node:assert/strict";
import test from "node:test";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { PageOrderWrite } from "../src/grist/pageOrder.js";
import type { GristService } from "../src/grist/service.js";
import { errorResult } from "../src/mcp/results.js";
import { GristApiError } from "../src/grist/client.js";
import {
  UiWriteVerificationError,
  type GristUiActionsAdapter
} from "../src/grist/uiActionsAdapter.js";

const principal: Principal = {
  id: "authorized-page-order-test",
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
  nextRequestId: () => "request-page-order",
  record: () => undefined
} as unknown as AuditLogger;

function harness(options: { applyWrite?: boolean; nativePositions?: boolean; writeError?: Error; denyGrant?:boolean; drift?:boolean } = {}) {
  const applyWrite = options.applyWrite ?? true;
  const pages = [
    { id: 101, viewRef: 1, indentation: 0, pagePos: 1 },
    { id: 102, viewRef: 2, indentation: 1, pagePos: 2 },
    { id: 103, viewRef: 3, indentation: 1, pagePos: 3 },
    { id: 104, viewRef: 4, indentation: 0, pagePos: 4 }
  ];
  const writes: PageOrderWrite[][] = [];
  const indentationWrites:unknown[]=[];
  let pageReads=0;

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    queryRecords: async (_documentId: string, tableId: string) => {
      if (tableId === "_grist_Pages") {
        pageReads++;
        return {
          records: pages.map((page) => ({
            id: page.id,
            fields: {
              viewRef: page.viewRef,
              indentation: page.indentation,
              pagePos: page.pagePos+(options.drift&&pageReads>1?0.25:0)
            }
          }))
        };
      }
      if (tableId === "_grist_Views") {
        return {
          records: [1, 2, 3, 4].map((id) => ({
            id,
            fields: { name: `Page ${id}`, type: "raw_data", layoutSpec: "" }
          }))
        };
      }
      if (tableId === "_grist_Tables") return { records: [] };
      if (tableId === "_grist_Views_section") return { records: [] };
      return { records: [] };
    },
    listTables: async () => ({ tables: [] })
  } as unknown as GristService;

  const uiActions = {
    updatePageIndentation:async(_id:string,pageRecordId:number,indentation:number)=>{indentationWrites.push({pageRecordId,indentation});pages.find(p=>p.id===pageRecordId)!.indentation=indentation;},
    reorderPages: async (_documentId: string, updates: readonly PageOrderWrite[]) => {
      writes.push([...updates]);
      if(options.writeError) throw options.writeError;
      if (!applyWrite) return;
      for (const update of updates) {
        const page = pages.find((candidate) => candidate.id === update.pageRecordId)!;
        page.pagePos = update.pagePos;
      }
      if (options.nativePositions) for (const page of pages) page.pagePos -= 0.5;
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
    writes,indentationWrites,pageReads:()=>pageReads
  };
}

test("page reorder accepts native fractional positions while verifying order and hierarchy", async () => {
  const { service } = harness({ nativePositions: true });
  assert.deepEqual(await service.reorderPages("doc-1", [4, 1, 2, 3]), { documentId: "doc-1", pageIds: [4, 1, 2, 3] });
});

test("authorized page reorder writes resolved page records and verifies exact navigation state", async () => {
  const { service, writes } = harness();

  const result = await service.reorderPages("doc-1", [4, 1, 2, 3]) as {
    documentId: string;
    pageIds: number[];
  };

  assert.deepEqual(writes, [[
    { pageRecordId: 104, pagePos: 1 },
    { pageRecordId: 101, pagePos: 2 },
    { pageRecordId: 102, pagePos: 3 },
    { pageRecordId: 103, pagePos: 4 }
  ]]);
  assert.deepEqual(result, {
    documentId: "doc-1",
    pageIds: [4, 1, 2, 3]
  });
});

test("page-order post-write divergence is a non-blind-retry verification failure", async () => {
  const { service, writes } = harness({ applyWrite: false });

  await assert.rejects(
    () => service.reorderPages("doc-1", [4, 1, 2, 3]),
    (error: unknown) => {
      assert.ok(error instanceof UiWriteVerificationError);
      assert.equal(error.effectState,"APPLIED");
      assert.match(error.message, /did not match the requested page order/i);
      assert.match(error.message, /do not retry the whole operation blindly/i);
      return true;
    }
  );
  assert.equal(writes.length, 1);
});

test("authorized page reorder refuses a hierarchy-changing permutation before write", async () => {
  const { service, writes } = harness();

  await assert.rejects(
    () => service.reorderPages("doc-1", [1, 4, 2, 3]),
    /change the existing page hierarchy/i
  );
  assert.deepEqual(writes, []);
});


test("no-op page reorder makes no native write and an unacknowledged write retains native uncertainty", async () => {
  const h=harness({writeError:new GristApiError("HTTP 503",503,"private native diagnostic","UNCERTAIN")});
  assert.deepEqual(await h.service.reorderPages("doc-1",[1,2,3,4]),{documentId:"doc-1",pageIds:[1,2,3,4]});
  assert.equal(h.writes.length,0);
  await assert.rejects(h.service.reorderPages("doc-1",[4,1,2,3]),(error:unknown)=>{
    const result=JSON.parse(errorResult(error).content[0]!.text);
    assert.deepEqual(result,{code:"uncertain_write",error:"Uncertain Grist write outcome",effectState:"UNCERTAIN",status:503,retryWholeOperation:false});
    return true;
  });
  assert.equal(h.writes.length,1);
});

test("page navigation previews share differential plans and protect hierarchy",async()=>{
  const h=harness(),p={preview:true};
  const reordered=[4,1,2,3],original=[1,2,3,4];
  assert.deepEqual(await h.service.reorderPages("doc-1",reordered,p),{documentId:"doc-1",pageIds:reordered,preview:true,pendingChange:true});
  assert.deepEqual(await h.service.reorderPages("doc-1",original,p),{documentId:"doc-1",pageIds:original,preview:true,pendingChange:false});
  assert.deepEqual(await h.service.nestPage("doc-1",4,1,p),{documentId:"doc-1",pageId:4,parentPageId:1,preview:true,pendingChange:true});
  assert.deepEqual(await h.service.nestPage("doc-1",3,1,p),{documentId:"doc-1",pageId:3,parentPageId:1,preview:true,pendingChange:false});
  assert.deepEqual(await h.service.unnestPage("doc-1",3,p),{documentId:"doc-1",pageId:3,preview:true,pendingChange:true});
  assert.deepEqual(await h.service.unnestPage("doc-1",4,p),{documentId:"doc-1",pageId:4,preview:true,pendingChange:false});
  for(const invalid of [()=>h.service.reorderPages("doc-1",[1,4,2,3],p),()=>h.service.reorderPages("doc-1",[1,2],p),()=>h.service.nestPage("doc-1",4,4,p),()=>h.service.unnestPage("doc-1",2,p),()=>h.service.unnestPage("doc-1",99,p)])await assert.rejects(invalid);
  assert.deepEqual(h.writes,[]);assert.deepEqual(h.indentationWrites,[]);
  for(const invoke of [(s:AuthorizedGristService)=>s.nestPage("doc-1",4,1,p),(s:AuthorizedGristService)=>s.unnestPage("doc-1",3,p)]){
    const stale=harness({drift:true});
    await assert.rejects(invoke(stale.service),/changed before/);
    assert.equal(stale.pageReads(),2);assert.deepEqual(stale.indentationWrites,[]);
  }
  const denied=harness({denyGrant:true});
  for(const invoke of [()=>denied.service.reorderPages("doc-1",reordered,p),()=>denied.service.nestPage("doc-1",4,1,p),()=>denied.service.unnestPage("doc-1",3,p)])await assert.rejects(invoke,/DENIED/);
  assert.equal(denied.pageReads(),0);
});

test("expected navigation order refuses stale intent and validates both permutations on replay",async()=>{
  const h=harness(),original=[1,2,3,4],desired=[4,1,2,3],other=[1,3,2,4];
  assert.deepEqual(await h.service.reorderPages("doc-1",other,{preview:true}),
    {documentId:"doc-1",pageIds:other,preview:true,pendingChange:true});
  for(const preview of [true,false]){
    await assert.rejects(h.service.reorderPages("doc-1",desired,{expected:other,preview}),/differs from expected and desired/);
  }
  assert.equal(h.writes.length,0);
  assert.deepEqual(await h.service.reorderPages("doc-1",desired,{expected:original,preview:true}),
    {documentId:"doc-1",pageIds:desired,preview:true,pendingChange:true});
  assert.equal(h.writes.length,0);
  assert.deepEqual(await h.service.reorderPages("doc-1",desired,{expected:original}),
    {documentId:"doc-1",pageIds:desired});
  assert.deepEqual(await h.service.reorderPages("doc-1",desired,{expected:original,preview:true}),
    {documentId:"doc-1",pageIds:desired,preview:true,pendingChange:false});
  assert.deepEqual(await h.service.reorderPages("doc-1",desired,{expected:original}),
    {documentId:"doc-1",pageIds:desired});
  for(const expected of [[1,2],[4,1,2,2],[4,1,2,99],[1,4,2,3]])
    await assert.rejects(h.service.reorderPages("doc-1",desired,{expected}));
  assert.equal(h.writes.length,1);
  const denied=harness({denyGrant:true});
  await assert.rejects(denied.service.reorderPages("doc-1",desired,{expected:original}),/DENIED/);
  assert.equal(denied.pageReads(),0);
});
