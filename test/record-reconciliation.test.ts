import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import { UncertainWriteError, type GristService } from "../src/grist/service.js";
import { GristApiError, GristTransportError } from "../src/grist/client.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";
import { errorResult } from "../src/mcp/results.js";

type Options={nativeLookupQualified?:boolean;ownerDenied?:boolean;grantDenied?:boolean;missing?:boolean;duplicate?:boolean;
  unexpected?:boolean;cell?:unknown;formula?:boolean;trigger?:boolean;summary?:boolean;
  drift?:"schema"|"column"|"duringRowRead"|"values"|"postSchema"|"postValues"|"postRead";
  dispatch?:"refusal"|"uncertain";batch?:boolean;batchLimit?:number;writeLimit?:number;
  nativeMatch?:"matched"|"skipped";nativeBatchSkip?:number[];nativeBatchUnverified?:number[];nativePostRead?:"missing"|"censored"|"malformed"|"duplicate"|"error"|"null";deleteMode?:"success"|"retained"|"malformed"|"reused";policy?:"restricted"|"preDrift"|"postDrift";
  secondCell?:unknown;cellType?:"Choice"|"ChoiceList"|"Int"|"Bool"|"Numeric"|"Ref:Targets"|"RefList:Targets"|"Date"|"DateTime:Europe/Paris"|"DateTime:UTC"|"DateTime:Asia/Kolkata"; reverseCol?:number; targetDrift?:boolean};
function harness(options:Options={}){
  let reads=0,schemaReads=0,ownerProofs=0,policyReads=0;
  const removed=new Set<number>();
  let cells:Record<string,unknown>={Name:"A",Qty:1,Untouched:"sentinel"};
  if(Object.hasOwn(options,"cell"))cells.Qty=options.cell;
  let second:Record<string,unknown>={Name:"B",Qty:3,Untouched:"other"};
  if(Object.hasOwn(options,"secondCell"))second.Qty=options.secondCell;
  const writes:unknown[]=[];
  const inner={
    nativeLookupQualified:options.nativeLookupQualified??true,
    maxWriteRecords:options.writeLimit??16,writeBatchRecords:options.batchLimit??16,
    assertDocumentOwner:async()=>{ownerProofs++;if(options.ownerDenied)throw Error("Owner required");},
    hasUnrestrictedBootstrapPolicy:async()=>{
      policyReads++;
      return options.policy!=="restricted"&&!(options.policy==="preDrift"&&policyReads>=2)&&
        !(options.policy==="postDrift"&&policyReads>=3);
    },
    listTables:async()=>{
      schemaReads++;
      return {tables:[{id:"Items",fields:{tableRef:options.drift==="schema"&&schemaReads===2||
        options.drift==="postSchema"&&schemaReads===3?2:1,summarySourceTable:options.summary?1:0,onDemand:false},
        columns:[
          {id:"Name",fields:{colRef:10,type:"Text",isFormula:false,formula:""}},
          {id:"Untouched",fields:{colRef:13,type:"Text",isFormula:false,formula:""}},
          {id:"Qty",fields:{colRef:(options.drift==="column"&&schemaReads===2||
            options.drift==="duringRowRead"&&reads>=2)?12:11,type:options.cellType??"Int",isFormula:options.formula??false,formula:options.trigger?"1":"",reverseCol:options.reverseCol??0}}
        ]},{id:"Targets",fields:{tableRef:options.targetDrift&&schemaReads>=2?4:3,summarySourceTable:0,onDemand:false},columns:[]}]};
    },
    queryRecords:async(_id:string,_table:string,query:unknown)=>{
      reads++;
      assert.deepEqual(query,{filter:{id:options.batch?[9,7]:[7]},limit:options.batch?2:1,hidden:false,cellFormat:"typed"});
      if(options.drift==="values"&&reads===2)cells.Qty=3;
      if(options.drift==="postRead"&&reads===3)throw Error("PRIVATE_READ");
      if(reads===3&&options.nativePostRead){
        const row={id:7,fields:{...cells}};
        switch(options.nativePostRead){
          case "missing":return {records:[]};
          case "malformed":return {records:null};
          case "duplicate":return {records:[row,row]};
          case "censored":return {records:[{...row,fields:{Name:["C"]}}]};
          case "error":return {records:[{...row,fields:{Name:["E","Private"]}}]};
          case "null":return {records:[{...row,fields:{Name:null}}]};
        }
      }
      if(options.missing)return {records:[]};
      if(options.deleteMode==="malformed"&&reads===3)return {records:null};
      if(options.deleteMode&&removed.size>0)return {records:options.deleteMode==="reused"?
        [{id:7,fields:{Name:"replacement",Qty:99}}]:
        [{id:7,fields:{...cells}},...(options.batch?[{id:9,fields:{...second}}]:[])].filter(row=>!removed.has(row.id))};
      const row={id:options.unexpected?8:7,fields:{...cells}};
      return {records:options.duplicate?[row,row]:options.batch?[row,{id:9,fields:{...second}}]:[row]};
    },
    updateConditionallyReconciledRecords:async(_id:string,_table:string,rows:{id:number;expected:Record<string,unknown>;fields:Record<string,unknown>}[])=>{
      writes.push(rows.length===1?[rows[0]!.id,rows[0]!.expected,rows[0]!.fields]:rows);
      if(options.dispatch==="uncertain")throw new GristTransportError("Response lost","UNCERTAIN");
      if(options.dispatch==="refusal")throw new GristApiError("Native refusal",400,"PRIVATE_BODY","NOT_APPLIED");
      const matched:number[]=[];
      for(const row of rows){
        const skip=options.nativeMatch==="skipped"||options.nativeBatchSkip?.includes(row.id);
        const change=skip?{Name:"concurrent"}:options.drift==="postValues"||options.nativeBatchUnverified?.includes(row.id)?{}:row.fields;
        if(row.id===7)cells={...cells,...change};
        else if(row.id===9)second={...second,...change};
        if(!skip)matched.push(row.id);
      }
      return matched;
    },
    deleteReconciledRecords:async(_id:string,_table:string,ids:number[])=>{
      writes.push(ids);
      if(options.dispatch==="refusal")throw new GristApiError("Native refusal",400,"PRIVATE_BODY","NOT_APPLIED");
      if(options.dispatch==="uncertain")throw new UncertainWriteError("deleteRecords",0,0,1,ids.length,0,0,[],
        new GristTransportError("Response lost","UNCERTAIN"));
      if(options.deleteMode!=="retained")ids.forEach(id=>removed.add(id));
    },
    updateReconciledRecords:async(_id:string,_table:string,records:{id:number;fields:Record<string,unknown>}[])=>{
      writes.push(records);
      if(options.dispatch==="refusal")throw new GristApiError("Native refusal",400,"PRIVATE_BODY","NOT_APPLIED");
      if(options.dispatch==="uncertain")throw new UncertainWriteError("updateRecords",0,0,1,records.length,0,0,[],
        new GristTransportError("Response lost","UNCERTAIN"));
      if(options.drift!=="postValues")for(const row of records){
        const fields={...row.fields};
        if(options.cellType==="Ref:Targets"&&Object.hasOwn(fields,"Qty"))fields.Qty=["R","Targets",fields.Qty];
        if(options.cellType==="RefList:Targets"&&Array.isArray(fields.Qty))fields.Qty=["r","Targets",fields.Qty.slice(1)];
        if(typeof fields.Qty==="number"&&options.cellType==="Date")fields.Qty=["d",fields.Qty];
        if(typeof fields.Qty==="number"&&options.cellType?.startsWith("DateTime:"))
          fields.Qty=["D",fields.Qty,options.cellType.slice(9)];
        if(row.id===7)cells={...cells,...fields};
        else if(row.id===9)second={...second,...fields};
      }
      return {tableId:"Items",recordIds:records.map(row=>row.id),updated:true};
    }
  } as unknown as GristService;
  const auth={assertDocumentAllowed:async(_principal:Principal,id:string,capability:string)=>{
    assert.equal(capability,"doc:write");
    if(options.grantDenied)throw Error("Grant denied");
    return id;
  }} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"request",record:()=>undefined} as unknown as AuditLogger;
  const principal={id:"synthetic",transport:"mcp",grants:[]} as unknown as Principal;
  const service=new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter);
  return {service,state:()=>({reads,schemaReads,ownerProofs,writes,cells,second,policyReads})};
}
const expected={Name:"A",Qty:1},desired={Name:"A",Qty:2};
const run=(h:ReturnType<typeof harness>)=>h.service.reconcileRecord("doc","Items",7,expected,desired);

