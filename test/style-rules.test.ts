import assert from "node:assert/strict";
import test from "node:test";
import { readNativeColumnStyle, planColumnStyle, readNativeColumnStyleSequence,
  planAppendColumnStyleRule, planExistingColumnStyleUpdate,
  planExistingStyleFormulaReplacement, planReorderRowStyleRules, planReorderColumnStyleRules,
  planRemoveColumnStyleRule, exclusiveStyleHelper, planRemoveRowStyleRule, readNativeRowStyleSequence } from "../src/grist/styleRules.js";

const exclusiveNativeRowStyleHelper=(columns:unknown,sections:unknown,fields:unknown,ownerRef:number,helperRef:number,limit:number)=>
  exclusiveStyleHelper({columns,sections,fields,tables:undefined},"raw_row",ownerRef,3,helperRef,limit);
const exclusiveNativeColumnStyleHelper=(columns:unknown,sections:unknown,fields:unknown,ownerRef:number,helperRef:number,limit:number)=>
  exclusiveStyleHelper({columns,sections,fields,tables:undefined},"column",ownerRef,1,helperRef,limit);


test("Column-style priority reorders helpers and colors without changing other options", () => {
  const owner = {
    ownerRef: 4, options: { formRequired: true, rulesOptions: [
      {fillColor:"#112233"},{textColor:"#AABBCC"}] },
    rules: [
      {helperRef:6,formula:"$Qty > 2",style:{fillColor:"#112233"}},
      {helperRef:8,formula:"$Qty < 0",style:{textColor:"#AABBCC"}}
    ]
  };
  const plan = planReorderColumnStyleRules(owner,["$Qty < 0","$Qty > 2"]);
  assert.equal(plan.changed,true);
  assert.deepEqual(plan.refs,[8,6]);
  assert.deepEqual(plan.options,{formRequired:true,rulesOptions:[
    {textColor:"#AABBCC"},{fillColor:"#112233"}]});
  const reordered = {...owner,rules:plan.rules!,options:plan.options!};
  assert.deepEqual(planReorderColumnStyleRules(reordered,["$Qty < 0","$Qty > 2"]),{changed:false});
  for (const order of [["$Qty > 2"],["$Qty > 2","$Qty > 2"],
    ["$Qty > 2","$Qty == 0"],["$Qty > 2","$Qty < 0\\0"]]) {
    assert.throws(()=>planReorderColumnStyleRules(owner,order));
  }
  assert.throws(()=>planReorderColumnStyleRules({...owner,rules:[
    owner.rules[0]!,{...owner.rules[1]!,style:{}}]},["$Qty < 0","$Qty > 2"]));
  assert.throws(()=>planReorderColumnStyleRules({...owner,rules:[
    owner.rules[0]!,{...owner.rules[1]!,formula:"$Qty > 2"}]},
    ["$Qty < 0","$Qty > 2"]));
});

test("Reordering existing raw-row styles preserves helper/color pairing and rejects lossy requests", () => {
  const before = {
    ownerRef: 9, options: { keep: "intact",
      rulesOptions: [{fillColor:"#123456"},{textColor:"#AABBCC"}] },
    rules: [
      {helperRef:6,formula:"$Qty > 0",style:{fillColor:"#123456"}},
      {helperRef:8,formula:"$Qty < 10",style:{textColor:"#AABBCC"}}
    ]
  };
  const plan = planReorderRowStyleRules(before, ["$Qty < 10", "$Qty > 0"]);
  assert(plan.changed);
  assert.deepEqual(plan.refs,[8,6]);
  assert.deepEqual(plan.options,{keep:"intact",rulesOptions:[
    {textColor:"#AABBCC"},{fillColor:"#123456"}]});
  assert.deepEqual(plan.rules,[before.rules[1],before.rules[0]]);
  const reordered = {...before, rules:plan.rules!, options:plan.options!};
  assert.deepEqual(planReorderRowStyleRules(reordered, ["$Qty < 10", "$Qty > 0"]),{changed:false});
  for (const order of [["$Qty > 0"],["$Qty > 0","$Qty > 0"],
    ["$Qty > 0","$Qty == 0"], ["$Qty > 0","$Qty < 10" + String.fromCharCode(0)]]) {
    assert.throws(()=>planReorderRowStyleRules(before,order));
  }
  assert.throws(()=>planReorderRowStyleRules({...before,rules:[
    before.rules[0]!,{...before.rules[1]!,formula:"$Qty > 0"}]},
    ["$Qty > 0","$Qty < 10"]));
  assert.throws(()=>planReorderRowStyleRules({...before,rules:[
    before.rules[0]!,{...before.rules[1]!,style:{}}]},
    ["$Qty < 10","$Qty > 0"]));
});

