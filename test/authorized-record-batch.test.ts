import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import { PartialBatchError, UncertainWriteError, type GristService } from "../src/grist/service.js";
import { GristApiError, GristTransportError } from "../src/grist/client.js";
import { errorResult } from "../src/mcp/results.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

type Row = { id: number; fields: { Name: string; Qty: number; GroupCode?:string|["R",string,number] } };
type RowSeed = { fields: { Name: string; Qty: number; GroupCode?:string|["R",string,number] } };

function harness(options: {
  initial?: Row[];
  composite?:boolean;
  refKey?:boolean;
  targetDrift?:"pre"|"post";
  nativeLookupQualified?:boolean;
  createOnly?: "mixed"|"skipped"|"conflict"|"malformed"|"uncertain"|"mixedDrift"|"hiddenSkip";
  policy?: "restricted"|"drift"|"recoveryDrift";
  ownerDenied?: boolean;
  grantDenied?: boolean;
  partialWrite?: boolean;
  firstFailure?: "definite" | "predispatch" | "uncertain";
  definitePartial?: boolean;
  preflightChange?: "schema" | "rows" | "tableRef" | "colRef";
  postSchemaChange?: boolean;
  maxReadRecords?: number;
  maxWriteRecords?: number;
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
  let schemaReads = 0;
  let policyReads=0;
  const operations: string[] = [];
  const columns = [
    { id: "Name", fields: { colRef:11,type: "Text", isFormula: false, formula:"" } },
    { id: "Qty", fields: { colRef:12,type: "Int", isFormula: false, formula:"" } },
    ...(options.composite?[{id:"GroupCode",fields:{colRef:14,type:options.refKey?"Ref:Targets":"Text",isFormula:false,formula:"",...(options.refKey?{reverseCol:0}:{})}}]:[])
  ];
  const service = {
    nativeLookupQualified:options.nativeLookupQualified??true,
    maxReadRecords: options.maxReadRecords ?? 100,
    maxWriteRecords:options.maxWriteRecords??100,
    writeBatchRecords:16,
    hasUnrestrictedBootstrapPolicy:async()=>{
      policyReads++;
      return options.policy!=="restricted"&&(options.policy!=="drift"||policyReads===1)&&
        (options.policy!=="recoveryDrift"||policyReads<3);
    },
    assertDocumentOwner: async () => {
      ownerProofs++;
      if (options.ownerDenied) throw new Error("Owner required");
    },
    listTables: async (_id:string,optionsArg:{expandColumns:boolean}) => {
      assert.equal(optionsArg.expandColumns,true);
      schemaReads++;
      const drift=schemaReads>=2;
      const tableRef=(drift&&options.preflightChange==="tableRef"||
        schemaReads>=3&&options.postSchemaChange)?5:4;
      const currentColumns=drift&&options.preflightChange==="schema"
        ? [...columns,{id:"Other",fields:{colRef:13,type:"Text",isFormula:false}}]
        : drift&&options.preflightChange==="colRef"
          ? [{...columns[0]!,fields:{...columns[0]!.fields,colRef:13}},columns[1]!]
          : columns;
      return {tables:[{id:"Stages",fields:{tableRef,...(options.createOnly?{summarySourceTable:0,onDemand:false}:{})},columns:currentColumns},
        ...(options.refKey?[{id:"Targets",fields:{tableRef:options.targetDrift==="pre"&&schemaReads>=2||
          options.targetDrift==="post"&&schemaReads>=3?10:9,summarySourceTable:0,onDemand:false},columns:[]}]:[])]};
    },
    queryRecords: async (_id: string, _table: string, query: {
      filter: { Name: string[];GroupCode?:(string|number)[] }; limit: number;cellFormat?:string
    }) => {
      reads++;
      if(options.preflightChange==="rows"&&reads===2)
        rows.push({id:99,fields:{Name:"A",Qty:1}});
      assert.equal(query.limit, options.composite||options.single ? 2 : 2*(options.requestedCount??2)+1);
      if(options.composite){
        assert.equal(query.filter.Name.length,1);
        assert.equal(query.filter.GroupCode?.length,1);
        assert.equal(query.cellFormat,"typed");
        if(options.refKey)assert.equal(typeof query.filter.GroupCode?.[0],"number");
      }
      return { records: rows.filter(row =>
        query.filter.Name.includes(row.fields.Name)&&(!query.filter.GroupCode||
          query.filter.GroupCode.includes(Array.isArray(row.fields.GroupCode)?row.fields.GroupCode[2]:row.fields.GroupCode??""))).map(row => ({
        id: row.id, fields: { ...row.fields }
      })) };
    },
    createMissingKeyedRecords:async(_id:string,_table:string,key:string|string[],records:RowSeed[])=>{
      assert.deepEqual(key,options.composite?["Name","GroupCode"]:"Name");
      assert.ok(options.createOnly);
      writes++;
      const recordIds=records.map((item,index)=>{
        const id=100+index;
        const skip=options.createOnly==="skipped"||options.createOnly==="conflict"||index===0;
        if(!(skip&&options.createOnly==="hiddenSkip"))
          rows.push({id,fields:{...item.fields,...(options.createOnly==="conflict"?{Qty:999}:{})}});
        return skip?[]:[id];
      });
      if(options.createOnly==="uncertain")
        throw new GristTransportError("Native response lost","UNCERTAIN");
      if(options.createOnly==="malformed")return {recordIds,addRecordIds:[],updateRecordIds:[[1]]};
      if(options.createOnly==="mixedDrift")rows=rows.map(row=>row.id===101?{...row,id:999}:row);
      return {recordIds,addRecordIds:recordIds.flat(),updateRecordIds:[]};
    },
    createRecords: async (_id: string, _table: string, records: RowSeed[]) => {
      assert.ok(!options.createOnly||options.policy==="restricted"||options.nativeLookupQualified===false,"unexpected legacy dispatch");
      if (options.firstFailure) {
        // A concurrent writer creates matching rows; the attempted operation
        // does not necessarily create any of them.
        rows.push(...records.map((item,index)=>({id:100+index,fields:{...item.fields}})));
        if(options.firstFailure==="predispatch")
          throw new Error("Write count exceeds configured maximum");
        writes++;
        if(options.firstFailure==="definite")
          throw new GristApiError("Native write refused",400,"PRIVATE_BODY","NOT_APPLIED");
        throw new UncertainWriteError("createRecords",0,0,1,records.length,0,0,[],
          new GristTransportError("Native response lost","UNCERTAIN"));
      }
      writes++;
      const created: {id:number}[] = [];
      for (const [index, item] of records.entries()) {
        const id = Math.max(0, ...rows.map(row => row.id)) + 1;
        rows.push({ id, fields: { ...item.fields } });
        created.push({id});
        if (options.partialWrite && index === 0) {
          throw new UncertainWriteError("createRecords",0,0,1,records.length,0,0,[],
            new GristTransportError("Native response lost after partial effect","UNCERTAIN"));
        }
      }
      switch (options.acknowledgement) {
        case "prefix_conflict":
        case "prefix_match":
          const prefix = [{records:[{id:options.acknowledgement==="prefix_match"?created[0]!.id:999}]}];
          if(options.definitePartial)
            throw new PartialBatchError("createRecords",1,1,2,
              new GristApiError("Native refusal",400,"PRIVATE_BODY","NOT_APPLIED"),prefix,1,1,1);
          throw new UncertainWriteError("createRecords",1,1,2,1,1,1,prefix,
            new GristTransportError("Native response lost; later batch not attempted","UNCERTAIN"));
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
    record: (event: {operation:string}) => {operations.push(event.operation);}
  } as unknown as AuditLogger;
  return {
    service: new AuthorizedGristService(service, auth, audit, principal,
      {} as GristUiActionsAdapter),
    state: () => ({ rows, reads, writes, ownerProofs, schemaReads, policyReads, operations })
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

test("response loss reports matching row observation separately from confirmed effects", async () => {
  const h = harness({ partialWrite: true });
  await assert.rejects(h.service.ensureRecords("doc", "Stages", "Name", inputs),
    (error: unknown) => {
      assert.ok(error instanceof UncertainWriteError);
      assert.equal(error.operation, "ensure_records");
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.completedItems, 0);
      assert.equal(body.uncertainItems, 2);
      assert.deepEqual(body.confirmedEffects, []);
      assert.deepEqual(body.recoveryObservations, [{ requestIndex: 0, recordId: 1 }]);
      assert.equal(body.retryWholeOperation,false);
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
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.deepEqual(body.confirmedEffects,
        acknowledgement==="prefix_match"?[{requestIndex:0,recordId:1}]:[]);
      assert.deepEqual(body.recoveryObservations,[{requestIndex:1,recordId:2}]);
      assert.equal(body.completedItems,acknowledgement==="prefix_match"?1:0);
      assert.equal(body.uncertainItems,acknowledgement==="prefix_match"?1:2);
      assert.equal(body.remainingItems,1);
      assert.equal(body.remainingBatches,1);
      assert.equal(body.notAppliedItems,0);
      assert.equal(body.retryWholeOperation,false);
      return true;
    });
    assert.equal(h.state().writes,1);
  }
});


test("first definite refusal or local pre-dispatch limit is not response loss for either keyed action",async()=>{
  for(const firstFailure of ["definite","predispatch","uncertain"] as const){
    for(const single of [true,false]){
      const h=harness({firstFailure,single});
      const result=single?h.service.ensureRecord("doc","Stages","Name",inputs[0]!):
        h.service.ensureRecords("doc","Stages","Name",inputs);
      await assert.rejects(result,error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        if(firstFailure==="uncertain"){
          assert.equal(body.code,"uncertain_write");
          assert.equal(body.retryWholeOperation,false);
          assert.deepEqual(body.confirmedEffects,[]);
          assert.equal(body.completedItems,0);
          assert.equal(body.uncertainItems,single?1:2);
          if(!single)assert.deepEqual(body.recoveryObservations,
            [{requestIndex:0,recordId:100},{requestIndex:1,recordId:101}]);
        }else{
          assert.equal(body.code,firstFailure==="definite"?"grist_upstream":"operation_failed");
          assert.equal(body.confirmedEffects,undefined);
          assert.equal(body.recoveryObservations,undefined);
          assert.equal(body.uncertainItems,undefined);
        }
        assert.doesNotMatch(JSON.stringify(body),/PRIVATE_BODY/);
        return true;
      });
      assert.equal(h.state().reads,firstFailure==="uncertain"&&!single?3:2);
      assert.equal(h.state().writes,firstFailure==="predispatch"?0:1);
    }
  }
});

test("definitely failed later batch is separate from acknowledged prefix and unattempted suffix",async()=>{
  for(const acknowledgement of ["prefix_match","prefix_conflict"] as const){
    const h=harness({acknowledgement,requestedCount:3,definitePartial:true});
    await assert.rejects(h.service.ensureRecords("doc","Stages","Name",[
      ...inputs,{fields:{Name:"C",Qty:3}}
    ]),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.remainingItems,1);
      assert.equal(body.retryWholeOperation,false);
      if(acknowledgement==="prefix_match"){
        assert.equal(body.code,"partial_write");
        assert.deepEqual(body.confirmedEffects,[{requestIndex:0,recordId:1}]);
        assert.equal(body.completedItems,1);
        assert.equal(body.failedItems,1);
      }else{
        assert.equal(body.code,"uncertain_write");
        assert.deepEqual(body.confirmedEffects,[]);
        assert.deepEqual(body.recoveryObservations,[]);
        assert.equal(body.completedItems,0);
        assert.equal(body.uncertainItems,1);
        assert.equal(body.notAppliedItems,1);
      }
      assert.doesNotMatch(JSON.stringify(body),/PRIVATE_BODY/);
      return true;
    });
  }
});


