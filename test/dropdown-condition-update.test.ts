import assert from "node:assert/strict";
import test from "node:test";
import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";
import {
  resolveExistingDropdownCondition
} from "../src/grist/configuredColumns.js";
import { planDropdownConditionUpdate, planGuardedDropdownCondition } from "../src/grist/dropdownConditionUpdate.js";

const column = (id: string, colRef: number, type: string) => ({ id, fields: { colRef, type } });
const placements = { id: "Placements", fields: { tableRef: 1 }, columns: [
  column("Class", 11, "Ref:Classes"), column("Eligible", 12, "RefList:Mentors"),
  column("ActiveMentor", 13, "Ref:Mentors"), column("Text", 14, "Text")
] };
const mentors = { id: "Mentors", fields: { tableRef: 2 }, columns: [
  column("Class", 21, "Ref:Classes"), column("Status", 22, "Choice")
] };
const classes = { id: "Classes", fields: { tableRef: 3 }, columns: [] };
const metadata = { tables: [placements, mentors, classes] };

test("existing Ref predicate reuses closed native compiler and exact Grist operands", () => {
  const literal = resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", {
    kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "actif"
  });
  assert.equal(literal?.text, 'choice.Status == "actif"');
  assert.deepEqual(JSON.parse(literal?.parsed ?? ""), ["Eq",
    ["Attr", ["Name", "choice"], "Status"], ["Const", "actif"]]);

  const ref = resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", {
    kind: "choice_field_equals_record_ref", choiceColumnId: "Class", recordColumnId: "Class"
  });
  assert.equal(ref?.text, "choice.Class == $Class");
  assert.deepEqual(JSON.parse(ref?.parsed ?? ""), ["Eq",
    ["Attr", ["Name", "choice"], "Class"], ["Attr", ["Name", "rec"], "Class"]]);

  const list = resolveExistingDropdownCondition(metadata, "Placements", "Eligible", {
    kind: "choice_id_in_record_reflist", recordColumnId: "Eligible"
  });
  assert.equal(list?.text, "choice.id in $Eligible");
  assert.equal(resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", null), null);
});

test("record/choice equality is closed over compatible scalar types and same-target references", () => {
  const request = { kind: "choice_field_equals_record" as const, choiceColumnId: "Operand", recordColumnId: "Operand" };
  const schema = (left: string, right: string) => ({ tables: [
    { ...placements, columns: [...placements.columns, column("Operand", 15, right)] },
    { ...mentors, columns: [...mentors.columns, column("Operand", 23, left)] }, classes
  ] });
  for (const [left, right] of [
    ["Text", "Choice"], ["Choice", "Text"], ["Int", "Numeric"], ["Numeric", "Int"],
    ["Bool", "Bool"], ["Date", "Date"], ["Ref:Classes", "Ref:Classes"]
  ]) {
    const actual = resolveExistingDropdownCondition(schema(left!, right!), "Placements", "ActiveMentor", request);
    assert.equal(actual?.text, "choice.Operand == $Operand");
    assert.deepEqual(JSON.parse(actual!.parsed), ["Eq", ["Attr", ["Name", "choice"], "Operand"],
      ["Attr", ["Name", "rec"], "Operand"]]);
  }
  for (const [left, right] of [
    ["Text", "Int"], ["Bool", "Numeric"], ["Date", "Int"], ["Any", "Any"],
    ["ChoiceList", "ChoiceList"], ["RefList:Classes", "RefList:Classes"],
    ["Ref:Classes", "Ref:Mentors"]
  ]) {
    assert.throws(() => resolveExistingDropdownCondition(schema(left!, right!), "Placements", "ActiveMentor", request),
      /compatible scalar or same-target Ref/);
  }
  assert.throws(() => resolveExistingDropdownCondition(schema("Text", "Text"), "Placements", "ActiveMentor",
    { ...request, kind: "choice_field_equals_record_ref" }), /same table/);
});