test("reconcile dispatches only changed cells, verifies native identity and avoids repeated writes",async()=>{
  const h=harness();
  assert.deepEqual(await run(h),{documentId:"doc",tableId:"Items",recordId:7,changed:true,persistedRecordVerified:true});
  assert.deepEqual(h.state().writes,[[{id:7,fields:{Qty:2}}]]);
  assert.equal(h.state().cells.Untouched,"sentinel");
  assert.deepEqual(await run(h),{documentId:"doc",tableId:"Items",recordId:7,changed:false,persistedRecordVerified:true});
  assert.equal(h.state().writes.length,1);
});

test("reconcile refuses authorization, missing/ambiguous rows, opaque cells and stale preflight before write",async()=>{
  for(const options of [
    {ownerDenied:true},{grantDenied:true},{missing:true},{duplicate:true},{unexpected:true},
    {cell:["C"]},{cell:["E","Private"]},{cell:null},{cell:"1"},{cell:99},
    {formula:true},{trigger:true},{summary:true},{drift:"schema"},{drift:"column"},
    {drift:"duringRowRead"},{drift:"values"}
  ] as Options[]){
    const h=harness(options);
    await assert.rejects(run(h));
    assert.equal(h.state().writes.length,0);
  }
  const h=harness();
  await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:1},{Name:"B"}));
  await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:1},{Qty:["C"]}));
  assert.equal(h.state().ownerProofs,0);
});

test("reconcile distinguishes acknowledged failed verification from uncertain and definitely refused dispatch",async()=>{
  for(const drift of ["postSchema","postValues","postRead"] as const){
    const h=harness({drift});
    await assert.rejects(run(h),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.code,"write_verification_failed");
      assert.equal(body.effectState,"APPLIED");
      assert.equal(body.postconditionVerified,false);
      assert.equal(body.retryWholeOperation,false);
      assert.doesNotMatch(JSON.stringify(body),/PRIVATE_READ|sentinel/);
      return true;
    });
    assert.equal(h.state().writes.length,1);
  }
  for(const dispatch of ["refusal","uncertain"] as const){
    const h=harness({dispatch});
    await assert.rejects(run(h),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.code,dispatch==="refusal"?"grist_upstream":"uncertain_write");
      assert.doesNotMatch(JSON.stringify(body),/PRIVATE_BODY/);
      if(dispatch==="uncertain")assert.equal(body.retryWholeOperation,false);
      return true;
    });
    assert.equal(h.state().reads,2);
  }
});


test("partly desired state patches only remaining values; one third value refuses all changes",async()=>{
  const mixed=harness();
  await mixed.service.reconcileRecord("doc","Items",7,{Name:"Previous",Qty:1},{Name:"A",Qty:2});
  assert.deepEqual(mixed.state().writes,[[{id:7,fields:{Qty:2}}]]);
  const conflict=harness({cell:9});
  await assert.rejects(conflict.service.reconcileRecord("doc","Items",7,
    {Name:"A",Qty:1},{Name:"B",Qty:2}),/conflict/);
  assert.deepEqual(conflict.state().writes,[]);
  assert.equal(conflict.state().cells.Name,"A");
  // Even an already-desired row cannot prove stable identity after replacement.
  const noop=harness({cell:2,drift:"column"});
  await assert.rejects(run(noop),/schema changed/);
  assert.deepEqual(noop.state().writes,[]);
});