test("shared keyed reconciliation retains action-specific authorization, read budgets and audit identities",async()=>{
  for(const single of [true,false]){
    const limit=single?2:5;
    const run=(h:ReturnType<typeof harness>)=>single
      ? h.service.ensureRecord("doc","Stages","Name",inputs[0]!)
      : h.service.ensureRecords("doc","Stages","Name",inputs);
    for(const maxReadRecords of [0,limit]){
      const h=harness({single,maxReadRecords});
      await run(h);
      assert.deepEqual([h.state().ownerProofs,h.state().schemaReads,h.state().reads,h.state().writes],[1,3,3,1]);
      await run(h);
      assert.deepEqual([h.state().ownerProofs,h.state().schemaReads,h.state().reads,h.state().writes],[2,5,4,1]);
      assert.deepEqual(h.state().operations,Array(2).fill(single?"ensure_record":"ensure_records"));
    }
    for(const options of [{ownerDenied:true},{grantDenied:true},{maxReadRecords:limit-1}]){
      const denied=harness({single,...options});
      await assert.rejects(run(denied));
      assert.equal(denied.state().writes,0);
      assert.equal(denied.state().reads,0);
      assert.equal(denied.state().ownerProofs,options.grantDenied?0:1);
    }
    for(const preflightChange of ["schema","rows","tableRef","colRef"] as const){
      const changed=harness({single,preflightChange});
      await assert.rejects(run(changed),/changed before creation/);
      assert.equal(changed.state().writes,0);
      assert.equal(changed.state().reads,2);
      assert.equal(changed.state().schemaReads,preflightChange==="rows"?1:2);
    }
  }
});

