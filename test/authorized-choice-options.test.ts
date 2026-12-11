import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import { errorResult } from "../src/mcp/results.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function harness(opts: { denied?: boolean; corrupt?: boolean; type?: string; choices?: string[]; formula?: boolean; corruptFormula?: boolean; editor?: boolean; writeError?: Error; drift?: boolean; fieldOptions?:unknown } = {}) {
  let reads = 0, writes = 0;
  let fieldOptions=opts.fieldOptions;
  let raw = JSON.stringify({ choices: opts.choices ?? ["validé"], custom: { keep: true },
    choiceOptions: { "validé": { fillColor: "#12AB34" } }, formRequired: true });
  const inner = {
    maxReadRecords: 100,
    assertDocumentOwner: async () => {if(opts.editor)throw new Error("Owner required");},
    listColumns: async () => {
      reads++;
      return { columns: [{ id: "Status", fields: {
        type: opts.type ?? "Choice", isFormula: opts.formula ?? false,
        ...(opts.formula ? {formula: opts.corruptFormula && writes ? "$Changed" : "$Other"} : {}),
        widgetOptions: opts.corrupt && writes || opts.drift && reads>1 ? "{}" : raw
      } }] };
    },
    queryRecords:async(_doc:string,table:string)=>{
      reads++;
      const records:Record<string,unknown[]> = {
        _grist_Tables:[{id:1,fields:{tableId:"Stages",rawViewSectionRef:10}}],
        _grist_Tables_column:[{id:2,fields:{parentId:1,colId:"Status",type:opts.type??"Choice",
          isFormula:false,formula:"",widgetOptions:raw}}],
        _grist_Views_section:[{id:7,fields:{tableRef:1,parentId:3}}],
        _grist_Views_section_field:[{id:8,fields:{parentId:7,colRef:2,widgetOptions:fieldOptions}}]
      };
      return {records:records[table]??[]};
    },
    updateColumns: async (_doc: string, _table: string,
      columns: Array<{ id: string; fields: { widgetOptions: string } }>) => {
      writes++;
      if (opts.writeError) throw opts.writeError;
      raw = columns[0]!.fields.widgetOptions;
      return { updated: true };
    }
  } as unknown as GristService;
  const auth = {
    assertDocumentAllowed: async (_p: Principal, id: string) => {
      if (opts.denied) throw new Error("DENIED");
      return id;
    }
  } as unknown as AuthorizationService;
  const principal = { id: "synthetic", transport: "mcp",
    grants: [{ documentIds: ["doc"], workspaceIds: [],
      capabilities: ["doc.schema:write"] }]
  } as Principal;
  const audit = { nextRequestId: () => "req", record: () => undefined } as unknown as AuditLogger;
  return {
    service: new AuthorizedGristService(inner, auth, audit, principal, {
      updateFormFieldOptions:async(_id:string,ref:number,value:string)=>{
        assert.equal(ref,8);writes++;fieldOptions=value;
      }
    } as unknown as GristUiActionsAdapter),
    fieldOptions:()=>fieldOptions,
    current: () => ({ reads, writes, options: JSON.parse(raw) as Record<string, unknown> })
  };
}

test("authorized typed choice append preserves options and repeat is a no-op", async () => {
  const h = harness();
  const first = await h.service.appendChoiceOptions("doc", "Stages", "Status",
    ["en attente", "validé"]) as { changed: boolean; persistedOptionsVerified: boolean };
  assert.equal(first.changed, true);
  assert.equal(first.persistedOptionsVerified, true);
  assert.deepEqual(h.current().options, {
    choices: ["validé", "en attente"], custom: { keep: true },
    choiceOptions: { "validé": { fillColor: "#12AB34" } }, formRequired: true
  });
  const second = await h.service.appendChoiceOptions("doc", "Stages", "Status",
    ["en attente", "validé"]) as { changed: boolean };
  assert.equal(second.changed, false);
  assert.equal(h.current().writes, 1);
});

test("invalid type, metadata table and unauthorized access never write", async () => {
  const invalid = harness({ type: "Text" });
  await assert.rejects(invalid.service.appendChoiceOptions("doc", "Stages", "Status",
    ["validé"]), /Choice or ChoiceList/);
  assert.equal(invalid.current().writes, 0);
  const denied = harness({ denied: true });
  await assert.rejects(denied.service.appendChoiceOptions("doc", "Stages", "Status",
    ["validé"]), /DENIED/);
  assert.equal(denied.current().reads, 0);
  const h = harness();
  await assert.rejects(h.service.appendChoiceOptions("doc", "_grist_ACLRules", "Status",
    ["validé"]), /metadata tables/);
  assert.equal(h.current().writes, 0);
});