const batchRows=[
  {recordId:9,expected:{Name:"B",Qty:3},fields:{Name:"B",Qty:4}},
  {recordId:7,expected:{Name:"A",Qty:1},fields:{Name:"A",Qty:2}}
];
const runBatch=(h:ReturnType<typeof harness>,rows=batchRows)=>h.service.reconcileRecords("doc","Items",rows);

test("homogeneous reconciliation verifies request-order rows with one differential native patch",async()=>{
  const h=harness({batch:true});
  assert.deepEqual(await runBatch(h),{documentId:"doc",tableId:"Items",recordIds:[9,7],
    updatedRecordIds:[9,7],changed:true,persistedRecordsVerified:true});
  assert.deepEqual(h.state().writes,[[{id:9,fields:{Qty:4}},{id:7,fields:{Qty:2}}]]);
  assert.equal(h.state().cells.Untouched,"sentinel");
  assert.equal(h.state().second.Untouched,"other");
  assert.deepEqual(await runBatch(h),{documentId:"doc",tableId:"Items",recordIds:[9,7],
    updatedRecordIds:[],changed:false,persistedRecordsVerified:true});
  assert.equal(h.state().writes.length,1);
  const partlyDone=harness({batch:true,secondCell:4,batchLimit:1});
  assert.deepEqual(await runBatch(partlyDone),{documentId:"doc",tableId:"Items",recordIds:[9,7],
    updatedRecordIds:[7],changed:true,persistedRecordsVerified:true});
  assert.deepEqual(partlyDone.state().writes,[[{id:7,fields:{Qty:2}}]]);
});

test("whole batch planning refuses conflicts and deployment bounds, preserves heterogeneous diffs",async()=>{
  for(const options of [{batchLimit:1},{writeLimit:1},{secondCell:99},{secondCell:["C"]},
    {missing:true},{duplicate:true},{unexpected:true},{ownerDenied:true},{grantDenied:true},
    {drift:"duringRowRead"}] as Options[]){
    const h=harness({batch:true,...options});
    await assert.rejects(runBatch(h));
    assert.deepEqual(h.state().writes,[]);
  }
  const h=harness({batch:true});
  const heterogeneous=[batchRows[0]!,{recordId:7,expected:{Name:"A",Qty:1},
    fields:{Name:"C",Qty:1}}];
  assert.deepEqual(await runBatch(h,heterogeneous),{documentId:"doc",tableId:"Items",
    recordIds:[9,7],updatedRecordIds:[9,7],changed:true,persistedRecordsVerified:true});
  assert.deepEqual(h.state().writes,[[{id:9,fields:{Qty:4}},{id:7,fields:{Name:"C"}}]]);
  assert.equal((await runBatch(h,heterogeneous) as {changed:boolean}).changed,false);
  await assert.rejects(runBatch(h,[batchRows[0]!,batchRows[0]!]),/distinct/);
  assert.equal(h.state().writes.length,1);
});

test("preview shares the differential plan and returns only pending IDs without dispatch",async()=>{
  const h=harness({batch:true,secondCell:4,batchLimit:1});
  const preview=()=>h.service.reconcileRecords("doc","Items",batchRows,{preview:true});
  assert.deepEqual(await preview(),{documentId:"doc",tableId:"Items",preview:true,recordIds:[9,7],
    pendingChanges:[{recordId:7,columnIds:["Qty"]}]});
  assert.deepEqual(h.state().writes,[]);
  assert.deepEqual((await runBatch(h) as {updatedRecordIds:number[]}).updatedRecordIds,[7]);
  assert.deepEqual((await preview() as {pendingChanges:unknown[]}).pendingChanges,[]);
  assert.equal(h.state().writes.length,1);
});

test("preview refuses the same authority, value, identity and write limits",async()=>{
  for(const options of [{batchLimit:1},{secondCell:99},{secondCell:["C"]},{grantDenied:true},
    {ownerDenied:true},{drift:"values"},{drift:"column"}] as Options[]){
    const h=harness({batch:true,...options});
    await assert.rejects(h.service.reconcileRecords("doc","Items",batchRows,{preview:true}));
    assert.deepEqual(h.state().writes,[]);
  }
  for(const policy of ["restricted","preDrift",undefined] as const){
    const h=harness({policy});
    const preview=h.service.reconcileRecord("doc","Items",7,{Name:"A"},{Name:"B"},
      {requireNativeMatch:true,preview:true});
    if(policy)await assert.rejects(preview,/unrestricted/);
    else assert.deepEqual(await preview,{documentId:"doc",tableId:"Items",preview:true,
      recordIds:[7],pendingChanges:[{recordId:7,columnIds:["Name"]}]});
    assert.deepEqual(h.state().writes,[]);
  }
});

test("batch acknowledgement is not proof of verified postconditions; uncertainty retains native count",async()=>{
  const h=harness({batch:true,drift:"postValues"});
  await assert.rejects(runBatch(h),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(body.operation,"reconcile_records");
    assert.equal(body.effectState,"APPLIED");
    assert.equal(body.postconditionVerified,false);
    assert.deepEqual(body.acknowledgedRecordIds,[9,7]);
    assert.equal(body.retryWholeOperation,false);
    return true;
  });
  const uncertain=harness({batch:true,secondCell:4,dispatch:"uncertain"});
  await assert.rejects(runBatch(uncertain),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(body.code,"uncertain_write");
    assert.equal(body.uncertainItems,1);
    assert.equal(body.operation,"reconcile_records");
    assert.deepEqual(body.attemptedRecordIds,[7]);
    assert.equal(body.retryWholeOperation,false);
    assert.equal(body.acknowledgedRecordIds,undefined);
    return true;
  });
  assert.deepEqual(uncertain.state().writes,[[{id:7,fields:{Qty:2}}]]);
});