test("shared keyed reconciliation retains separate public cardinality and rejects inherited keys",async()=>{
  const h=harness({single:true});
  await assert.rejects(h.service.ensureRecords("doc","Stages","Name",[inputs[0]!]),/2–16/);
  const fields=Object.assign(Object.create({Name:"A"}),{Qty:1}) as RowSeed["fields"];
  await assert.rejects(h.service.ensureRecord("doc","Stages","Name",{fields}),/Text reconciliation key/);
  assert.equal(h.state().ownerProofs,0);
  assert.equal(h.state().writes,0);
});


test("keyed no-op refuses same-name native identity drift after row observation",async()=>{
  for(const single of [true,false]){
    for(const preflightChange of ["tableRef","colRef"] as const){
      const h=harness({single,preflightChange,initial:inputs.map((r,i)=>({id:i+1,fields:r.fields}))});
      await assert.rejects(single?h.service.ensureRecord("doc","Stages","Name",inputs[0]!):
        h.service.ensureRecords("doc","Stages","Name",inputs),/changed before creation/);
      assert.equal(h.state().writes,0);
    }
  }
});

test("keyed creation and uncertain recovery cannot attest matching rows under replaced native schema",async()=>{
  for(const single of [true,false]){
    for(const firstFailure of [undefined,"uncertain"] as const){
      const h=harness({single,postSchemaChange:true,...(firstFailure?{firstFailure}:{})});
      await assert.rejects(single?h.service.ensureRecord("doc","Stages","Name",inputs[0]!):
        h.service.ensureRecords("doc","Stages","Name",inputs),error=>{
        assert.ok(error instanceof UncertainWriteError);
        assert.equal(error.completedItems,0);
        assert.deepEqual(error.confirmedResults,[]);
        assert.equal(error.uncertainItems,single?1:2);
        if(!single)assert.deepEqual(error.keyedRecovery?.recoveryObservations,[]);
        return true;
      });
      assert.equal(h.state().writes,1);
    }
  }
});