test("mismatching postread reports uncertain persistence instead of success", async () => {
  const h = harness({ corrupt: true });
  await assert.rejects(h.service.appendChoiceOptions("doc", "Stages", "Status",
    ["en attente"]), /may already have succeeded; do not retry/);
  assert.equal(h.current().writes, 1);
});


test("authorized choice color edit is idempotent and preserves every existing option", async () => {
  const h = harness();
  const result = await h.service.setChoiceColors("doc", "Stages", "Status",
    "validé", { textColor: "#FFFFFF" }) as { changed:boolean;persistedOptionsVerified:boolean };
  assert.equal(result.changed, true);
  assert.equal(result.persistedOptionsVerified, true);
  assert.deepEqual(h.current().options, {
    choices: ["validé"], custom: { keep: true },
    choiceOptions: { "validé": { fillColor: "#12AB34", textColor: "#FFFFFF" } },
    formRequired: true
  });
  const replay = await h.service.setChoiceColors("doc", "Stages", "Status",
    "validé", { textColor: "#FFFFFF" }) as { changed:boolean };
  assert.equal(replay.changed, false);
  assert.equal(h.current().writes, 1);
});

test("choice color permission, target and uncertain native postread fail closed", async () => {
  const denied = harness({ denied: true });
  await assert.rejects(denied.service.setChoiceColors("doc", "Stages", "Status",
    "validé", { fillColor: "#000000" }), /DENIED/);
  assert.equal(denied.current().reads, 0);
  const missing = harness();
  await assert.rejects(missing.service.setChoiceColors("doc", "Stages", "Status",
    "inconnu", { fillColor: "#000000" }), /existing native choice/);
  assert.equal(missing.current().writes, 0);
  const invalidType = harness({ type:"Text" });
  await assert.rejects(invalidType.service.setChoiceColors("doc", "Stages", "Status",
    "validé", { fillColor: "#000000" }), /Choice or ChoiceList/);
  assert.equal(invalidType.current().writes, 0);
  const corrupt = harness({ corrupt: true });
  await assert.rejects(corrupt.service.setChoiceColors("doc", "Stages", "Status",
    "validé", { textColor: "#FFFFFF" }), /may already have succeeded; do not retry/);
  assert.equal(corrupt.current().writes, 1);
});

test("Owner-visible choice reorder persists exact order, preserves colors and is idempotent", async () => {
  const h = harness({ choices: ["validé", "en attente", "refusé"] });
  const order = ["refusé", "validé", "en attente"];
  const changed = await h.service.reorderChoiceOptions(
    "doc", "Stages", "Status", order
  ) as {changed:boolean;persistedOptionsVerified:boolean;choices:string[]};
  assert.equal(changed.changed, true);
  assert.equal(changed.persistedOptionsVerified, true);
  assert.deepEqual(changed.choices, order);
  assert.deepEqual(h.current().options.choices, order);
  assert.deepEqual(h.current().options.choiceOptions, {
    "validé": { fillColor: "#12AB34" }
  });
  assert.equal(h.current().options.formRequired, true);
  const repeated = await h.service.reorderChoiceOptions(
    "doc", "Stages", "Status", order
  ) as {changed:boolean};
  assert.equal(repeated.changed, false);
  assert.equal(h.current().writes, 1);
});

test("choice reorder denies incomplete, unauthorized and uncertain native outcomes", async () => {
  const denied = harness({denied:true, choices:["validé","refusé"]});
  await assert.rejects(denied.service.reorderChoiceOptions("doc","Stages","Status",
    ["refusé","validé"]), /DENIED/);
  assert.equal(denied.current().reads, 0);
  const partial = harness({choices:["validé","refusé"]});
  await assert.rejects(partial.service.reorderChoiceOptions("doc","Stages","Status",
    ["refusé"]), /complete unique existing label set/);
  assert.equal(partial.current().writes, 0);
  const badType = harness({type:"Text", choices:["validé","refusé"]});
  await assert.rejects(badType.service.reorderChoiceOptions("doc","Stages","Status",
    ["refusé","validé"]), /Choice or ChoiceList/);
  assert.equal(badType.current().writes, 0);
  const corrupt = harness({corrupt:true, choices:["validé","refusé"]});
  await assert.rejects(corrupt.service.reorderChoiceOptions("doc","Stages","Status",
    ["refusé","validé"]), /may be uncertain/);
  assert.equal(corrupt.current().writes, 1);
});