test("stored Choice and ChoiceList data share exact comparison, including list order and native empty",async()=>{
  const choice=harness({cellType:"Choice",cell:"retired"});
  await choice.service.reconcileRecord("doc","Items",7,{Qty:"retired"},{Qty:"active"});
  assert.deepEqual(choice.state().writes,[[{id:7,fields:{Qty:"active"}}]]);
  const list=harness({cellType:"ChoiceList",cell:["L","A","B"]});
  const reconcile=(expected:unknown,desired:unknown)=>list.service.reconcileRecord(
    "doc","Items",7,{Qty:expected},{Qty:desired});
  assert.equal((await reconcile(["L","A","B"],["L","A","B"]) as {changed:boolean}).changed,false);
  assert.deepEqual(list.state().writes,[]);
  await reconcile(["L","A","B"],["L","B","A"]);
  assert.deepEqual(list.state().writes,[[{id:7,fields:{Qty:["L","B","A"]}}]]);
  await assert.rejects(reconcile(["L","A","B"],["L","C"]),/conflict/);
  await reconcile(["L","B","A"],["L"]);
  assert.deepEqual(list.state().cells.Qty,["L"]);
  assert.equal((await reconcile(["L","B","A"],["L"]) as {changed:boolean}).changed,false);
  await reconcile(["L"],["L","A"]);
  assert.deepEqual(list.state().cells.Qty,["L","A"]);
});

test("reconciliation refuses noncanonical, protected, duplicate or wrong-type list cells before dispatch",async()=>{
  for(const value of [null,[],["L","A","A"],["L",4],["L",["L","A"]],["L",""],["C"],["E","PRIVATE"],["r","Items",[0]],["L",...Array.from({length:65},(_,i)=>String(i))],["L","x".repeat(121)]]){
    const h=harness({cellType:"ChoiceList",cell:value});
    await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:["L","A"]},{Qty:["L"]}));
    assert.deepEqual(h.state().writes,[]);
    const valid=harness({cellType:"ChoiceList",cell:["L","A"]});
    await assert.rejects(valid.service.reconcileRecord("doc","Items",7,{Qty:["L","A"]},{Qty:value}));
    assert.equal(valid.state().ownerProofs,value===null?1:0);
    assert.deepEqual(valid.state().writes,[]);
  }
  for(const cellType of ["Choice","Int"] as const){
    const h=harness({cellType,cell:cellType==="Choice"?"A":1});
    await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:h.state().cells.Qty},{Qty:["L"]}));
    assert.deepEqual(h.state().writes,[]);
  }
});

test("homogeneous lists compare by value and omit already-desired rows",async()=>{
  const h=harness({batch:true,cellType:"ChoiceList",cell:["L","A"],secondCell:["L","B"]});
  const rows=[
    {recordId:9,expected:{Qty:["L","C"]},fields:{Qty:["L","B"]}},
    {recordId:7,expected:{Qty:["L","A"]},fields:{Qty:["L"]}}
  ];
  assert.deepEqual(await h.service.reconcileRecords("doc","Items",rows),{
    documentId:"doc",tableId:"Items",recordIds:[9,7],updatedRecordIds:[7],
    changed:true,persistedRecordsVerified:true});
  assert.deepEqual(h.state().writes,[[{id:7,fields:{Qty:["L"]}}]]);
});

test("reconcile unpaired native references by exact typed identity and compact PATCH",async()=>{
  const h=harness({cellType:"Ref:Targets",cell:["R","Targets",1]});
  const run=(expected:unknown,desired:unknown)=>h.service.reconcileRecord("doc","Items",7,{Qty:expected},{Qty:desired});
  await run(["R","Targets",1],["R","Targets",2]);
  assert.deepEqual(h.state().writes,[[{id:7,fields:{Qty:2}}]]);
  assert.equal((await run(["R","Targets",1],["R","Targets",2]) as {changed:boolean}).changed,false);
  await run(["R","Targets",2],["R","Targets",0]);
  assert.deepEqual(h.state().cells.Qty,["R","Targets",0]);
  const list=harness({cellType:"RefList:Targets",cell:["r","Targets",[1,2]]});
  await list.service.reconcileRecord("doc","Items",7,{Qty:["r","Targets",[1,2]]},{Qty:["r","Targets",[2,1]]});
  assert.deepEqual(list.state().writes,[[{id:7,fields:{Qty:["L",2,1]}}]]);
  await list.service.reconcileRecord("doc","Items",7,{Qty:["r","Targets",[2,1]]},{Qty:["r","Targets",[]]});
  assert.deepEqual(list.state().cells.Qty,["r","Targets",[]]);
});
test("reference reconciliation refuses wrong destination, reciprocal ownership and replaced destination",async()=>{
  for(const options of [{reverseCol:12},{targetDrift:true},{cell:["R","Other",1]}] as Options[]){
    const h=harness({cellType:"Ref:Targets",cell:["R","Targets",1],...options});
    await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:["R","Targets",1]},{Qty:["R","Targets",2]}));
    assert.deepEqual(h.state().writes,[]);
  }
  const h=harness({cellType:"Ref:Targets",cell:["R","Targets",1]});
  await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:["R","Targets",1]},{Qty:["R","Other",2]}));
  assert.deepEqual(h.state().writes,[]);
});