test("bounded Boolean dropdown composition validates each leaf and matches native AST shape", () => {
  const literal = { kind: "choice_field_equals_literal" as const, choiceColumnId: "Status", value: "actif" };
  const ref = { kind: "choice_field_equals_record_ref" as const, choiceColumnId: "Class", recordColumnId: "Class" };
  const negated = { kind: "not" as const, condition: literal };
  for (const kind of ["all", "any"] as const) {
    const result = resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor",
      { kind, conditions: [ref, negated] });
    assert.equal(result?.text, '(choice.Class == $Class)' +
      (kind === "all" ? " and " : " or ") + '(not (choice.Status == "actif"))');
    assert.deepEqual(JSON.parse(result?.parsed ?? ""), [kind === "all" ? "And" : "Or",
      ["Eq", ["Attr", ["Name", "choice"], "Class"], ["Attr", ["Name", "rec"], "Class"]],
      ["Not", ["Eq", ["Attr", ["Name", "choice"], "Status"], ["Const", "actif"]]]]);
  }
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor",
    {kind: "all", conditions: [ref, {...ref, recordColumnId: "Eligible"}]}), /same table/);
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor",
    {kind: "any", conditions: Array(9).fill(literal)}));
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor",
    {kind: "all", conditions: [literal]}));
});

test("existing dropdown mutation refuses unknown, non-reference and incompatible columns", () => {
  const good = { kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "actif" };
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "Text", good), /Ref or RefList/);
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "Missing", good), /Ref or RefList/);
  assert.throws(() => resolveExistingDropdownCondition({ tables: [placements] }, "Placements",
    "ActiveMentor", good), /incomplete/);
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", {
    kind: "choice_field_equals_record_ref", choiceColumnId: "Class", recordColumnId: "Eligible"
  }), /same table/);
  assert.throws(() => resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", {
    kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "https://example.test"
  }), /text|link/i);
});

test("dropdown condition patch preserves unrelated options, supports no-op and clear", () => {
  const current = resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", {
    kind: "choice_field_equals_literal", choiceColumnId: "Status", value: "actif"
  });
  assert(current);
  const original = { question: "Mentor", formRequired: true,
    opaqueStyle: { custom: [1, true] }, dropdownCondition: current };
  const replay = planDropdownConditionUpdate(original, current);
  assert.equal(replay.changed, false);
  const cleared = planDropdownConditionUpdate(original, null);
  assert.equal(cleared.changed, true);
  assert.deepEqual(JSON.parse(cleared.widgetOptions), {
    question: "Mentor", formRequired: true, opaqueStyle: { custom: [1, true] }
  });
  assert.deepEqual(original.dropdownCondition, current);
  const replacement = planDropdownConditionUpdate(cleared.options, current);
  assert.equal(replacement.changed, true);
  assert.deepEqual(replacement.options, original);
});

test("dropdown mutation refuses malformed or over-budget persisted conditions", () => {
  assert.throws(() => planDropdownConditionUpdate(
    { dropdownCondition: { text: "", parsed: "[]" } }, null), /malformed/);
  assert.throws(() => planDropdownConditionUpdate(
    { dropdownCondition: { text: "choice.id == 1", parsed: 23 } }, null), /malformed/);
  assert.throws(() => planDropdownConditionUpdate(
    { hidden: "x".repeat(16_384) }, { text: "choice.id == 1", parsed: "[]" }
  ), /bound/);
});

function mutationHarness(opts: {
  stale?: "options" | "target" | "operand"; postWriteIdentityChange?: boolean; denied?: boolean
} = {}) {
  let reads = 0, writes = 0, targetRef = 13, operandRef = 22;
  let raw = JSON.stringify({ question: "Mentor", opaqueStyle: { keep: true } });
  const inner = {
    maxReadRecords: 100,
    listTables: async () => {
      reads++;
      if (reads === 2) {
        if (opts.stale === "options") raw = JSON.stringify({ question: "Concurrent edit" });
        if (opts.stale === "target") targetRef = 113;
        if (opts.stale === "operand") operandRef = 122;
      }
      return { tables: [
        { ...placements, columns: placements.columns.map(c => c.id !== "ActiveMentor" ? c : {
          ...c, fields: { ...c.fields, colRef: targetRef, widgetOptions: raw }
        }) },
        { ...mentors, columns: mentors.columns.map(c => c.id !== "Status" ? c : {
          ...c, fields: { ...c.fields, colRef: operandRef }
        }) },
        classes
      ] };
    },
    updateColumns: async (_doc: string, _table: string,
      columns: Array<{ id: string; fields: { widgetOptions: string } }>) => {
      writes++;
      assert.equal(columns[0]!.id, "ActiveMentor");
      raw = columns[0]!.fields.widgetOptions;
      if (opts.postWriteIdentityChange) targetRef = 213;
      return { updated: true };
    }
  } as unknown as GristService;
  const auth = { assertDocumentAllowed: async (_p: Principal, id: string) => {
    if (opts.denied) throw new Error("DENIED");
    return id;
  } } as unknown as AuthorizationService;
  const principal = { id: "synthetic", transport: "mcp",
    grants: [{ documentIds: ["doc"], workspaceIds: [], capabilities: ["doc.schema:write"] }]
  } as Principal;
  const audit = { nextRequestId: () => "req", record: () => undefined } as unknown as AuditLogger;
  return { service: new AuthorizedGristService(inner, auth, audit, principal, {} as GristUiActionsAdapter),
    current: () => ({ reads, writes, options: JSON.parse(raw) as Record<string, unknown> }) };
}