test("calculated Choice presentation writes preserve formula metadata and replay", async () => {
  const h = harness({formula:true});
  await h.service.appendChoiceOptions("doc","Stages","Status",["refusé"]);
  await h.service.setChoiceColors("doc","Stages","Status","refusé",{textColor:"#123456"});
  await h.service.reorderChoiceOptions("doc","Stages","Status",["refusé","validé"]);
  assert.deepEqual(h.current().options.choices, ["refusé","validé"]);
  assert.equal(h.current().writes, 3);
  await h.service.reorderChoiceOptions("doc","Stages","Status",["refusé","validé"]);
  assert.equal(h.current().writes, 3);
  for (const action of [
    (s: AuthorizedGristService) => s.appendChoiceOptions("doc","Stages","Status",["nouveau"]),
    (s: AuthorizedGristService) => s.setChoiceColors("doc","Stages","Status","validé",{textColor:"#123456"}),
    (s: AuthorizedGristService) => s.reorderChoiceOptions("doc","Stages","Status",["refusé","validé"])
  ]) {
    const corrupt = harness({formula:true,corruptFormula:true,choices:["validé","refusé"]});
    await assert.rejects(action(corrupt.service), /may be uncertain|may already have succeeded/);
    assert.equal(corrupt.current().writes, 1);
  }
});


test("common choice inspection is Owner-gated, and retirement uses the shared exact write boundary",async()=>{
  const denied=harness({denied:true});
  await assert.rejects(denied.service.inspectChoiceOptions("doc","Stages","Status"),/DENIED/);
  assert.equal(denied.current().reads,0);
  const editor=harness({editor:true});
  await assert.rejects(editor.service.inspectChoiceOptions("doc","Stages","Status"),/Owner required/);
  assert.equal(editor.current().reads,0);
  const h=harness();
  const actual=await h.service.inspectChoiceOptions("doc","Stages","Status");
  assert.deepEqual(actual,{documentId:"doc",tableId:"Stages",columnId:"Status",status:"observed",type:"Choice",
    choices:[{label:"validé",colorsStatus:"observed",colors:{fillColor:"#12AB34"}}]});
  await assert.rejects(h.service.removeChoiceOption("doc","Stages","gristHelper_Private","validé",true),/public/);
  const first=await h.service.removeChoiceOption("doc","Stages","Status","validé",true);
  assert.deepEqual(first,{documentId:"doc",tableId:"Stages",columnId:"Status",choices:[],changed:true,persistedOptionsVerified:true});
  const again=await h.service.removeChoiceOption("doc","Stages","Status","validé",true) as {changed:boolean};
  assert.equal(again.changed,false);
  assert.equal(h.current().writes,1);
  assert.deepEqual(h.current().options.choiceOptions,{"validé":{fillColor:"#12AB34"}});
  const corrupt=harness({corrupt:true});
  await assert.rejects(corrupt.service.removeChoiceOption("doc","Stages","Status","validé",true),/may be uncertain/);
  assert.equal(corrupt.current().writes,1);
});

test("local choice mutation checks Owner, exact field identity and common option preservation",async()=>{
  let raw='{"choices":["Local"],"opaque":true}',writes=0,owner=true,expectedWidget=11;
  const col={parentId:1,colId:"Status",type:"Choice",isFormula:false,formula:"",
    widgetOptions:'{"choices":["Common"]}'};
  const inner={maxReadRecords:100,assertDocumentOwner:async()=>{if(!owner)throw Error("Owner required");},
    queryRecords:async(_id:string,table:string,options:{filter?:unknown})=>{
      if(table==="_grist_Views_section_field") {
        assert.deepEqual(options.filter,{parentId:[expectedWidget]});
      }
      const rows:Record<string,unknown[]>={_grist_Tables:[{id:1,fields:{tableId:"Items",rawViewSectionRef:10}}],
        _grist_Tables_column:[{id:2,fields:col}],
        _grist_Views_section:[{id:11,fields:{tableRef:1,parentId:3}}],
        _grist_Views_section_field:[{id:12,fields:{parentId:11,colRef:2,widgetOptions:raw}}]};
      return {records:rows[table]};
    },updateColumns:async()=>{throw Error("must not update common");}} as unknown as GristService;
  const ui={updateFormFieldOptions:async(_id:string,ref:number,options:string)=>{
    assert.equal(ref,12);writes++;raw=options;
  }} as unknown as GristUiActionsAdapter;
  const auth={assertDocumentAllowed:async(_p:Principal,id:string)=>id} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  const principal={id:"synthetic",transport:"mcp",grants:[{documentIds:["doc"],workspaceIds:[],capabilities:["doc.schema:write"]}]} as Principal;
  const service=new AuthorizedGristService(inner,auth,audit,principal,ui);
  owner=false;await assert.rejects(()=>service.appendChoiceOptions("doc","Items","Status",["New"],11),/Owner/);
  owner=true;expectedWidget=99;
  await assert.rejects(()=>service.appendChoiceOptions("doc","Items","Status",["New"],99),/identity/);
  expectedWidget=11;
  const first=await service.appendChoiceOptions("doc","Items","Status",["New"],11) as {changed:boolean};
  const replay=await service.appendChoiceOptions("doc","Items","Status",["New"],11) as {changed:boolean};
  assert(first.changed&&!replay.changed);assert.equal(writes,1);
  assert.deepEqual(JSON.parse(raw),{choices:["Local","New"],opaque:true});
  assert.equal(col.widgetOptions,'{"choices":["Common"]}');
  raw="";await assert.rejects(()=>service.appendChoiceOptions("doc","Items","Status",["New"],11),/separate/);
  assert.equal(writes,1);
});