test("sparse reconciliation checks only row-local targets, without padding or weakening conflicts",async()=>{
  const rows=[
    {recordId:9,expected:{Name:"B"},fields:{Name:"C"}},
    {recordId:7,expected:{Qty:1},fields:{Qty:2}}
  ];
  const h=harness({batch:true,secondCell:["C"]});
  const run=()=>h.service.reconcileRecords("doc","Items",rows);
  assert.deepEqual(await run(),{documentId:"doc",tableId:"Items",recordIds:[9,7],
    updatedRecordIds:[9,7],changed:true,persistedRecordsVerified:true});
  assert.deepEqual(h.state().writes,[[{id:9,fields:{Name:"C"}},{id:7,fields:{Qty:2}}]]);
  assert.deepEqual(h.state().second.Qty,["C"]);
  assert.equal(h.state().cells.Name,"A");
  assert.equal((await run() as {changed:boolean}).changed,false);
  for(const options of [{cell:["C"]},{cell:99},{drift:"column"},{drift:"duringRowRead"}] as Options[]){
    const blocked=harness({batch:true,...options});
    await assert.rejects(blocked.service.reconcileRecords("doc","Items",rows));
    assert.deepEqual(blocked.state().writes,[]);
  }
  const invalid=harness({batch:true});
  const fields=Object.fromEntries(Array.from({length:32},(_,i)=>["Col"+i,i]));
  await assert.rejects(invalid.service.reconcileRecords("doc","Items",[
    {recordId:9,expected:fields,fields},{recordId:7,expected:{Qty:1},fields:{Qty:2}}
  ]),/32-column union/);
  assert.equal(invalid.state().ownerProofs,0);
});

test("temporal reconciliation compares exact typed values and translates only numeric storage or empty null",async()=>{
  for(const [cellType,old,next] of [
    ["Date",["d",-86400],["d",0]],
    ["DateTime:Europe/Paris",["D",1774744200,"Europe/Paris"],["D",1774747800.25,"Europe/Paris"]],
    ["DateTime:UTC",["D",-1,"UTC"],["D",0,"UTC"]],
    ["DateTime:Asia/Kolkata",["D",0,"Asia/Kolkata"],["D",1.5,"Asia/Kolkata"]]
  ] as const){
    const h=harness({cellType,cell:old});
    const run=(expected:unknown,desired:unknown)=>h.service.reconcileRecord("doc","Items",7,{Qty:expected},{Qty:desired});
    await run(old,next);
    assert.deepEqual(h.state().writes,[[{id:7,fields:{Qty:next[1]}}]]);
    assert.equal((await run(old,next) as {changed:boolean}).changed,false);
    await assert.rejects(run(old,null),/conflict/);
    await run(next,null);
    assert.equal(h.state().cells.Qty,null);
    assert.equal((await run(next,null) as {changed:boolean}).changed,false);
    await run(null,old);
    assert.deepEqual(h.state().cells.Qty,old);
  }
});
test("temporal tags, null and timezone mismatch fail closed outside matching native columns",async()=>{
  for(const [cellType,cell,desired] of [
    ["Int",1,null],["Date",["d",0],1],["Date",["d",0],["D",1,"UTC"]],
    ["DateTime:UTC",["D",0,"UTC"],["D",1,"Europe/Paris"]],
    ["DateTime:UTC",["D",0,"Europe/Paris"],["D",1,"UTC"]],
    ["Date",["C"],["d",1]],["Date",["d",0],["d",253402300800]],
    ["Date",["d",0],["d",-62135596801]],["Date",["d",0],["d",-0]]
  ] as const){
    const h=harness({cellType,cell});
    const expected=cellType==="DateTime:UTC"?["D",0,"UTC"]:cellType==="Date"?["d",0]:1;
    await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:expected},{Qty:desired}));
    assert.deepEqual(h.state().writes,[]);
  }
});

test("verified deletion reuses exact typed expectations, refuses replay and preserves explicit ID order",async()=>{
  const h=harness({batch:true,deleteMode:"success"});
  const rows=[{recordId:9,expected:{Qty:3}},{recordId:7,expected:{Name:"A"}}];
  assert.deepEqual(await h.service.deleteVerifiedRecords("doc","Items",rows),{
    documentId:"doc",tableId:"Items",changed:true,recordIds:[9,7],deletedRecordIds:[9,7],persistedAbsenceVerified:true});
  assert.deepEqual(h.state().writes,[[9,7]]);
  assert.equal(h.state().policyReads,3);
  await assert.rejects(h.service.deleteVerifiedRecords("doc","Items",rows));
  assert.equal(h.state().writes.length,1);
});
test("verified deletion refuses absent, stale, protected, unauthorized or oversized targets without dispatch",async()=>{
  for(const options of [{missing:true},{duplicate:true},{unexpected:true},{cell:["C"]},{cell:99},{formula:true},
    {trigger:true},{summary:true},{ownerDenied:true},{grantDenied:true},{drift:"schema"},{drift:"values"},
    {policy:"restricted"},{policy:"preDrift"},{batchLimit:0}] as Options[]){
    const h=harness({...options,deleteMode:"success"});
    await assert.rejects(h.service.deleteVerifiedRecords("doc","Items",[{recordId:7,expected}]));
    assert.deepEqual(h.state().writes,[]);
  }
  const h=harness({batch:true,deleteMode:"success",writeLimit:1});
  await assert.rejects(h.service.deleteVerifiedRecords("doc","Items",[{recordId:9,expected:{Qty:3}},{recordId:7,expected}]));
  assert.deepEqual(h.state().writes,[]);
});
test("verified deletion distinguishes native acknowledgement from uncertain dispatch and never retries",async()=>{
  for(const options of [{deleteMode:"retained"},{deleteMode:"malformed"},{deleteMode:"reused"},
    {deleteMode:"success",policy:"postDrift"},{deleteMode:"success",drift:"postSchema"},
    {deleteMode:"success",drift:"postRead"},{deleteMode:"success",dispatch:"uncertain"}] as Options[]){
    const h=harness(options);
    await assert.rejects(h.service.deleteVerifiedRecords("doc","Items",[{recordId:7,expected}]),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.operation,"delete_verified_records");
      assert.equal(body.code,options.dispatch==="uncertain"?"uncertain_write":"write_verification_failed");
      assert.equal(body.retryWholeOperation,false);
      assert.deepEqual(options.dispatch==="uncertain"?body.attemptedRecordIds:body.acknowledgedRecordIds,[7]);
      return true;
    });
    assert.deepEqual(h.state().writes,[[7]]);
  }
});