const tables = {records:[{id:1,fields:{tableId:"Items"}}]};
const columns = (rules: unknown, options: unknown, formula = "") => ({
  records:[
    {id:4,fields:{parentId:1,colId:"Name",rules,widgetOptions:options}},
    {id:6,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",
      isFormula:true,formula}}
  ]
});
const wanted = {conditionFormula:"$Qty > 2",style:{fillColor:"#123456"}};
test("Style creation and idempotent re-read preserve untargeted options", () => {
  const initial = readNativeColumnStyle(tables,columns(null,'{"formRequired":true}'),
    "Items","Name",20);
  const created = planColumnStyle(initial,wanted);
  assert.equal(created.changed,true);
  assert.deepEqual(JSON.parse(created.widgetOptions), {
    formRequired:true,rulesOptions:[{fillColor:"#123456"}]
  });
  const present = readNativeColumnStyle(tables,columns(["L",6],created.widgetOptions,"$Qty > 2"),
    "Items","Name",20);
  assert.equal(planColumnStyle(present,wanted).changed,false);
});
test("Style rules refuse malformed, multiple and ambiguous native helpers", () => {
  for(const rules of [["L",6,7],["L","6"],"not-a-list",["L",0]]) {
    assert.throws(()=>readNativeColumnStyle(tables,columns(rules,"{}"),
      "Items","Name",20));
  }
  assert.throws(()=>readNativeColumnStyle(tables,columns(["L",99],"{}"),
    "Items","Name",20));
  assert.throws(()=>readNativeColumnStyle(tables,columns(null,'{"rulesOptions":[{"fillColor":"red"}]}'),
    "Items","Name",20));
  assert.throws(()=>readNativeColumnStyle({records:[]},columns(null,"{}"),
    "Items","Name",20));
});
test("Style formulas and colors are bounded while ACL rules remain separate", () => {
  const state=readNativeColumnStyle(tables,columns(null,"{}"),"Items","Name",20);
  assert.throws(()=>planColumnStyle(state,{...wanted,conditionFormula:""}));
  assert.throws(()=>planColumnStyle(state,{...wanted,conditionFormula:"x".repeat(4100)}));
  assert.throws(()=>planColumnStyle(state,{...wanted,style:{fillColor:"javascript:1"}}));
  assert.throws(()=>planColumnStyle(state,{...wanted,style:{}}));
});

test("Native conditional bold is boolean, and partial bold edits preserve existing colors", () => {
  const state = readNativeColumnStyle(tables,
    columns(["L", 6], '{"rulesOptions":[{"fillColor":"#112233","fontBold":true}]}'), "Items", "Name", 20);
  assert.deepEqual(planColumnStyle(state, { ...wanted, style: { fontBold: false } }).options.rulesOptions,
    [{ fillColor: "#112233", fontBold: false }]);
  assert.deepEqual(planColumnStyle(state, { ...wanted, style: { textColor: "#ABCDEF" } }).options.rulesOptions,
    [{ textColor: "#ABCDEF", fontBold: true }]);
  assert.throws(() => readNativeColumnStyle(tables,
    columns(["L", 6], '{"rulesOptions":[{"fontBold":"true"}]}'), "Items", "Name", 20), /malformed/);
});