const desired = { kind: "choice_field_equals_literal" as const, choiceColumnId: "Status", value: "actif" };

test("dropdown writes recheck one coherent expanded snapshot and preserve opaque options", async () => {
  const h = mutationHarness();
  const result = await h.service.updateDropdownCondition("doc", "Placements", "ActiveMentor", desired) as {
    changed: boolean; persistedOptionsVerified: boolean; nativeDropdownRenderingQualified: boolean
  };
  assert.equal(result.changed, true);
  assert.equal(result.persistedOptionsVerified, true);
  assert.equal(result.nativeDropdownRenderingQualified, false);
  assert.deepEqual(h.current(), { reads: 3, writes: 1, options: {
    question: "Mentor", opaqueStyle: { keep: true },
    dropdownCondition: resolveExistingDropdownCondition(metadata, "Placements", "ActiveMentor", desired)
  } });
  const replay = await h.service.updateDropdownCondition("doc", "Placements", "ActiveMentor", desired) as { changed: boolean };
  assert.equal(replay.changed, false);
  assert.equal(h.current().reads, 4);
  assert.equal(h.current().writes, 1);
});

test("dropdown preflight detects concurrent option edits and reused native identifiers", async () => {
  for (const stale of ["options", "target", "operand"] as const) {
    const h = mutationHarness({ stale });
    await assert.rejects(h.service.updateDropdownCondition("doc", "Placements", "ActiveMentor", desired),
      /changed before mutation/);
    assert.equal(h.current().reads, 2);
    assert.equal(h.current().writes, 0);
  }
});

test("dropdown post-write identity divergence remains uncertain; denial never reads", async () => {
  const corrupt = mutationHarness({ postWriteIdentityChange: true });
  await assert.rejects(corrupt.service.updateDropdownCondition("doc", "Placements", "ActiveMentor", desired),
    /may already have succeeded; do not retry/);
  assert.equal(corrupt.current().writes, 1);
  const denied = mutationHarness({ denied: true });
  await assert.rejects(denied.service.updateDropdownCondition("doc", "Placements", "ActiveMentor", desired),
    /DENIED/);
  assert.equal(denied.current().reads, 0);
  assert.equal(denied.current().writes, 0);
});

test("dropdown previews share bounded native preflight without writes or option disclosure",async()=>{
  const preview={preview:true};
  const base={documentId:"doc",tableId:"Placements",columnId:"ActiveMentor",preview:true};
  const h=mutationHarness(), before=h.current().options;
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,preview),
    {...base,pendingChange:true});
  assert.deepEqual(h.current(),{reads:2,writes:0,options:before});
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",null,preview),
    {...base,pendingChange:false});
  assert.deepEqual(h.current(),{reads:3,writes:0,options:before});
  await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired);
  const configured=h.current();
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,preview),
    {...base,pendingChange:false});
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",null,preview),
    {...base,pendingChange:true});
  assert.deepEqual(h.current(),{...configured,reads:configured.reads+3});
  for(const stale of ["options","target","operand"] as const){
    const conflict=mutationHarness({stale});
    await assert.rejects(conflict.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,preview),/changed before mutation/);
    assert.equal(conflict.current().reads,2);
    assert.equal(conflict.current().writes,0);
  }
  const denied=mutationHarness({denied:true});
  await assert.rejects(denied.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,preview),/DENIED/);
  assert.equal(denied.current().reads,0);
  const invalid=mutationHarness();
  await assert.rejects(invalid.service.updateDropdownCondition("doc","Placements","gristHelper_Private",desired,preview),/public column/);
  assert.equal(invalid.current().reads,0);
  await assert.rejects(invalid.service.updateDropdownCondition("doc","Placements","ActiveMentor",
    {kind:"choice_id_in_record_reflist",recordColumnId:"Class"},preview),/RefList/);
  assert.equal(invalid.current().writes,0);
});