test("format mutation requires Owner even for common options and preserves exact metadata",async()=>{
  let raw='{"numMode":"currency","currency":"EUR","opaque":true}',writes=0,owner=false,corrupt=false;
  const inner={maxReadRecords:100,assertDocumentOwner:async()=>{if(!owner)throw Error("Owner required");},
    listColumns:async()=>({columns:[{id:"Value",fields:{type:"Numeric",colRef:2,isFormula:true,
      formula:corrupt&&writes?"$Other":"$Base",widgetOptions:raw}}]}),
    updateColumns:async(_d:string,_t:string,columns:Array<{fields:{widgetOptions:string}}>)=>{
      writes++;raw=columns[0]!.fields.widgetOptions;
    }} as unknown as GristService;
  const auth={assertDocumentAllowed:async(_p:Principal,id:string)=>id} as unknown as AuthorizationService;
  const audit={nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
  const principal={id:"synthetic",transport:"mcp",grants:[{documentIds:["doc"],workspaceIds:[],capabilities:["doc.schema:write"]}]} as Principal;
  const service=new AuthorizedGristService(inner,auth,audit,principal,{} as GristUiActionsAdapter);
  await assert.rejects(()=>service.patchFormatOptions("doc","Items","Value",{decimals:1}),/Owner/);
  assert.equal(writes,0);owner=true;
  const patch={numMode:"percent" as const,decimals:1,currency:null};
  const first=await service.patchFormatOptions("doc","Items","Value",patch) as {changed:boolean};
  const replay=await service.patchFormatOptions("doc","Items","Value",patch) as {changed:boolean};
  assert(first.changed&&!replay.changed);assert.equal(writes,1);
  assert.deepEqual(JSON.parse(raw),{numMode:"percent",decimals:1,opaque:true});
  // Reset the counter so corruption appears only after the next actual write.
  writes=0;corrupt=true;
  await assert.rejects(()=>service.patchFormatOptions("doc","Items","Value",{decimals:2}),/may be uncertain/);
  assert.equal(writes,1);
});


test("presentation failure distinguishes lost acknowledgement from failed readback", async () => {
  for (const [options, expected] of [[{writeError:new Error("private diagnostic")}, "UNCERTAIN"], [{corrupt:true}, "APPLIED"]] as const) {
    const h = harness(options);
    await assert.rejects(h.service.appendChoiceOptions("doc","Stages","Status",["en attente"]), (error:unknown) => {
      const body = JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(body.effectState, expected);
      assert.equal(body.postconditionVerified, false);
      assert.equal(body.retryWholeOperation, false);
      assert.equal(JSON.stringify(body).includes("private diagnostic"), false);
      return true;
    });
    assert.equal(h.current().writes,1);
  }
});

test("shared presentation preview is redacted, no-write, freshness checked and authorized",async()=>{
  const opts={preview:true};
  const requests=[
    (s:AuthorizedGristService)=>s.appendChoiceOptions("doc","Items","Status",["new"],undefined,opts),
    (s:AuthorizedGristService)=>s.reorderChoiceOptions("doc","Items","Status",["other","validé"],undefined,opts),
    (s:AuthorizedGristService)=>s.setChoiceColors("doc","Items","Status","validé",{textColor:"#FFFFFF"},undefined,opts),
    (s:AuthorizedGristService)=>s.removeChoiceOption("doc","Items","Status","other",true,undefined,opts)
  ];
  for(const request of requests){
    const h=harness({choices:["validé","other"]}), before=h.current().options;
    assert.deepEqual(await request(h.service),{documentId:"doc",tableId:"Items",columnId:"Status",
      source:"column",preview:true,pendingChange:true});
    assert.deepEqual(h.current(),{reads:2,writes:0,options:before});
    const drift=harness({choices:["validé","other"],drift:true});
    await assert.rejects(request(drift.service));assert.equal(drift.current().writes,0);
    const denied=harness({denied:true});
    await assert.rejects(request(denied.service),/DENIED/);assert.equal(denied.current().reads,0);
  }
  const h=harness();
  assert.deepEqual(await h.service.appendChoiceOptions("doc","Items","Status",["validé"],undefined,opts),
    {documentId:"doc",tableId:"Items",columnId:"Status",source:"column",preview:true,pendingChange:false});
  assert.equal(h.current().reads,1);assert.equal(h.current().writes,0);
  await assert.rejects(h.service.appendChoiceOptions("doc","Items","gristHelper_Private",["x"],undefined,opts),/public/);
  const editor=harness({editor:true});
  await assert.rejects(editor.service.appendChoiceOptions("doc","Items","Status",["x"],7,opts),/Owner required/);
  assert.equal(editor.current().reads,0);
});

test("field ownership preview shares explicit transition preflight without writes",async()=>{
  for(const fault of ["none","drift","owner","grant","protected"] as const){
    let raw="",reads=0,writes=0;
    const common='{"numMode":"percent","opaque":{"private":"not-returned"}}';
    const inner={maxReadRecords:100,
      assertDocumentOwner:async()=>{if(fault==="owner")throw Error("Owner required");},
      queryRecords:async(_id:string,table:string)=>{
        if(table==="_grist_Tables")reads++;
        const rows:Record<string,unknown[]>={
          _grist_Tables:[{id:1,fields:{tableId:"Items",rawViewSectionRef:10}}],
          _grist_Tables_column:[{id:2,fields:{parentId:1,colId:"Value",type:"Numeric",isFormula:false,formula:"",
            widgetOptions:common,rules:null,displayCol:0,visibleCol:0}}],
          _grist_Views_section:[{id:11,fields:{tableRef:1,parentId:3,parentKey:"record"}}],
          _grist_Views_section_field:[{id:12,fields:{parentId:11,colRef:2,
            widgetOptions:fault==="drift"&&reads>1?'{"numMode":"decimal"}':raw,
            rules:null,displayCol:fault==="protected"?9:0,visibleCol:0}}]
        };
        return {records:rows[table]};
      }
    } as unknown as GristService;
    const auth={assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
      assert.equal(capability,"doc.schema:write");
      if(fault==="grant")throw Error("DENIED");
      return id;
    }} as unknown as AuthorizationService;
    const audit={nextRequestId:()=>"req",record:()=>undefined} as unknown as AuditLogger;
    const principal={id:"synthetic",transport:"mcp",grants:[{documentIds:["doc"],workspaceIds:[],capabilities:["doc.schema:write"]}]} as Principal;
    const ui={updateFormFieldOptions:async(_id:string,ref:number,options:string)=>{assert.equal(ref,12);writes++;raw=options;}} as unknown as GristUiActionsAdapter;
    const service=new AuthorizedGristService(inner,auth,audit,principal,ui);
    const separate={source:"field"} as const, restore={source:"column",confirmDiscardLocal:true} as const;
    const base={documentId:"doc",tableId:"Items",columnId:"Value",widgetId:11,preview:true};
    const run=(change:typeof separate|typeof restore,preview=true)=>service.setFieldPresentationSource("doc","Items","Value",11,change,{preview});
    if(fault!=="none"){
      await assert.rejects(run(separate),fault==="drift"?/changed before update/:fault==="owner"?/Owner/:fault==="grant"?/DENIED/:/protected or incomplete/);
      assert.equal(writes,0);
      assert.equal(reads,fault==="drift"?2:fault==="protected"?1:0);
      continue;
    }
    assert.deepEqual(await run(separate),{...base,source:"field",pendingChange:true});
    assert.equal(reads,2);assert.equal(writes,0);assert.equal(raw,"");
    assert.deepEqual(await run(restore),{...base,source:"column",pendingChange:false});
    assert.equal(reads,3);assert.equal(writes,0);
    await run(separate,false);
    assert.equal(raw,common);assert.equal(writes,1);
    assert.deepEqual(await run(separate),{...base,source:"field",pendingChange:false});
    await assert.rejects(service.setFieldPresentationSource("doc","Items","Value",11,{source:"column"} as never,{preview:true}),/confirm/);
    assert.deepEqual(await run(restore),{...base,source:"column",pendingChange:true});
    assert.equal(raw,common);assert.equal(writes,1);
    await run(restore,false);
    assert.equal(raw,"");assert.equal(writes,2);
    assert.deepEqual(await run(restore),{...base,source:"column",pendingChange:false});
    assert.equal(writes,2);
  }
});