test("Bounded append preserves ordered native style helpers and avoids duplicate rules", () => {
  const two = {records:[
    {id:4,fields:{parentId:1,colId:"Name",rules:["L",6,8],
      widgetOptions:JSON.stringify({formRequired:true,rulesOptions:[
        {fillColor:"#123456"},{textColor:"#FFFFFF"}]})}},
    {id:6,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",
      isFormula:true,formula:"$Qty > 2"}},
    {id:8,fields:{parentId:1,colId:"gristHelper_ConditionalRule2",type:"Any",
      isFormula:true,formula:"$Qty < 0"}}
  ]};
  const initial = readNativeColumnStyleSequence(tables,two,"Items","Name",20);
  assert.equal(initial.rules.length,2);
  assert.throws(()=>readNativeColumnStyle(tables,two,"Items","Name",20));
  const duplicate = planAppendColumnStyleRule(initial,{
    conditionFormula:"$Qty > 2",style:{fillColor:"#123456"}
  });
  assert.deepEqual(duplicate,{changed:false});
  const result = planAppendColumnStyleRule(initial,{
    conditionFormula:"$Qty == 0",style:{fillColor:"#AABBCC"}
  });
  assert.equal(result.changed,true);
  assert.deepEqual(result.options,{
    formRequired:true,rulesOptions:[
      {fillColor:"#123456"},{textColor:"#FFFFFF"},{fillColor:"#AABBCC"}
    ]
  });
  assert.throws(()=>planAppendColumnStyleRule(initial,{
    conditionFormula:"$Qty > 2",style:{textColor:"#123456"}
  }));
  assert.throws(()=>planAppendColumnStyleRule(initial,{
    conditionFormula:"$Qty == 0",style:{fillColor:"red"}
  }));
});

test("Style append rejects malformed, opaque and unfinished native rule sequences", () => {
  const malformed = columns(["L",6], JSON.stringify({rulesOptions:[{fillColor:"bad"}]}), "$Qty > 2");
  assert.throws(()=>readNativeColumnStyleSequence(tables,malformed,"Items","Name",20));
  const pending = readNativeColumnStyleSequence(
    tables,columns(["L",6],"{}",""),"Items","Name",20);
  assert.throws(()=>planAppendColumnStyleRule(pending,wanted));
  assert.throws(()=>readNativeColumnStyleSequence(
    tables,columns(["L",6,6],"{}"),"Items","Name",20));
});

test("Existing multi-rule style update changes one matching formula, preserving other rules", () => {
  const two = {records:[
    {id:4,fields:{parentId:1,colId:"Name",rules:["L",6,8],
      widgetOptions:JSON.stringify({formRequired:true,rulesOptions:[
        {fillColor:"#123456"},{textColor:"#FFFFFF"}]})}},
    {id:6,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",
      isFormula:true,formula:"$Qty > 2"}},
    {id:8,fields:{parentId:1,colId:"gristHelper_ConditionalRule2",type:"Any",
      isFormula:true,formula:"$Qty < 0"}}
  ]};
  const sequence = readNativeColumnStyleSequence(tables,two,"Items","Name",20);
  const changed = planExistingColumnStyleUpdate(sequence,"$Qty > 2",{fillColor:"#ABCDEF"});
  assert.equal(changed.changed,true);
  assert.deepEqual(changed.options,{
    formRequired:true,rulesOptions:[{fillColor:"#ABCDEF"},{textColor:"#FFFFFF"}]
  });
  assert.deepEqual(planExistingColumnStyleUpdate(sequence,"$Qty < 0",
    {textColor:"#FFFFFF"}),{changed:false});
  assert.throws(()=>planExistingColumnStyleUpdate(sequence,"$Qty == 0",
    {fillColor:"#AABBCC"}),/absent or ambiguous/);
  assert.throws(()=>planExistingColumnStyleUpdate(sequence,"$Qty > 2",
    {fillColor:"red"}));
  const duplicate = { ...sequence, rules: [...sequence.rules, {
    helperRef:10,formula:"$Qty > 2",style:{fillColor:"#112233"}
  }] };
  assert.throws(()=>planExistingColumnStyleUpdate(duplicate,"$Qty > 2",
    {fillColor:"#ABCDEF"}),/absent or ambiguous/);
});