test("native create-only skips matching concurrent rows without claiming their creation",async()=>{
  for(const single of [true,false]){
    const h=harness({single,createOnly:single?"skipped":"mixed"});
    const result=single?await h.service.ensureRecord("doc","Stages","Name",inputs[0]!):
      await h.service.ensureRecords("doc","Stages","Name",inputs);
    assert.deepEqual(result,single?{documentId:"doc",tableId:"Stages",recordId:100,
      changed:false,persistedRecordVerified:true}:{documentId:"doc",tableId:"Stages",
      recordIds:[100,101],createdIndices:[1],changed:true,persistedRecordsVerified:true});
    assert.equal(h.state().writes,1);
  }
});
test("native create-only skips, malformed acknowledgements and lost dispatch retain causal distinctions",async()=>{
  for(const single of [true,false]){
    for(const createOnly of ["conflict","malformed","uncertain","hiddenSkip"] as const){
      const h=harness({single,createOnly});
      await assert.rejects(single?h.service.ensureRecord("doc","Stages","Name",inputs[0]!):
        h.service.ensureRecords("doc","Stages","Name",inputs),error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.code,"uncertain_write");
        assert.deepEqual(body.confirmedEffects,createOnly==="hiddenSkip"&&!single?
          [{requestIndex:1,recordId:101}]:[]);
        assert.equal(body.uncertainItems,single||createOnly==="hiddenSkip"?1:2);
        assert.equal(body.notAppliedItems??0,0);
        return true;
      });
      assert.equal(h.state().writes,1);
    }
  }
  const h=harness({createOnly:"mixedDrift"});
  await assert.rejects(h.service.ensureRecords("doc","Stages","Name",inputs),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(body.code,"uncertain_write");
    assert.equal(body.notAppliedItems,1);
    assert.equal(body.uncertainItems,1);
    assert.deepEqual(body.confirmedEffects,[]);
    return true;
  });
});