test("combined presentation inspection shares one authorized acquisition and independent domains",async()=>{
  for(const opts of [{},{type:"Numeric"},{fieldOptions:""},{fieldOptions:'{"choices":["Local"],"alignment":"left","opaque":"private"}'},
    {type:"Numeric",fieldOptions:'{"numMode":"unsupported-private","fontBold":true}'}]){
    const widgetId=Object.hasOwn(opts,"fieldOptions")?7:undefined;
    const h=harness(opts);
    const combined=await h.service.inspectPresentationOptions("doc","Stages","Status",widgetId);
    assert.equal(h.current().reads,widgetId===undefined?1:4);
    assert.equal(h.current().writes,0);
    const controls=harness(opts);
    const strip=(value:unknown)=>{
      const {documentId,tableId,columnId,widgetId,source,...projection}=value as Record<string,unknown>;
      assert.equal(documentId,"doc");assert.equal(tableId,"Stages");assert.equal(columnId,"Status");
      return {source,projection};
    };
    const [choice,format,appearance]=await Promise.all([
      controls.service.inspectChoiceOptions("doc","Stages","Status",widgetId),
      controls.service.inspectFormatOptions("doc","Stages","Status",widgetId),
      controls.service.inspectAppearanceOptions("doc","Stages","Status",widgetId)
    ]).then(values=>values.map(strip));
    assert.deepEqual(combined,{documentId:"doc",tableId:"Stages",columnId:"Status",
      ...(widgetId===undefined?{}:{widgetId,source:choice!.source}),
      choiceOptions:choice!.projection,formatOptions:format!.projection,appearanceOptions:appearance!.projection});
    assert.equal(controls.current().reads,widgetId===undefined?3:12);
    assert(!JSON.stringify(combined).includes("private"));
    assert(!JSON.stringify(combined).includes("opaque"));
  }
  const unknown=harness({fieldOptions:42});
  assert.deepEqual(await unknown.service.inspectPresentationOptions("doc","Stages","Status",7),
    {documentId:"doc",tableId:"Stages",columnId:"Status",widgetId:7,source:"unknown",status:"incomplete"});
  for(const opts of [{denied:true},{editor:true}]){
    const h=harness(opts);
    await assert.rejects(h.service.inspectPresentationOptions("doc","Stages","Status",7),/DENIED|Owner/);
    assert.equal(h.current().reads,0);
  }
  const invalid=harness();
  await assert.rejects(invalid.service.inspectPresentationOptions("doc","Stages","gristHelper_Private"),/public/);
  assert.equal(invalid.current().reads,0);
});