test("Replacement of an existing conditional formula preserves both helpers and styles", () => {
  const state = readNativeColumnStyleSequence(tables, {records:[
    {id:4,fields:{parentId:1,colId:"Name",rules:["L",6,8],
      widgetOptions:JSON.stringify({formRequired:true,rulesOptions:[
        {fillColor:"#123456"},{textColor:"#FFFFFF"}]})}},
    {id:6,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",
      isFormula:true,formula:"$Qty > 2"}},
    {id:8,fields:{parentId:1,colId:"gristHelper_ConditionalRule2",type:"Any",
      isFormula:true,formula:"$Qty < 0"}}
  ]}, "Items", "Name", 20);
  const planned = planExistingStyleFormulaReplacement(state,"$Qty > 2","$Qty > 3");
  assert.equal(planned.changed,true);
  assert.equal(planned.helperRef,6);
  assert.deepEqual(planned.rules,[
    {helperRef:6,formula:"$Qty > 3",style:{fillColor:"#123456"}},
    {helperRef:8,formula:"$Qty < 0",style:{textColor:"#FFFFFF"}}
  ]);
  assert.deepEqual(planExistingStyleFormulaReplacement(state,"$Qty > 2","$Qty > 2"),{
    changed:false,helperRef:6,rules:state.rules
  });
  assert.throws(()=>planExistingStyleFormulaReplacement(state,"$Qty == 0","$Qty > 3"),
    /absent or ambiguous/);
  assert.throws(()=>planExistingStyleFormulaReplacement(state,"$Qty > 2","$Qty < 0"),
    /already belongs/);
  assert.throws(()=>planExistingStyleFormulaReplacement(state,"$Qty > 2",""),
    /bounded, nonempty/);
  assert.throws(()=>planExistingStyleFormulaReplacement(state,"$Qty > 2","x".repeat(4097)),
    /bounded, nonempty/);
  const ambiguous = {...state,rules:[...state.rules,{helperRef:10,
    formula:"$Qty > 2",style:{fillColor:"#445566"}}]};
  assert.throws(()=>planExistingStyleFormulaReplacement(ambiguous,"$Qty > 2","$Qty > 3"),
    /absent or ambiguous/);
  const incomplete = {...state,rules:[{...state.rules[0]!,style:{}},state.rules[1]!]};
  assert.throws(()=>planExistingStyleFormulaReplacement(incomplete,"$Qty > 2","$Qty > 3"),
    /incomplete/);
});

test("Native raw section row rules use the table's verified raw view, not a page widget", () => {
  const rows = {records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:31}}]};
  const rawSections = {records:[
    {id:31,fields:{tableRef:1,rules:["L",51],options:JSON.stringify({
      theme:"dark",rulesOptions:[{fillColor:"#334455"}]})}},
    {id:32,fields:{tableRef:1,rules:null,options:"{}"}}
  ]};
  const helpers = {records:[{id:51,fields:{parentId:1,
    colId:"gristHelper_RowConditionalRule",type:"Any",isFormula:true,formula:"$Qty > 2"}}]};
  const state = readNativeRowStyleSequence(rows,rawSections,helpers,"Items",20);
  assert.equal(state.ownerRef,31);
  assert.equal(state.rules[0]?.helperRef,51);
  assert.equal(planAppendColumnStyleRule(state,{
    conditionFormula:"$Qty > 2",style:{fillColor:"#334455"}
  }).changed,false);
  const added = planAppendColumnStyleRule(state,{
    conditionFormula:"$Qty < 0",style:{textColor:"#ABCDEF"}
  });
  assert.equal(added.changed,true);
  assert.deepEqual(added.options,{
    theme:"dark",rulesOptions:[{fillColor:"#334455"},{textColor:"#ABCDEF"}]
  });
});