test("explicit native Text match shares reconciliation and does not fall back",async()=>{
  const h=harness();
  const match=()=>h.service.reconcileRecord("doc","Items",7,{Name:"A"},{Name:"B"},{requireNativeMatch:true});
  assert.deepEqual(await match(),{documentId:"doc",tableId:"Items",recordId:7,changed:true,
    persistedRecordVerified:true,nativeMatch:"matched"});
  assert.deepEqual(h.state().writes,[[7,{Name:"A"},{Name:"B"}]]);
  assert.equal(h.state().policyReads,3);
  assert.deepEqual(await match(),{documentId:"doc",tableId:"Items",recordId:7,changed:false,
    persistedRecordVerified:true,nativeMatch:"not_dispatched"});
  assert.equal(h.state().writes.length,1);
  assert.equal(h.state().cells.Untouched,"sentinel");
  for(const options of [{policy:"restricted"},{policy:"preDrift"},{ownerDenied:true},{grantDenied:true},
    {missing:true},{duplicate:true},{drift:"schema"}] as Options[]){
    const q=harness(options);
    await assert.rejects(q.service.reconcileRecord("doc","Items",7,{Name:"A"},{Name:"B"},{requireNativeMatch:true}));
    assert.deepEqual(q.state().writes,[]);
  }
  const q=harness();
  for(const [expected,fields] of [[{Name:"A",Qty:1},{Name:"B",Qty:"2"}],
    [{Qty:1},{Qty:2147483648}],[{self:"A"},{self:"B"}]] as [Record<string,unknown>,Record<string,unknown>][])
    await assert.rejects(q.service.reconcileRecord("doc","Items",7,expected,fields,{requireNativeMatch:true}));
  assert.deepEqual(q.state().writes,[]);
});

test("native Text match preserves skipped, acknowledged-unverified and uncertain distinctions",async()=>{
  for(const options of [{nativeMatch:"skipped"},{dispatch:"uncertain"},{drift:"postValues"}] as Options[]){
    const h=harness(options);
    await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Name:"A"},{Name:"B"},{requireNativeMatch:true}),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      const skipped=options.nativeMatch==="skipped";
      const uncertain=options.dispatch==="uncertain";
      assert.equal(body.code,uncertain?"uncertain_write":skipped?"record_match_conflict":"write_verification_failed");
      assert.equal(body.effectState,uncertain?"UNCERTAIN":skipped?"NOT_APPLIED":"APPLIED");
      assert.equal(body.retryWholeOperation,false);
      assert.equal(body.operation,"reconcile_record");
      if(uncertain)assert.deepEqual(body.attemptedRecordIds,[7]);
      else if(!skipped)assert.deepEqual(body.acknowledgedRecordIds,[7]);
      else assert.equal(body.recordId,7);
      return true;
    });
    assert.deepEqual(h.state().writes,[[7,{Name:"A"},{Name:"B"}]]);
  }
});

test("native Text match withholds both acknowledgement outcomes when visibility is not corroborated",async()=>{
  for(const options of [{policy:"postDrift"},{drift:"postSchema"},{drift:"postRead"},
    ...(["missing","censored","malformed","duplicate","error","null"] as const).map(nativePostRead=>({nativePostRead}))] as Options[]){
    const bodies:unknown[]=[];
    for(const nativeMatch of ["matched","skipped"] as const){
      const h=harness({...options,nativeMatch});
      await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Name:"A"},{Name:"B"},{requireNativeMatch:true}),error=>{
        const body=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(body.code,"uncertain_write");
        assert.equal(body.effectState,"UNCERTAIN");
        assert.deepEqual(body.attemptedRecordIds,[7]);
        assert.equal(body.acknowledgedRecordIds,undefined);
        assert.equal(body.retryWholeOperation,false);
        bodies.push(body);
        return true;
      });
      assert.deepEqual(h.state().writes,[[7,{Name:"A"},{Name:"B"}]]);
    }
    assert.deepEqual(bodies[0],bodies[1]);
  }
});

test("native Text conjunction guards already-desired fields without rewriting them",async()=>{
  const h=harness();
  const match=()=>h.service.reconcileRecord("doc","Items",7,
    {Name:"A",Untouched:"previous"},{Name:"B",Untouched:"sentinel"},{requireNativeMatch:true});
  assert.deepEqual(await match(),{documentId:"doc",tableId:"Items",recordId:7,changed:true,
    persistedRecordVerified:true,nativeMatch:"matched"});
  assert.deepEqual(h.state().writes,[[7,{Name:"A",Untouched:"sentinel"},{Name:"B"}]]);
  assert.equal(h.state().cells.Untouched,"sentinel");
  assert.deepEqual(await match(),{documentId:"doc",tableId:"Items",recordId:7,changed:false,
    persistedRecordVerified:true,nativeMatch:"not_dispatched"});
  const skipped=harness({nativeMatch:"skipped"});
  await assert.rejects(skipped.service.reconcileRecord("doc","Items",7,
    {Name:"A",Untouched:"sentinel"},{Name:"B",Untouched:"sentinel"},{requireNativeMatch:true}),
    error=>JSON.parse(errorResult(error).content[0]!.text).effectState==="NOT_APPLIED");
  assert.deepEqual(skipped.state().writes,[[7,{Name:"A",Untouched:"sentinel"},{Name:"B"}]]);
});