test("guarded dropdown compares exact native text and parsed pair, not logical equivalence",()=>{
  const desiredNative=resolveExistingDropdownCondition(metadata,"Placements","ActiveMentor",desired)!;
  const previous=resolveExistingDropdownCondition(metadata,"Placements","ActiveMentor",{...desired,value:"validé"})!;
  const before={question:"Mentor",dropdownCondition:previous};
  const plan=planGuardedDropdownCondition(before,desiredNative,previous);
  assert.deepEqual(plan.options,{question:"Mentor",dropdownCondition:desiredNative});
  assert.equal(planGuardedDropdownCondition(plan.options,desiredNative,previous).changed,false);
  assert.equal(planGuardedDropdownCondition({},desiredNative,null).changed,true);
  assert.equal(planGuardedDropdownCondition({},null,previous).changed,false);
  for(const observed of [{...previous,text:"("+previous.text+")"},{...previous,parsed:desiredNative.parsed},
    {...previous,parsed:JSON.stringify(JSON.parse(previous.parsed),null,2)},{...previous,other:true}]){
    assert.throws(()=>planGuardedDropdownCondition({dropdownCondition:observed},desiredNative,previous),/differs from expected and desired/);
  }
  assert.throws(()=>planGuardedDropdownCondition(before,desiredNative,null),/differs from expected and desired/);
  assert.throws(()=>planGuardedDropdownCondition({dropdownCondition:{text:"",parsed:"[]"}},null,null),/malformed/);
});
test("guarded dropdown uses one initial schema and existing freshness/readback for preview, write and replay",async()=>{
  const h=mutationHarness(),base={documentId:"doc",tableId:"Placements",columnId:"ActiveMentor",preview:true};
  const previous={...desired,value:"validé"};
  const before=h.current().options;
  for(const preview of [true,false]){
    await assert.rejects(h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,{expected:previous,preview}),/differs from expected and desired/);
  }
  assert.deepEqual(h.current(),{reads:2,writes:0,options:before});
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,{expected:null,preview:true}),{...base,pendingChange:true});
  assert.deepEqual(h.current(),{reads:4,writes:0,options:before});
  await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,{expected:null});
  assert.equal(h.current().reads,7);assert.equal(h.current().writes,1);
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,{expected:null,preview:true}),{...base,pendingChange:false});
  await assert.rejects(h.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,
    {expected:{...desired,choiceColumnId:"Missing"}}));
  assert.equal(h.current().writes,1);
  await assert.rejects(h.service.updateDropdownCondition("doc","Placements","ActiveMentor",null,{expected:previous}),/differs from expected and desired/);
  await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",null,{expected:desired});
  assert.deepEqual(h.current().options,before);assert.equal(h.current().writes,2);
  assert.deepEqual(await h.service.updateDropdownCondition("doc","Placements","ActiveMentor",null,{expected:desired,preview:true}),{...base,pendingChange:false});
  for(const stale of ["options","target","operand"] as const){
    const conflict=mutationHarness({stale});
    await assert.rejects(conflict.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,{expected:null,preview:true}),/changed before mutation/);
    assert.equal(conflict.current().reads,2);assert.equal(conflict.current().writes,0);
  }
  const denied=mutationHarness({denied:true});
  await assert.rejects(denied.service.updateDropdownCondition("doc","Placements","ActiveMentor",desired,{expected:null}),/DENIED/);
  assert.equal(denied.current().reads,0);
  const invalid=mutationHarness();
  await assert.rejects(invalid.service.updateDropdownCondition("doc","Placements","gristHelper_Private",desired,{expected:null}),/public column/);
  assert.equal(invalid.current().reads,0);
});