test("Native row styling rejects missing, foreign and column-style helpers", () => {
  const rows = {records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:31}}]};
  const valid = {records:[{id:31,fields:{tableRef:1,rules:["L",51],options:"{}"}}]};
  const helper = (parentId: number, colId: string) => ({records:[
    {id:51,fields:{parentId,colId,type:"Any",isFormula:true,formula:"$Qty > 2"}}
  ]});
  assert.throws(()=>readNativeRowStyleSequence(rows,valid,
    helper(1,"gristHelper_ConditionalRule"),"Items",20));
  assert.throws(()=>readNativeRowStyleSequence(rows,valid,
    helper(2,"gristHelper_RowConditionalRule"),"Items",20));
  assert.throws(()=>readNativeRowStyleSequence(rows,{records:[
    {id:31,fields:{tableRef:2,rules:["L",51],options:"{}"}}
  ]},helper(1,"gristHelper_RowConditionalRule"),"Items",20));
  assert.throws(()=>readNativeRowStyleSequence(rows,{records:[
    {id:31,fields:{tableRef:1,rules:["L",51,51],options:"{}"}}
  ]},helper(1,"gristHelper_RowConditionalRule"),"Items",20));
  assert.throws(()=>readNativeRowStyleSequence(rows,{records:[
    {id:31,fields:{tableRef:1,rules:["L",51],options:"{broken"}}
  ]},helper(1,"gristHelper_RowConditionalRule"),"Items",20));
});

test("Existing raw-row style colors can be changed by unique formula with identities intact", () => {
  const rows = {records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:31}}]};
  const sections = {records:[{id:31,fields:{tableRef:1,rules:["L",51,52],
    options:JSON.stringify({theme:"dark",rulesOptions:[
      {fillColor:"#334455"},{textColor:"#FFFFFF"}]})}}]};
  const helpers = {records:[
    {id:51,fields:{parentId:1,colId:"gristHelper_RowConditionalRule",type:"Any",
      isFormula:true,formula:"$Qty > 2"}},
    {id:52,fields:{parentId:1,colId:"gristHelper_RowConditionalRule2",type:"Any",
      isFormula:true,formula:"$Qty < 0"}}
  ]};
  const state = readNativeRowStyleSequence(rows,sections,helpers,"Items",20);
  const plan = planExistingColumnStyleUpdate(state,"$Qty > 2",{fillColor:"#ABCDEF"});
  assert.equal(plan.changed,true);
  assert.deepEqual(plan.options,{theme:"dark",rulesOptions:[
    {fillColor:"#ABCDEF"},{textColor:"#FFFFFF"}]});
  assert.equal(state.rules[0]?.helperRef,51);
  assert.deepEqual(planExistingColumnStyleUpdate(state,"$Qty < 0",
    {textColor:"#FFFFFF"}),{changed:false});
  assert.throws(()=>planExistingColumnStyleUpdate(state,"$Qty == 0",
    {fillColor:"#123456"}),/absent or ambiguous/);
  assert.throws(()=>planExistingColumnStyleUpdate(state,"$Qty > 2",
    {fillColor:"red"}),/#RRGGBB/);
});