test("conditional batch shares sparse guards, preview, verified replay and policy",async()=>{
  const rows=[
    {recordId:9,expected:{Name:"B",Untouched:"old"},fields:{Name:"C",Untouched:"other"}},
    {recordId:7,expected:{Untouched:"sentinel"},fields:{Untouched:"new"}}
  ];
  const h=harness({batch:true});
  const run=(preview=false)=>h.service.reconcileRecords("doc","Items",rows,{requireNativeMatch:true,preview});
  assert.deepEqual(await run(true),{documentId:"doc",tableId:"Items",preview:true,recordIds:[9,7],
    pendingChanges:[{recordId:9,columnIds:["Name"]},{recordId:7,columnIds:["Untouched"]}]});
  assert.deepEqual(h.state().writes,[]);
  assert.deepEqual(await run(),{documentId:"doc",tableId:"Items",changed:true,nativeMatch:"matched",
    recordIds:[9,7],updatedRecordIds:[9,7],persistedRecordsVerified:true});
  assert.deepEqual(h.state().writes,[[{id:9,expected:{Name:"B",Untouched:"other"},fields:{Name:"C"}},
    {id:7,expected:{Untouched:"sentinel"},fields:{Untouched:"new"}}]]);
  assert.deepEqual(await run(),{documentId:"doc",tableId:"Items",changed:false,nativeMatch:"not_dispatched",
    recordIds:[9,7],updatedRecordIds:[],persistedRecordsVerified:true});
  for(const options of [{policy:"restricted"},{policy:"preDrift"},{ownerDenied:true},{batchLimit:1}] as Options[]){
    const q=harness({batch:true,...options});
    await assert.rejects(q.service.reconcileRecords("doc","Items",rows,{requireNativeMatch:true}));
    assert.deepEqual(q.state().writes,[]);
  }
});

test("conditional batch preserves exact mixed slots, acknowledgement and readback boundaries",async()=>{
  const rows=[
    {recordId:9,expected:{Name:"B"},fields:{Name:"C"}},
    {recordId:7,expected:{Name:"A"},fields:{Name:"D"}}
  ];
  const cases=[
    {options:{nativeBatchSkip:[7]},code:"partial_write",state:"PARTIALLY_APPLIED",ack:[9],skip:[7],verified:[9],unverified:[]},
    {options:{nativeBatchSkip:[7],nativeBatchUnverified:[9]},code:"partial_write",state:"PARTIALLY_APPLIED",ack:[9],skip:[7],verified:[],unverified:[9]},
    {options:{nativeBatchSkip:[7,9]},code:"record_match_conflict",state:"NOT_APPLIED",ack:[],skip:[9,7],verified:[],unverified:[]},
    {options:{nativeBatchUnverified:[9]},code:"write_verification_failed",state:"APPLIED",ack:[9,7],skip:[],verified:[7],unverified:[9]}
  ];
  for(const c of cases){
    const h=harness({batch:true,...c.options});
    await assert.rejects(h.service.reconcileRecords("doc","Items",rows,{requireNativeMatch:true}),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.deepEqual(body,{code:c.code,error:"Native conditional batch did not fully reconcile",
        operation:"reconcile_records",effectState:c.state,acknowledgedRecordIds:c.ack,skippedRecordIds:c.skip,
        verifiedRecordIds:c.verified,unverifiedRecordIds:c.unverified,notDispatchedRecordIds:[],
        postconditionVerified:false,retryWholeOperation:false});
      return true;
    });
  }
  for(const options of [{policy:"postDrift"},{drift:"postSchema"},{dispatch:"uncertain"},{nativePostRead:"censored"}] as Options[]){
    const h=harness({batch:true,nativeBatchSkip:[7],...options});
    await assert.rejects(h.service.reconcileRecords("doc","Items",rows,{requireNativeMatch:true}),error=>{
      const body=JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.code,"uncertain_write");
      assert.deepEqual(body.attemptedRecordIds,[9,7]);
      assert.equal(body.uncertainItems,2);
      assert.equal(body.acknowledgedRecordIds,undefined);
      assert.equal(body.skippedRecordIds,undefined);
      return true;
    });
  }
  const h=harness({batch:true,nativeBatchSkip:[9]});
  await assert.rejects(h.service.reconcileRecords("doc","Items",[rows[0]!,
    {recordId:7,expected:{Name:"A"},fields:{Name:"A"}}],{requireNativeMatch:true}),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.deepEqual(body.skippedRecordIds,[9]);
    assert.deepEqual(body.notDispatchedRecordIds,[7]);
    return body.effectState==="NOT_APPLIED";
  });
  const uncertain=harness({batch:true,policy:"postDrift"});
  await assert.rejects(uncertain.service.reconcileRecords("doc","Items",[rows[0]!,
    {recordId:7,expected:{Name:"A"},fields:{Name:"A"}}],{requireNativeMatch:true}),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.deepEqual(body.attemptedRecordIds,[9]);
    return body.uncertainItems===1;
  });
});

test("conditional matching admits qualified scalar domains, retaining exact native types",async()=>{
  for(const {cellType,old,next} of [
    {cellType:"Choice",old:"Ready",next:"Done"},
    {cellType:"Bool",old:false,next:true},
    {cellType:"Int",old:-2147483648,next:2147483647},
    {cellType:"Numeric",old:1.25,next:-2.5}
  ] as const){
    const h=harness({cellType,cell:old});
    const run=()=>h.service.reconcileRecord("doc","Items",7,
      {Name:"A",Qty:old},{Name:"A",Qty:next},{requireNativeMatch:true});
    assert.deepEqual(await run(),{documentId:"doc",tableId:"Items",recordId:7,changed:true,
      persistedRecordVerified:true,nativeMatch:"matched"});
    assert.deepEqual(h.state().writes,[[7,{Name:"A",Qty:old},{Qty:next}]]);
    assert.deepEqual(await run(),{documentId:"doc",tableId:"Items",recordId:7,changed:false,
      persistedRecordVerified:true,nativeMatch:"not_dispatched"});
  }
  for(const {cellType,old,next} of [
    {cellType:"Int",old:2147483648,next:1},
    {cellType:"Int",old:1,next:-2147483649},
    {cellType:"Int",old:1,next:1.5},
    {cellType:"Numeric",old:1,next:-0},
    {cellType:"Bool",old:1,next:0},
    {cellType:"Choice",old:"Ready",next:2},
    {cellType:"Date",old:["d",0],next:["d",86400]},
    {cellType:"ChoiceList",old:["L","A"],next:["L","B"]}
  ] as const){
    const h=harness({cellType,cell:old});
    await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Qty:old},{Qty:next},{requireNativeMatch:true}));
    assert.deepEqual(h.state().writes,[]);
  }
});