test("combined format and appearance use one verified write and the same preview",async()=>{
  const format={numMode:"percent",decimals:1,maxDecimals:2} as const;
  const appearance={alignment:"right",fontBold:true} as const;
  for(const local of [false,true]){
    const initial='{"opaque":{"keep":true},"rulesOptions":[{"fontItalic":true}]}';
    const h=harness({type:"Numeric",...(local?{fieldOptions:initial}:{})});
    const widgetId=local?7:undefined;
    const run=(preview=false)=>h.service.patchPresentationOptions("doc","Stages","Status",format,appearance,widgetId,{preview});
    const before=h.current().options;
    const reads=local?4:1;
    assert.deepEqual(await run(true),{documentId:"doc",tableId:"Stages",columnId:"Status",
      ...(local?{widgetId:7}:{}),source:local?"field":"column",preview:true,pendingChange:true});
    assert.equal(h.current().reads,2*reads);assert.equal(h.current().writes,0);
    assert.deepEqual(h.current().options,before);
    if(local)assert.equal(h.fieldOptions(),initial);
    const result=await run() as {changed:boolean;persistedOptionsVerified:boolean};
    assert.equal(result.changed,true);assert.equal(result.persistedOptionsVerified,true);
    assert.equal(h.current().reads,5*reads);assert.equal(h.current().writes,1);
    const options=local?JSON.parse(String(h.fieldOptions())):h.current().options;
    assert.deepEqual(options,{...(local?JSON.parse(initial):before),...format,...appearance});
    if(local)assert.deepEqual(h.current().options,before);
    assert.equal((await run() as {changed:boolean}).changed,false);
    assert.equal(h.current().reads,6*reads);assert.equal(h.current().writes,1);
  }
  for(const opts of [{type:"Choice"},{type:"Numeric",denied:true},{type:"Numeric",editor:true},{type:"Numeric",drift:true}]){
    const h=harness(opts);
    await assert.rejects(h.service.patchPresentationOptions("doc","Stages","Status",format,appearance));
    assert.equal(h.current().writes,0);
  }
  const invalid=harness({type:"Numeric"});
  await assert.rejects(invalid.service.patchPresentationOptions("doc","Stages","Status",format,{alignment:"bad"} as never));
  assert.equal(invalid.current().writes,0);
  const inherited=harness({type:"Numeric",fieldOptions:""});
  await assert.rejects(inherited.service.patchPresentationOptions("doc","Stages","Status",format,appearance,7),/separate field settings/);
  assert.equal(inherited.current().writes,0);
  const corrupt=harness({type:"Numeric",corrupt:true});
  await assert.rejects(corrupt.service.patchPresentationOptions("doc","Stages","Status",format,appearance));
  assert.equal(corrupt.current().writes,1);
});