test("Replacing one native row formula retains raw-section options and sibling rule identities", () => {
  const rows = {records:[{id:1,fields:{tableId:"Items",rawViewSectionRef:31}}]};
  const sections = {records:[{id:31,fields:{tableRef:1,rules:["L",51,52],
    options:JSON.stringify({theme:"dark",rulesOptions:[
      {fillColor:"#334455"},{textColor:"#FFFFFF"}]})}}]};
  const helpers = {records:[
    {id:51,fields:{parentId:1,colId:"gristHelper_RowConditionalRule",type:"Any",
      isFormula:true,formula:"$Qty > 2"}},
    {id:52,fields:{parentId:1,colId:"gristHelper_RowConditionalRule2",type:"Any",
      isFormula:true,formula:"$Qty < 0"}}
  ]};
  const state = readNativeRowStyleSequence(rows,sections,helpers,"Items",20);
  const plan = planExistingStyleFormulaReplacement(state,"$Qty > 2","$Qty > 3");
  assert.equal(plan.changed,true);
  assert.equal(plan.helperRef,51);
  assert.deepEqual(plan.rules,[
    {helperRef:51,formula:"$Qty > 3",style:{fillColor:"#334455"}},
    {helperRef:52,formula:"$Qty < 0",style:{textColor:"#FFFFFF"}}
  ]);
  assert.deepEqual(planExistingStyleFormulaReplacement(state,"$Qty > 2","$Qty > 2"),
    {changed:false,helperRef:51,rules:state.rules});
  assert.throws(()=>planExistingStyleFormulaReplacement(state,"$Qty == 0","$Qty > 3"),
    /absent or ambiguous/);
  assert.throws(()=>planExistingStyleFormulaReplacement(state,"$Qty > 2","$Qty < 0"),
    /already belongs/);
  assert.throws(()=>planExistingStyleFormulaReplacement({...state,rules:[
    state.rules[0]!,{...state.rules[1]!,formula:"$Qty > 2"}
  ]},"$Qty > 2","$Qty > 3"),/absent or ambiguous/);
});


test("Native raw-row style removal keeps sibling colors and refuses unsafe helper ownership", () => {
  const state = {
    ownerRef: 11, options: { theme: "dark", rulesOptions: [
      { fillColor: "#ABCDEF" }, { textColor: "#123456" }
    ] },
    rules: [
      { helperRef: 21, formula: "$Qty > 10", style: { fillColor: "#ABCDEF" } },
      { helperRef: 22, formula: "$Qty < 0", style: { textColor: "#123456" } }
    ]
  };
  const plan = planRemoveRowStyleRule(state, "$Qty < 0");
  assert.equal(plan.helperRef, 22);
  assert.deepEqual(plan.remainingRules, [state.rules[0]]);
  assert.deepEqual(plan.options, {theme:"dark",rulesOptions:[{fillColor:"#ABCDEF"}]});
  assert.throws(() => planRemoveRowStyleRule(state, "$Qty == 9"), /absent/);
  const finalRow = planRemoveRowStyleRule(
    { ...state, options: plan.options, rules: plan.remainingRules }, "$Qty > 10");
  assert.equal(finalRow.helperRef, 21);
  assert.deepEqual(finalRow.remainingRules, []);
  assert.deepEqual(finalRow.options, { theme: "dark", rulesOptions: [] });
  assert.throws(() => planRemoveRowStyleRule(
    { ...state, options: finalRow.options, rules: [] }, "$Qty > 10"), /one to eight/);
  assert.throws(() => planRemoveRowStyleRule({...state,rules:[
    state.rules[0]!, {...state.rules[1]!,formula:"$Qty > 10"}]},
    "$Qty > 10"), /unique/);
  const columns = {records:[
    {id:21,fields:{parentId:3,colId:"gristHelper_RowConditionalRule",type:"Any",isFormula:true,formula:"$Qty > 10",rules:null}},
    {id:22,fields:{parentId:3,colId:"gristHelper_RowConditionalRule2",type:"Any",isFormula:true,formula:"$Qty < 0",rules:null}}
  ]};
  const sections = {records:[{id:11,fields:{tableRef:3,rules:["L",21,22]}},
    {id:12,fields:{tableRef:3,rules:["L"]}}]};
  const fields = {records:[{id:31,fields:{rules:["L"]}}]};
  assert.equal(exclusiveNativeRowStyleHelper(columns,sections,fields,11,22,50),
    "gristHelper_RowConditionalRule2");
  assert.throws(() => exclusiveNativeRowStyleHelper(columns,
    {records:[...sections.records,{id:13,fields:{tableRef:3,rules:["L",22]}}]},
    fields,11,22,50), /shared or foreign/);
  assert.throws(() => exclusiveNativeRowStyleHelper(
    {records:[...columns.records,{id:23,fields:{rules:["L",22]}}]},
    sections,fields,11,22,50), /shared or foreign/);
  assert.throws(() => exclusiveNativeRowStyleHelper(columns,sections,
    {records:[{id:31,fields:{rules:["L",22]}}]},11,22,50), /shared or foreign/);
  assert.throws(() => exclusiveNativeRowStyleHelper(columns,sections,
    {records:[{id:31,fields:{rules:"opaque"}}]},11,22,50), /Malformed/);
  assert.throws(() => exclusiveNativeRowStyleHelper(columns,sections,fields,11,22,2),
    /truncated/);
});