test("conditional scalar batch preserves mixed typed guards and uncertain disclosure",async()=>{
  const rows=[{recordId:9,expected:{Name:"B",Qty:3},fields:{Name:"B",Qty:4}},
    {recordId:7,expected:{Name:"A",Qty:1},fields:{Name:"D",Qty:1}}];
  const h=harness({batch:true});
  assert.deepEqual(await h.service.reconcileRecords("doc","Items",rows,{requireNativeMatch:true}),{
    documentId:"doc",tableId:"Items",changed:true,nativeMatch:"matched",recordIds:[9,7],
    updatedRecordIds:[9,7],persistedRecordsVerified:true});
  assert.deepEqual(h.state().writes,[[{id:9,expected:{Name:"B",Qty:3},fields:{Qty:4}},
    {id:7,expected:{Name:"A",Qty:1},fields:{Name:"D"}}]]);
  const uncertain=harness({batch:true,policy:"postDrift",nativeBatchSkip:[7]});
  await assert.rejects(uncertain.service.reconcileRecords("doc","Items",rows,{requireNativeMatch:true}),error=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.deepEqual(body.attemptedRecordIds,[9,7]);
    assert.equal(body.acknowledgedRecordIds,undefined);
    assert.equal(body.skippedRecordIds,undefined);
    return body.code==="uncertain_write";
  });
});

test("unqualified lookup refuses conditional preview, write and no-op without fallback",async()=>{
  const h=harness({nativeLookupQualified:false,batch:true});
  for(const preview of [false,true]){
    for(const next of ["A","B"]){
      await assert.rejects(h.service.reconcileRecord("doc","Items",7,{Name:"A"},{Name:next},
        {requireNativeMatch:true,preview}),/not qualified/);
    }
    await assert.rejects(h.service.reconcileRecords("doc","Items",[
      {recordId:7,expected:{Name:"A"},fields:{Name:"D"}},
      {recordId:9,expected:{Name:"B"},fields:{Name:"C"}}],
      {requireNativeMatch:true,preview}),/not qualified/);
  }
  assert.deepEqual(h.state().writes,[]);
});

test("conditional ordinary Ref retains typed identity through planning and post-read",async()=>{
  const h=harness({cellType:"Ref:Targets",cell:["R","Targets",1]});
  const expected={Name:"A",Qty:["R","Targets",1]},fields={Name:"A",Qty:["R","Targets",2]};
  const run=()=>h.service.reconcileRecord("doc","Items",7,expected,fields,{requireNativeMatch:true});
  assert.deepEqual(await run(),{documentId:"doc",tableId:"Items",recordId:7,changed:true,
    persistedRecordVerified:true,nativeMatch:"matched"});
  assert.deepEqual(h.state().writes,[[7,expected,{Qty:fields.Qty}]]);
  assert.deepEqual(h.state().cells.Qty,fields.Qty);
  assert.equal((await run() as {changed:boolean}).changed,false);
  for(const options of [{reverseCol:12},{targetDrift:true},{cell:["R","Other",1]},
    {cell:["R","Targets",0]},{cellType:"RefList:Targets",cell:["r","Targets",[1]]},
    {trigger:true},{policy:"restricted"}] as Options[]){
    const q=harness({cellType:"Ref:Targets",cell:["R","Targets",1],...options});
    await assert.rejects(q.service.reconcileRecord("doc","Items",7,expected,fields,{requireNativeMatch:true}));
    assert.deepEqual(q.state().writes,[]);
  }
  for(const value of [["R","Other",2],["R","Targets",0],["R","Targets",2147483648],["r","Targets",[2]],2]){
    const q=harness({cellType:"Ref:Targets",cell:["R","Targets",1]});
    await assert.rejects(q.service.reconcileRecord("doc","Items",7,expected,{Name:"A",Qty:value},{requireNativeMatch:true}));
    assert.deepEqual(q.state().writes,[]);
  }
});

test("verified deletion preview shares complete preflight without deleting or claiming absence",async()=>{
  const rows=[{recordId:9,expected:{Qty:3}},{recordId:7,expected:{Name:"A",Qty:1}}];
  const h=harness({batch:true,deleteMode:"success"});
  assert.deepEqual(await h.service.deleteVerifiedRecords("doc","Items",rows,{preview:true}),{
    documentId:"doc",tableId:"Items",preview:true,pendingDeletionRecordIds:[9,7]});
  assert.deepEqual(h.state().writes,[]);
  assert.equal(h.state().policyReads,2);
  assert.equal(h.state().reads,2);
  assert.equal(h.state().schemaReads,2);
  await h.service.deleteVerifiedRecords("doc","Items",rows);
  assert.deepEqual(h.state().writes,[[9,7]]);
  await assert.rejects(h.service.deleteVerifiedRecords("doc","Items",rows,{preview:true}));
  assert.deepEqual(h.state().writes,[[9,7]]);
  for(const options of [{missing:true},{duplicate:true},{secondCell:99},{secondCell:["C"]},
    {grantDenied:true},{ownerDenied:true},{policy:"restricted"},{policy:"preDrift"},
    {drift:"values"},{drift:"schema"},{batchLimit:1},{writeLimit:1}] as Options[]){
    const q=harness({batch:true,deleteMode:"success",...options});
    await assert.rejects(q.service.deleteVerifiedRecords("doc","Items",rows,{preview:true}));
    assert.deepEqual(q.state().writes,[]);
  }
});