test("native create-only lookup is never selected on protected or unknown bootstrap policy",async()=>{
  const h=harness({createOnly:"mixed",policy:"restricted"});
  assert.deepEqual(await h.service.ensureRecords("doc","Stages","Name",inputs),{
    documentId:"doc",tableId:"Stages",recordIds:[1,2],createdIndices:[0,1],
    changed:true,persistedRecordsVerified:true});
  assert.equal(h.state().policyReads,1);
});
test("policy drift suppresses native lookup outcomes and confirmed creation evidence",async()=>{
  const h=harness({createOnly:"mixed",policy:"drift"});
  await assert.rejects(h.service.ensureRecords("doc","Stages","Name",inputs),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(body.code,"uncertain_write");
    assert.equal(body.notAppliedItems,0);
    assert.equal(body.uncertainItems,2);
    assert.deepEqual(body.confirmedEffects,[]);
    assert.deepEqual(body.recoveryObservations,[]);
    return true;
  });
});

test("create-only recovery rechecks policy after observation, including lost dispatch",async()=>{
  for(const [createOnly,policy] of [["mixedDrift","recoveryDrift"],["uncertain","drift"]] as const){
    const h=harness({createOnly,policy});
    await assert.rejects(h.service.ensureRecords("doc","Stages","Name",inputs),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.code,"uncertain_write");
      assert.equal(body.notAppliedItems,0);
      assert.equal(body.uncertainItems,2);
      assert.deepEqual(body.confirmedEffects,[]);
      assert.deepEqual(body.recoveryObservations,[]);
      return true;
    });
  }
});

test("composite seeds reuse exact tuple reads and acknowledgement, never Cartesian candidates or fallback",async()=>{
  const key=["Name","GroupCode"],records=[
    {fields:{Name:"A",GroupCode:"X",Qty:1}},
    {fields:{Name:"A",GroupCode:"Y",Qty:2}}
  ];
  const h=harness({composite:true,createOnly:"mixed",initial:[{id:11,fields:{Name:"A",GroupCode:"Z",Qty:99}}]});
  const run=()=>h.service.ensureRecords("doc","Stages",key,records);
  assert.deepEqual(await run(),{documentId:"doc",tableId:"Stages",recordIds:[100,101],
    createdIndices:[1],persistedRecordsVerified:true,changed:true});
  assert.equal(h.state().reads,6);
  assert.deepEqual(await run(),{documentId:"doc",tableId:"Stages",recordIds:[100,101],
    createdIndices:[],persistedRecordsVerified:true,changed:false});
  assert.equal(h.state().writes,1);
  assert.equal(h.state().rows.find(row=>row.id===11)?.fields.Qty,99);
  for(const options of [{policy:"restricted" as const},{policy:"drift" as const},
    {initial:[{id:10,fields:records[0]!.fields},{id:11,fields:records[0]!.fields}]},
    {initial:[{id:10,fields:{...records[0]!.fields,Qty:7}}]},
    {maxReadRecords:4},{preflightChange:"colRef" as const}]){
    const q=harness({composite:true,createOnly:"mixed",...options});
    await assert.rejects(q.service.ensureRecords("doc","Stages",key,records));
    assert.equal(q.state().writes,0);
  }
  const q=harness({composite:true,createOnly:"mixed"});
  await assert.rejects(q.service.ensureRecords("doc","Stages",key,[records[0]!,records[0]!]));
  await assert.rejects(q.service.ensureRecords("doc","Stages",key,[records[0]!,{fields:{Name:"B",Qty:2}}]));
  assert.equal(q.state().writes,0);
});
test("composite uncertain acknowledgement retains observations without causal attribution",async()=>{
  const records=[{fields:{Name:"A",GroupCode:"X",Qty:1}},{fields:{Name:"A",GroupCode:"Y",Qty:2}}];
  const h=harness({composite:true,createOnly:"uncertain"});
  await assert.rejects(h.service.ensureRecords("doc","Stages",["Name","GroupCode"],records),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(body.code,"uncertain_write");
    assert.equal(body.completedItems,0);
    assert.deepEqual(body.recoveryObservations,[{requestIndex:0,recordId:100},{requestIndex:1,recordId:101}]);
    return true;
  });
});