test("expected presentation patches guard entire selected domains, including preview and replay",async()=>{
  const format={numMode:"percent",decimals:1,maxDecimals:2} as const;
  const appearance={alignment:"right",fontBold:true} as const;
  const expected={format:{numMode:null,decimals:null,maxDecimals:null},appearance:{alignment:null,fontBold:null}};
  for(const local of [false,true]){
    const h=harness({type:"Numeric",...(local?{fieldOptions:'{"opaque":{"keep":true}}'}:{})});
    const widgetId=local?7:undefined;
    const run=(preview=false)=>h.service.patchPresentationOptions("doc","Stages","Status",format,appearance,widgetId,{expected,preview});
    const before=h.current().options;
    const preview=await run(true) as {pendingChange:boolean};
    assert.equal(preview.pendingChange,true);assert.equal(h.current().writes,0);
    assert.deepEqual(h.current().options,before);
    assert.equal((await run() as {changed:boolean}).changed,true);
    assert.equal(h.current().writes,1);
    assert.equal((await run(true) as {pendingChange:boolean}).pendingChange,false);
    assert.equal((await run() as {changed:boolean}).changed,false);
    assert.equal(h.current().writes,1);
    const conflict={format:{numMode:"decimal" as const,decimals:0,maxDecimals:0},appearance:{alignment:null,fontBold:null}};
    // The existing desired state is permitted even if the historical expected state differs.
    assert.equal((await h.service.patchPresentationOptions("doc","Stages","Status",format,appearance,widgetId,{expected:conflict}) as {changed:boolean}).changed,false);
    for(const preview of [false,true]){
      await assert.rejects(h.service.patchPresentationOptions("doc","Stages","Status",
        {...format,decimals:2},appearance,widgetId,{expected:conflict,preview}),/differs from expected and desired/);
      await assert.rejects(h.service.patchPresentationOptions("doc","Stages","Status",format,appearance,widgetId,
        {expected:{...expected,format:{decimals:null}},preview}),/exactly match/);
    }
    assert.equal(h.current().writes,1);
  }
  const mixed=harness({type:"Numeric",fieldOptions:'{"numMode":"percent","decimals":1,"maxDecimals":2,"alignment":"center","fontBold":true}'});
  await assert.rejects(mixed.service.patchPresentationOptions("doc","Stages","Status",format,appearance,7,{expected:{
    format:expected.format,appearance:{alignment:"center",fontBold:false}}}),/differs from expected and desired/);
  assert.equal(mixed.current().writes,0);
  // Whole domains may independently be already desired or expected.
  assert.equal((await mixed.service.patchPresentationOptions("doc","Stages","Status",format,appearance,7,{expected:{
    format:expected.format,appearance:{alignment:"center",fontBold:true}}}) as {changed:boolean}).changed,true);
  assert.equal(mixed.current().writes,1);
  const h=harness({type:"Numeric"});
  await assert.rejects(h.service.patchFormatOptions("doc","Stages","Status",{numMode:"percent"},undefined,
    {expected:{numMode:"decimal"},preview:true}),/differs from expected and desired/);
  await assert.rejects(h.service.patchAppearanceOptions("doc","Stages","Status",{fontBold:true},undefined,
    {expected:{fontBold:false}}),/differs from expected and desired/);
  assert.equal(h.current().writes,0);
  await h.service.patchFormatOptions("doc","Stages","Status",{numMode:"percent"},undefined,{expected:{numMode:null}});
  await h.service.patchAppearanceOptions("doc","Stages","Status",{fontBold:true},undefined,{expected:{fontBold:null}});
  assert.equal(h.current().writes,2);
  const opaque=harness({type:"Numeric",fieldOptions:'{"fontBold":"protected"}'});
  await assert.rejects(opaque.service.patchAppearanceOptions("doc","Stages","Status",{fontBold:true},7,{expected:{fontBold:null}}));
  assert.equal(opaque.current().writes,0);
  for(const opts of [{type:"Numeric",denied:true},{type:"Numeric",editor:true},{type:"Numeric",drift:true}]){
    const x=harness(opts);
    await assert.rejects(x.service.patchPresentationOptions("doc","Stages","Status",format,appearance,undefined,{expected}));
    assert.equal(x.current().writes,0);
  }
});

