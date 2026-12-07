import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import { UncertainWriteError, type GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

type Row = { id: number; fields: { Name: string; Qty: number } };
type RowSeed = { fields: { Name: string; Qty: number } };

function harness(options: {
  initial?: Row[];
  ownerDenied?: boolean;
  grantDenied?: boolean;
  partialWrite?: boolean;
  maxReadRecords?: number;
  single?: boolean;
  requestedCount?: number;
  acknowledgement?: "replaced" | "swapped" | "incomplete" | "duplicate" | "batched" | "partial_match" | "prefix_conflict" | "prefix_match";
} = {}) {
  let rows = (options.initial ?? []).map(row => ({
    id: row.id, fields: { ...row.fields }
  }));
  let reads = 0;
  let writes = 0;
  let ownerProofs = 0;
  const columns = { columns: [
    { id: "Name", fields: { type: "Text", isFormula: false } },
    { id: "Qty", fields: { type: "Int", isFormula: false } }
  ] };
  const service = {
    maxReadRecords: options.maxReadRecords ?? 100,
    assertDocumentOwner: async () => {
      ownerProofs++;
      if (options.ownerDenied) throw new Error("Owner required");
    },
    listColumns: async () => columns,
    queryRecords: async (_id: string, _table: string, query: {
      filter: { Name: string[] }; limit: number
    }) => {
      reads++;
      assert.equal(query.limit, options.single ? 2 : 2*(options.requestedCount??2)+1);
      return { records: rows.filter(row =>
        query.filter.Name.includes(row.fields.Name)).map(row => ({
        id: row.id, fields: { ...row.fields }
      })) };
    },
    createRecords: async (_id: string, _table: string, records: RowSeed[]) => {
      writes++;
      const created: {id:number}[] = [];
      for (const [index, item] of records.entries()) {
        const id = Math.max(0, ...rows.map(row => row.id)) + 1;
        rows.push({ id, fields: { ...item.fields } });
        created.push({id});
        if (options.partialWrite && index === 0) {
          throw new Error("Native response lost after partial effect");
        }
      }
      switch (options.acknowledgement) {
        case "prefix_conflict":
        case "prefix_match":
          throw new UncertainWriteError("createRecords",1,1,2,1,1,1,
            [{records:[{id:options.acknowledgement==="prefix_match"?created[0]!.id:999}]}],
            new Error("Native response lost; later batch not attempted"));
        case "replaced": return {records:created.map(({id})=>({id:id+100}))};
        case "swapped": return {records:[...created].reverse()};
        case "incomplete": return {records:created,resultNormalizationIncomplete:true};
        case "duplicate": return {records:created.map(()=>created[0])};
        case "batched": return {batches:created.length,results:created.map(row=>({records:[row]}))};
        case "partial_match": return {records:created.map((row,index)=>index===0?row:{id:row.id+100})};
        default: return {records:created};
      }
    }
  } as unknown as GristService;
  const auth = {
    assertDocumentAllowed: async (_principal: Principal, id: string) => {
      if (options.grantDenied) throw new Error("Gia grant denied");
      return id;
    }
  } as unknown as AuthorizationService;
  const principal = {
    id: "synthetic", transport: "mcp",
    grants: [{ documentIds: ["doc"], workspaceIds: [],
      capabilities: ["doc:write"] }]
  } as Principal;
  const audit = {
    nextRequestId: () => "synthetic-request",
    record: () => undefined
  } as unknown as AuditLogger;
  return {
    service: new AuthorizedGristService(service, auth, audit, principal,
      {} as GristUiActionsAdapter),
    state: () => ({ rows, reads, writes, ownerProofs })
  };
}

const inputs: RowSeed[] = [
  { fields: { Name: "A", Qty: 1 } },
  { fields: { Name: "B", Qty: 2 } }
];

test("Owner-checked batch creation reconciles stable row IDs on identical replay", async () => {
  const h = harness();
  const created = await h.service.ensureRecords("doc", "Stages", "Name", inputs) as {
    recordIds: number[]; changed: boolean; createdIndices: number[];
    persistedRecordsVerified: boolean
  };
  assert.equal(created.changed, true);
  assert.equal(created.persistedRecordsVerified, true);
  assert.deepEqual(created.recordIds, [1, 2]);
  assert.deepEqual(created.createdIndices, [0, 1]);
  const repeated = await h.service.ensureRecords("doc", "Stages", "Name", inputs) as {
    recordIds: number[]; changed: boolean
  };
  assert.equal(repeated.changed, false);
  assert.deepEqual(repeated.recordIds, [1, 2]);
  assert.equal(h.state().writes, 1);
  assert.equal(h.state().ownerProofs, 2);
});

test("existing keyed row retains its ID; conflicting or duplicate seeds cannot write", async () => {
  const h = harness({ initial: [{ id: 17, fields: { Name: "A", Qty: 1 } }] });
  const result = await h.service.ensureRecords("doc", "Stages", "Name", inputs) as {
    recordIds: number[]; createdIndices: number[]
  };
  assert.deepEqual(result.recordIds, [17, 18]);
  assert.deepEqual(result.createdIndices, [1]);
  assert.equal(h.state().writes, 1);
  await assert.rejects(h.service.ensureRecords("doc", "Stages", "Name", [
    { fields: { Name: "A", Qty: 999 } },
    { fields: { Name: "missing", Qty: 3 } }
  ]), /conflicts/);
  await assert.rejects(h.service.ensureRecords("doc", "Stages", "Name", [
    inputs[0]!, inputs[0]!
  ]), /duplicate requested/);
  assert.equal(h.state().writes, 1);
  assert.equal(h.state().rows.length, 2);
});

test("Owner/grant/read-bound refusal prevents creation", async () => {
  const noOwner = harness({ ownerDenied: true });
  await assert.rejects(noOwner.service.ensureRecords("doc", "Stages", "Name", inputs),
    /Owner required/);
  assert.equal(noOwner.state().writes, 0);
  const noGrant = harness({ grantDenied: true });
  await assert.rejects(noGrant.service.ensureRecords("doc", "Stages", "Name", inputs),
    /Gia grant denied/);
  assert.equal(noGrant.state().ownerProofs, 0);
  const small = harness({ maxReadRecords: 4 });
  await assert.rejects(small.service.ensureRecords("doc", "Stages", "Name", inputs),
    /complete native read capacity/);
  assert.equal(small.state().writes, 0);
});

test("partial native effect reports only confirmed request-index/row identities", async () => {
  const h = harness({ partialWrite: true });
  await assert.rejects(h.service.ensureRecords("doc", "Stages", "Name", inputs),
    (error: unknown) => {
      assert.ok(error instanceof UncertainWriteError);
      assert.equal(error.operation, "ensure_records");
      assert.equal(error.completedItems, 1);
      assert.equal(error.uncertainItems, 1);
      assert.deepEqual(error.confirmedResults, [{ requestIndex: 0, recordId: 1 }]);
      return true;
    });
  assert.equal(h.state().rows.length, 1);
  assert.equal(h.state().writes, 1);
});

test("single-row reconciliation requires the acknowledged row identity, not merely equal values",async()=>{
  for (const acknowledgement of [undefined,"replaced","incomplete"] as const) {
    const h=harness({single:true,...(acknowledgement?{acknowledgement}:{})});
    const result=h.service.ensureRecord("doc","Stages","Name",inputs[0]!);
    if(!acknowledgement){
      assert.deepEqual(await result,{documentId:"doc",tableId:"Stages",recordId:1,
        changed:true,persistedRecordVerified:true});
      assert.deepEqual(await h.service.ensureRecord("doc","Stages","Name",inputs[0]!),
        {documentId:"doc",tableId:"Stages",recordId:1,changed:false,persistedRecordVerified:true});
    }else{
      await assert.rejects(result,error=>{
        assert.ok(error instanceof UncertainWriteError);
        assert.equal(error.operation,"ensure_record");
        assert.deepEqual(error.confirmedResults,[]);
        assert.equal(error.uncertainItems,1);
        return true;
      });
    }
    assert.equal(h.state().writes,1);
  }
});

test("multi-key reconciliation correlates ordered native acknowledgements and preserves only matching evidence",async()=>{
  for(const acknowledgement of ["replaced","swapped","incomplete","duplicate","batched","partial_match"] as const){
    const h=harness({acknowledgement});
    const result=h.service.ensureRecords("doc","Stages","Name",inputs);
    if(acknowledgement==="batched"){
      assert.deepEqual(await result,{documentId:"doc",tableId:"Stages",recordIds:[1,2],
        changed:true,createdIndices:[0,1],persistedRecordsVerified:true});
    }else{
      await assert.rejects(result,error=>{
        assert.ok(error instanceof UncertainWriteError);
        const partial=acknowledgement==="partial_match";
        assert.deepEqual(error.confirmedResults,partial?[{requestIndex:0,recordId:1}]:[]);
        assert.equal(error.completedItems,partial?1:0);
        assert.equal(error.uncertainItems,partial?1:2);
        return true;
      });
    }
    assert.equal(h.state().writes,1);
  }
});

test("failed native batch retains matching acknowledged prefix and uncertain-row observation, not an unattempted suffix",async()=>{
  for(const acknowledgement of ["prefix_match","prefix_conflict"] as const){
    const h=harness({acknowledgement,requestedCount:3});
    // The harness exposes all three matching rows on readback, simulating a
    // concurrent insertion for the explicitly unattempted last native batch.
    await assert.rejects(h.service.ensureRecords("doc","Stages","Name",[
      ...inputs,{fields:{Name:"C",Qty:3}}
    ]),error=>{
      assert.ok(error instanceof UncertainWriteError);
      assert.deepEqual(error.confirmedResults,[
        ...(acknowledgement==="prefix_match"?[{requestIndex:0,recordId:1}]:[]),
        {requestIndex:1,recordId:2}
      ]);
      assert.equal(error.completedItems,acknowledgement==="prefix_match"?2:1);
      return true;
    });
    assert.equal(h.state().writes,1);
  }
});