test("unqualified lookup refuses composite seeds before dispatch, including no-op",async()=>{
  const row={fields:{Name:"A",GroupCode:"X",Qty:1}};
  for(const initial of [[],[{id:11,fields:row.fields}]]){
    const h=harness({composite:true,createOnly:"mixed",nativeLookupQualified:false,initial,single:true});
    await assert.rejects(h.service.ensureRecord("doc","Stages",["Name","GroupCode"],row),/not qualified/);
    assert.equal(h.state().writes,0);
  }
});

test("unqualified native lookup retains documented legacy single-key creation and replay",async()=>{
  const h=harness({createOnly:"mixed",nativeLookupQualified:false});
  assert.deepEqual(await h.service.ensureRecords("doc","Stages","Name",inputs),{
    documentId:"doc",tableId:"Stages",recordIds:[1,2],createdIndices:[0,1],
    persistedRecordsVerified:true,changed:true});
  assert.equal(h.state().policyReads,0);
  assert.deepEqual(await h.service.ensureRecords("doc","Stages","Name",inputs),{
    documentId:"doc",tableId:"Stages",recordIds:[1,2],createdIndices:[],
    persistedRecordsVerified:true,changed:false});
  assert.equal(h.state().writes,1);
});

test("composite Ref keys use exact numeric native filters and verify stable destination through recovery",async()=>{
  const key=["Name","GroupCode"],records:RowSeed[]=[
    {fields:{Name:"A",GroupCode:["R","Targets",1],Qty:1}},
    {fields:{Name:"A",GroupCode:["R","Targets",2],Qty:2}}
  ];
  const h=harness({composite:true,refKey:true,createOnly:"mixed"});
  assert.deepEqual(await h.service.ensureRecords("doc","Stages",key,records),{
    documentId:"doc",tableId:"Stages",recordIds:[100,101],createdIndices:[1],
    persistedRecordsVerified:true,changed:true});
  assert.equal(h.state().reads,6);
  assert.deepEqual(await h.service.ensureRecords("doc","Stages",key,records),{
    documentId:"doc",tableId:"Stages",recordIds:[100,101],createdIndices:[],
    persistedRecordsVerified:true,changed:false});
  assert.equal(h.state().writes,1);
  const pre=harness({composite:true,refKey:true,createOnly:"mixed",targetDrift:"pre"});
  await assert.rejects(pre.service.ensureRecords("doc","Stages",key,records),/changed before creation/);
  assert.equal(pre.state().writes,0);
  for(const createOnly of ["mixed","uncertain"] as const){
    const post=harness({composite:true,refKey:true,createOnly,targetDrift:"post"});
    await assert.rejects(post.service.ensureRecords("doc","Stages",key,records),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.code,"uncertain_write");
      assert.equal(body.completedItems,0);
      assert.deepEqual(body.recoveryObservations??[],[]);
      assert.deepEqual(body.confirmedEffects??[],[]);
      assert.equal(body.uncertainItems,2);
      return true;
    });
    assert.equal(post.state().writes,1);
  }
});