test("format expectation compares the native implicit date-format flag",async()=>{
  for(const isCustomDateFormat of [false,true]){
    const h=harness({type:"Date",fieldOptions:JSON.stringify({dateFormat:"YYYY",isCustomDateFormat})});
    const run=()=>h.service.patchFormatOptions("doc","Stages","Status",{dateFormat:"DD/MM/YYYY"},7,{expected:{dateFormat:"YYYY"},preview:true});
    if(isCustomDateFormat)assert.equal((await run() as {pendingChange:boolean}).pendingChange,true);
    else await assert.rejects(run,/differs from expected and desired/);
    assert.equal(h.current().writes,0);
  }
});

test("guarded choice order and colors reconcile only exact expected or desired state",async()=>{
  for(const local of [false,true]){
    const initial={choices:["validé","en attente","refusé"],choiceOptions:{"validé":{fillColor:"#12AB34"}},custom:{keep:true},formRequired:true};
    const h=harness({choices:initial.choices,...(local?{fieldOptions:JSON.stringify(initial)}:{})});
    const widgetId=local?7:undefined;
    const before=h.current().options;
    const order=["refusé","validé","en attente"];
    const expected=initial.choices;
    for(const preview of [true,false]){
      await assert.rejects(h.service.reorderChoiceOptions("doc","Stages","Status",order,widgetId,
        {expected:["validé","refusé","en attente"],preview}),/differs from expected and desired/);
      await assert.rejects(h.service.setChoiceColors("doc","Stages","Status","validé",{fillColor:"#FFFFFF"},widgetId,
        {expected:{fillColor:"#000000"},preview}),/differs from expected and desired/);
    }
    assert.equal(h.current().writes,0);
    assert.deepEqual(h.current().options,before);
    if(local)assert.deepEqual(JSON.parse(String(h.fieldOptions())),initial);
    const runOrder=(preview=false)=>h.service.reorderChoiceOptions("doc","Stages","Status",order,widgetId,{expected,preview});
    assert.equal((await runOrder(true) as {pendingChange:boolean}).pendingChange,true);
    assert.equal((await runOrder() as {changed:boolean}).changed,true);
    assert.equal((await runOrder(true) as {pendingChange:boolean}).pendingChange,false);
    assert.equal((await runOrder() as {changed:boolean}).changed,false);
    await assert.rejects(h.service.reorderChoiceOptions("doc","Stages","Status",order,widgetId,{expected:["validé","unknown","refusé"]}),/complete unique existing label set/);
    const runColor=(preview=false)=>h.service.setChoiceColors("doc","Stages","Status","validé",{fillColor:"#FFFFFF"},widgetId,{expected:{fillColor:"#12AB34"},preview});
    assert.equal((await runColor(true) as {pendingChange:boolean}).pendingChange,true);
    assert.equal((await runColor() as {changed:boolean}).changed,true);
    assert.equal((await runColor() as {changed:boolean}).changed,false);
    await assert.rejects(h.service.setChoiceColors("doc","Stages","Status","validé",{fillColor:"#FFFFFF"},widgetId,{expected:{textColor:"#FFFFFF"}}),/exactly match/);
    await assert.rejects(h.service.setChoiceColors("doc","Stages","Status","validé",{fillColor:"#FFFFFF"},widgetId,{expected:{fillColor:"bad"}}),/explicit/);
    await assert.rejects(h.service.setChoiceColors("doc","Stages","Status","validé",{textColor:"#FFFFFF"},widgetId,{expected:{textColor:"#000000"}}),/differs from expected and desired/);
    assert.deepEqual(local?JSON.parse(String(h.fieldOptions())):h.current().options,
      {...initial,choices:order,choiceOptions:{"validé":{fillColor:"#FFFFFF"}}});
    if(local)assert.deepEqual(h.current().options,before);
    assert.equal(h.current().writes,2);
  }
  const denied=harness({denied:true});
  await assert.rejects(denied.service.setChoiceColors("doc","Stages","Status","validé",{fillColor:"#FFFFFF"},undefined,{expected:{fillColor:"#12AB34"}}),/DENIED/);
  assert.equal(denied.current().reads,0);
  const h=harness();
  await assert.rejects(h.service.setChoiceColors("doc","Stages","gristHelper_Private","validé",{fillColor:"#FFFFFF"},undefined,{expected:{fillColor:"#12AB34"}}),/public/);
  assert.equal(h.current().reads,0);
});