test("Deleting one native column style preserves sibling colors and rejects shared helper ownership", () => {
  const original = {
    ownerRef: 4,
    options: { theme: "dark", rulesOptions: [
      { fillColor: "#112233" }, { textColor: "#AABBCC" }
    ] },
    rules: [
      { helperRef: 6, formula: "$Qty > 2", style: { fillColor: "#112233" } },
      { helperRef: 8, formula: "$Qty < 0", style: { textColor: "#AABBCC" } }
    ]
  };
  const plan = planRemoveColumnStyleRule(original, "$Qty > 2");
  assert.equal(plan.helperRef, 6);
  assert.deepEqual(plan.remainingRules, [original.rules[1]]);
  assert.deepEqual(plan.options, { theme: "dark", rulesOptions: [
    { textColor: "#AABBCC" }
  ] });
  assert.throws(() => planRemoveColumnStyleRule(original, "$Qty == 0"));
  const finalColumn = planRemoveColumnStyleRule(
    { ...original, options: plan.options, rules: plan.remainingRules }, "$Qty < 0");
  assert.equal(finalColumn.helperRef, 8);
  assert.deepEqual(finalColumn.remainingRules, []);
  assert.deepEqual(finalColumn.options, { theme: "dark", rulesOptions: [] });
  assert.throws(() => planRemoveColumnStyleRule(
    { ...original, options: finalColumn.options, rules: [] }, "$Qty < 0"), /one to eight/);
  assert.throws(() => planRemoveColumnStyleRule(
    { ...original, rules: [
      original.rules[0]!, { ...original.rules[1]!, formula: "$Qty > 2" }
    ] }, "$Qty > 2"));
  const columns = { records: [
    { id: 4, fields: { rules: ["L", 6, 8] } },
    { id: 6, fields: { parentId: 1, colId: "gristHelper_ConditionalRule", type: "Any", isFormula: true, rules:null } },
    { id: 8, fields: { parentId: 1, colId: "gristHelper_ConditionalRule2", type: "Any", isFormula: true, rules:null } }
  ] };
  const sections = { records: [{ id: 3, fields: { rules: null } }] };
  const fields = { records: [{ id: 5, fields: { rules: ["L"] } }] };
  assert.equal(exclusiveNativeColumnStyleHelper(
    columns, sections, fields, 4, 6, 20), "gristHelper_ConditionalRule");
  assert.throws(() => exclusiveNativeColumnStyleHelper(
    columns, { records: [{ id: 3, fields: { rules: ["L", 6] } }] },
    fields, 4, 6, 20));
  assert.throws(() => exclusiveNativeColumnStyleHelper(
    { records: [...columns.records, { id: 9, fields: { rules: ["L", 6] } }] },
    sections, fields, 4, 6, 20));
  assert.throws(() => exclusiveNativeColumnStyleHelper(
    columns, sections, { records: [{ id: 5, fields: { rules: ["L", 6] } }] },
    4, 6, 20));
  assert.throws(() => exclusiveNativeColumnStyleHelper(
    columns, sections, { records: [{ id: 5, fields: { rules: "opaque" } }] },
    4, 6, 20));
});