test("composite keyed seeding retains exact bounded reads when the deployment read ceiling is disabled",async()=>{
  for(const single of [true,false]){
    const rows=[{fields:{Name:"A",GroupCode:"X",Qty:1}},{fields:{Name:"A",GroupCode:"Y",Qty:2}}];
    const h=harness({single,composite:true,createOnly:"mixed",maxReadRecords:0});
    const run=()=>single?h.service.ensureRecord("doc","Stages",["Name","GroupCode"],rows[0]!):
      h.service.ensureRecords("doc","Stages",["Name","GroupCode"],rows);
    await run();
    const replay=await run() as {changed:boolean};
    assert.equal(replay.changed,false);
    assert.equal(h.state().writes,1);
    assert.equal(h.state().reads,single?4:8);
    assert.equal(h.state().rows.length,single?1:2);
  }
});

test("keyed preview uses the same preflight and returns request-correlated observations only",async()=>{
  const existing={id:42,fields:{...inputs[1]!.fields}};
  const h=harness({initial:[existing]});
  const preview=()=>h.service.ensureRecords("doc","Stages","Name",inputs,{preview:true});
  assert.deepEqual(await preview(),{documentId:"doc",tableId:"Stages",preview:true,
    recordIds:[null,42],pendingCreationIndices:[0]});
  assert.deepEqual(h.state().rows,[existing]);
  assert.equal(h.state().writes,0);
  assert.equal(h.state().reads,2);
  assert.equal(h.state().schemaReads,2);
  await h.service.ensureRecords("doc","Stages","Name",inputs);
  assert.deepEqual(await preview(),{documentId:"doc",tableId:"Stages",preview:true,
    recordIds:[43,42],pendingCreationIndices:[]});
  assert.equal(h.state().writes,1);
  const single=harness({single:true,maxWriteRecords:0});
  assert.deepEqual(await single.service.ensureRecord("doc","Stages","Name",inputs[0]!,{preview:true}),
    {documentId:"doc",tableId:"Stages",preview:true,recordIds:[null],pendingCreationIndices:[0]});
  assert.equal(single.state().writes,0);
  for(const options of [{ownerDenied:true},{grantDenied:true},{maxReadRecords:4},{maxWriteRecords:1},
    {preflightChange:"schema" as const},{preflightChange:"rows" as const},
    {initial:[{id:2,fields:{Name:"A",Qty:99}}]},
    {initial:[{id:2,fields:inputs[0]!.fields},{id:3,fields:inputs[0]!.fields}]}]){
    const q=harness(options);
    await assert.rejects(q.service.ensureRecords("doc","Stages","Name",inputs,{preview:true}));
    assert.equal(q.state().writes,0);
  }
});

test("composite Ref preview preserves typed identity and refuses unqualified or drifting plans",async()=>{
  const key=["Name","GroupCode"],records:RowSeed[]=[
    {fields:{Name:"A",GroupCode:["R","Targets",1],Qty:1}},
    {fields:{Name:"A",GroupCode:["R","Targets",2],Qty:2}}
  ];
  const initial=[{id:42,fields:records[0]!.fields}];
  const h=harness({composite:true,refKey:true,createOnly:"mixed",initial});
  assert.deepEqual(await h.service.ensureRecords("doc","Stages",key,records,{preview:true}),
    {documentId:"doc",tableId:"Stages",preview:true,recordIds:[42,null],pendingCreationIndices:[1]});
  assert.deepEqual(h.state().rows,initial);
  assert.equal(h.state().reads,4);
  assert.equal(h.state().writes,0);
  for(const options of [{nativeLookupQualified:false},{targetDrift:"pre" as const},
    {policy:"restricted" as const},{policy:"drift" as const},{maxWriteRecords:1}]){
    const q=harness({composite:true,refKey:true,createOnly:"mixed",initial,...options});
    await assert.rejects(q.service.ensureRecords("doc","Stages",key,records,{preview:true}));
    assert.equal(q.state().writes,0);
  }
});