test("Independent style projection retains ordered opaque neighbors and analyzes known formulas", async () => {
  const {inspectNativeStyleRules} = await import("../src/grist/styleRules.js");
  const metadata = {records:[
    {id:4,fields:{parentId:1,colId:"Name",type:"Text",rules:["L",6,7,8],
      widgetOptions:'{"rulesOptions":[{"fillColor":"#112233"},{"future":"secret"},{"fontItalic":true}]}'}},
    {id:5,fields:{parentId:1,colId:"Qty",type:"Int"}},
    {id:6,fields:{parentId:1,colId:"gristHelper_ConditionalRule",type:"Any",isFormula:true,formula:"$Qty > 0"}},
    {id:8,fields:{parentId:1,colId:"gristHelper_ConditionalRule2",type:"Any",isFormula:true,formula:"$Qty < 0"}}
  ]};
  const observed = inspectNativeStyleRules(tables,metadata,undefined,undefined,"Items","Name",undefined,20,true);
  assert.equal(observed.persistedStyleVerified,false);
  assert.equal(observed.rules.length,3);
  assert.equal(observed.rules[0]?.conditionFormula,"$Qty > 0");
  assert.deepEqual(observed.rules[0]?.style,{fillColor:"#112233"});
  assert.deepEqual(observed.rules[1],{style:{},status:"protected"});
  assert.deepEqual(observed.rules[2]?.style,{fontItalic:true});
  assert.match(JSON.stringify(observed.rules[0]?.dependencyAnalysis),/"status":"ok"/);
  assert(!JSON.stringify(observed).includes("secret"));
  assert.throws(()=>readNativeColumnStyleSequence(tables,metadata,"Items","Name",20));
});


test("Differential style edits preserve unknown attributes and opaque neighbors", async () => {
  const {planStyleMutation} = await import("../src/grist/styleRules.js");
  const rules=[{helperRef:1,formula:"$Qty > 0",style:{fontBold:true,future:"opaque"}},
    {helperRef:2,formula:"",style:{future:"neighbor"}},
    {helperRef:3,formula:"$Qty < 0",style:{fontItalic:true}}];
  const sequence={ownerRef:4,rules,options:{keep:true,rulesOptions:rules.map(rule=>rule.style)}};
  const updated=planStyleMutation(sequence,{kind:"update",conditionFormula:"$Qty > 0",style:{textColor:"#112233"}});
  assert.deepEqual(updated.rules[0]?.style,{fontBold:true,future:"opaque",textColor:"#112233"});
  assert.deepEqual(updated.rules[1],rules[1]);
  const moved=planStyleMutation(sequence,{kind:"move_before",conditionFormula:"$Qty < 0",beforeFormula:"$Qty > 0"});
  assert.deepEqual(moved.rules,[rules[2],rules[0],rules[1]]);
  const removed=planStyleMutation(sequence,{kind:"remove",conditionFormula:"$Qty > 0",confirmRemoveRule:true});
  assert.deepEqual(removed.rules,rules.slice(1));
  assert.equal(removed.remove,1);
});


test("Native helper result classification never returns arbitrary cell payloads",async()=>{
  const {classifyNativeCalculation}=await import("../src/grist/nativeCalculation.js");
  const actual=classifyNativeCalculation({records:[{id:1,fields:{a:true,b:false,c:null,d:["E","private"],e:["C"],f:"private"}}]},
    [1,2],["a","b","c","d","e","f","g",undefined]);
  assert.deepEqual(actual,[{recordId:1,observation:"returned",results:["true","false","null","error","censored","non_boolean","unknown","unknown"]},
    {recordId:2,observation:"not_returned"}]);
  assert.equal(classifyNativeCalculation({records:[{id:3,fields:{}}]},[1],["a"]),undefined);
});
