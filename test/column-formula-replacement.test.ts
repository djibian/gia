import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inspectColumnFormulas, planColumnFormulaReplacements, verifyColumnFormulaReplacements,
  type ColumnFormulaKind, type TriggerRecalculation
} from "../src/grist/columnFormulaReplacement.js";

const inspectColumnFormula = (raw: unknown, columnId: string, limit: number, dependencies = false) =>
  inspectColumnFormulas(raw,[columnId],limit,dependencies)[0]!.observation;

const planColumnFormulaReplacement=(raw:unknown,columnId:string,formula:string,limit:number,
  formulaKind:ColumnFormulaKind="calculated",recalculation?:TriggerRecalculation)=>{
  const [{fields}]=planColumnFormulaReplacements(raw,[{columnId,formula,formulaKind,recalculation}],limit) as [{fields:Record<string,unknown>}];
  return {changed:Object.keys(fields).length>0,fields};
};
const verifyColumnFormulaReplacement=(before:unknown,after:unknown,columnId:string,formula:string,limit:number,
  formulaKind:ColumnFormulaKind="calculated",recalculation?:TriggerRecalculation)=>
  verifyColumnFormulaReplacements(before,after,[{columnId,formula,formulaKind,recalculation}],limit);

const before = {
  columns: [
    { id: "Code", fields: { colRef: 1, type: "Text", isFormula: false, label: "Code" } },
    { id: "Calculated", fields: {
      colRef: 2, type: "Text", isFormula: true, formula: "$Code", label: "Display"
    } },
    { id: "Unrelated", fields: {
      colRef: 3, type: "Int", isFormula: true, formula: "1", widgetOptions: "{}"
    } }
  ]
};
const changed = {
  columns: before.columns.map(column => column.id === "Calculated"
    ? { ...column, fields: { ...column.fields, formula: '$Code + "!"' } }
    : column)
};

test("replacement verifies existing formula, exact persisted value and untouched columns", () => {
  assert.deepEqual(planColumnFormulaReplacement(before, "Calculated", "$Code", 10),
    { changed: false, fields: {} });
  assert.deepEqual(planColumnFormulaReplacement(before, "Calculated", '$Code + "!"', 10),
    { changed: true, fields: {formula: '$Code + "!"'} });
  verifyColumnFormulaReplacement(before, changed, "Calculated", '$Code + "!"', 10);
  assert.deepEqual(planColumnFormulaReplacement(changed, "Calculated", '$Code + "!"', 10),
    { changed: false, fields: {} });
});

test("formula replacement rejects unsafe targets, incomplete reads and invalid formulas", () => {
  assert.throws(() => planColumnFormulaReplacement(before, "Code", "1", 10));
  assert.throws(() => planColumnFormulaReplacement(before, "Missing", "1", 10));
  assert.throws(() => planColumnFormulaReplacement(before, "Calculated", "", 10));
  assert.throws(() => planColumnFormulaReplacement(before, "Calculated", "\u0000", 10));
  assert.throws(() => planColumnFormulaReplacement(before, "Calculated", "x", 3));
  assert.throws(() => planColumnFormulaReplacement({
    columns: [...before.columns, before.columns[0]]
  }, "Calculated", "x", 10));
});

test("postcondition rejects changed unrelated schema, refs, formulas and non-effect", () => {
  assert.throws(() => verifyColumnFormulaReplacement(before, before,
    "Calculated", '$Code + "!"', 10));
  assert.throws(() => verifyColumnFormulaReplacement(before, {
    columns: changed.columns.map(column => column.id === "Unrelated"
      ? { ...column, fields: { ...column.fields, formula: "2" } } : column)
  }, "Calculated", '$Code + "!"', 10));
  assert.throws(() => verifyColumnFormulaReplacement(before, {
    columns: changed.columns.map(column => column.id === "Calculated"
      ? { ...column, fields: { ...column.fields, colRef: 99 } } : column)
  }, "Calculated", '$Code + "!"', 10));
});

const trigger = (deps: unknown = ["L", 1], extra: Record<string, unknown> = {}) => ({
  columns: [...before.columns, {id: "Trigger", fields: {
    colRef: 4, type: "Text", isFormula: false, formula: "$Code",
    recalcWhen: 0, recalcDeps: deps, ...extra
  }}]
});

test("explicit trigger formula replacement preserves supported DEFAULT ownership and dependency", () => {
  for (const deps of [null, ["L", 1]]) {
    const source = trigger(deps);
    const dest = trigger(deps, {formula: '$Code + "!"'});
    assert.deepEqual(planColumnFormulaReplacement(source, "Trigger", '$Code + "!"', 10, "trigger"),
      {changed: true, fields: {formula: '$Code + "!"'}});
    verifyColumnFormulaReplacement(source, dest, "Trigger", '$Code + "!"', 10, "trigger");
    assert.deepEqual(planColumnFormulaReplacement(dest, "Trigger", '$Code + "!"', 10, "trigger"),
      {changed: false, fields: {}});
    assert.throws(() => planColumnFormulaReplacement(source, "Trigger", "1", 10));
  }
  assert.deepEqual(planColumnFormulaReplacement(trigger(null, {type: "Choice"}), "Trigger",
    "'New'", 10, "trigger"), {changed: true, fields: {formula: "'New'"}});
});

test("trigger replacement fails closed on ordinary data, calculated columns and unsupported native dependencies", () => {
  for (const raw of [trigger(["L", 99]), trigger(["L", 1, 1]),
    trigger(undefined, {recalcDeps: undefined}), trigger(null, {recalcWhen: 99}),
    trigger(null, {type: "Attachments"}), trigger(null, {formula: ""})]) {
    assert.throws(() => planColumnFormulaReplacement(raw, "Trigger", "1", 10, "trigger"));
  }
  assert.throws(() => planColumnFormulaReplacement(before, "Code", "1", 10, "trigger"));
  assert.throws(() => planColumnFormulaReplacement(before, "Calculated", "1", 10, "trigger"));
  assert.throws(() => verifyColumnFormulaReplacement(trigger(), trigger(null, {formula: "1"}),
    "Trigger", "1", 10, "trigger"));
});

test("formula inspection separates lexical hints, persisted trigger modes and unsupported metadata", () => {
  for (const [mode, name] of [[0,"default"],[1,"never"],[2,"manual_updates"]] as const) {
    const actual = inspectColumnFormula(trigger(["L",1,2], {recalcWhen:mode}), "Trigger", 10, true);
    assert.deepEqual(actual, {status:"observed",formulaKind:"trigger",formula:"$Code",
      recalculation:{status:"observed",mode:name,dependencyColumnIds:["Code","Calculated"]},
      dependencyAnalysis:{references:[{reference:"Code",status:"ok",resolved:{columnId:"Code",type:"Text"}}],truncated:false}});
  }
  assert.deepEqual(inspectColumnFormula(trigger(["L",4]),"Trigger",10),
    {status:"observed",formulaKind:"trigger",formula:"$Code",
      recalculation:{status:"observed",mode:"default",dependencyColumnIds:["Trigger"]}});
  for (const deps of [["L",99],["L",1,1],["C"]]) {
    assert.deepEqual(inspectColumnFormula(trigger(deps),"Trigger",10),
      {status:"observed",formulaKind:"trigger",formula:"$Code",recalculation:{status:"incomplete",mode:"default"}});
  }
  assert.deepEqual(inspectColumnFormula(trigger(null,{recalcWhen:99}),"Trigger",10),
    {status:"observed",formulaKind:"trigger",formula:"$Code",recalculation:{status:"incomplete"}});
  assert.deepEqual(inspectColumnFormula(before,"Calculated",10),
    {status:"observed",formulaKind:"calculated",formula:"$Code"});
  assert.throws(()=>inspectColumnFormula(before,"gristHelper_Secret",10),/public/);
  assert.throws(()=>inspectColumnFormula(before,"Calculated",3),/incomplete/);
});

test("differential trigger policy resolves stable multiple/self dependencies and verifies exact native fields", () => {
  const source = trigger();
  const policy = {mode:"default",dependencyColumnIds:["Code","Calculated","Trigger"]} as const;
  const destination = trigger(["L",1,2,4]);
  assert.deepEqual(planColumnFormulaReplacement(source,"Trigger","$Code",10,"trigger",policy),
    {changed:true,fields:{recalcDeps:["L",1,2,4]}});
  verifyColumnFormulaReplacement(source,destination,"Trigger","$Code",10,"trigger",policy);
  assert.deepEqual(planColumnFormulaReplacement(destination,"Trigger","$Code",10,"trigger",policy),
    {changed:false,fields:{}});
  for (const [mode, value] of [["never",1],["manual_updates",2]] as const) {
    const next = {mode,dependencyColumnIds:[]} as const;
    const after = trigger(null,{recalcWhen:value});
    assert.deepEqual(planColumnFormulaReplacement(destination,"Trigger","$Code",10,"trigger",next),
      {changed:true,fields:{recalcWhen:value,recalcDeps:null}});
    verifyColumnFormulaReplacement(destination,after,"Trigger","$Code",10,"trigger",next);
    assert.deepEqual(planColumnFormulaReplacement(after,"Trigger","1",10,"trigger"),
      {changed:true,fields:{formula:"1"}});
    assert.throws(()=>verifyColumnFormulaReplacement(destination,after,"Trigger","$Code",10,"trigger",policy));
  }
  for (const dependencyColumnIds of [["Missing"],["Code","Code"],["gristHelper_Private"],["id"]]) {
    assert.throws(()=>planColumnFormulaReplacement(source,"Trigger","$Code",10,"trigger",
      {mode:"default",dependencyColumnIds}));
  }
  assert.throws(()=>planColumnFormulaReplacement(source,"Trigger","$Code",10,"trigger",
    {mode:"never",dependencyColumnIds:["Code"]}));
  assert.throws(()=>planColumnFormulaReplacement(before,"Calculated","1",10,"calculated",
    {mode:"never",dependencyColumnIds:[]}));
  assert.throws(()=>verifyColumnFormulaReplacement(source,
    {columns:destination.columns.map(c=>c.id==="Code"?{...c,fields:{...c.fields,label:"changed"}}:c)},
    "Trigger","$Code",10,"trigger",policy));
});

test("replacement supports the same trigger types as creation",()=>{
  for (const type of ["Numeric","Int","Bool","Date","DateTime:UTC","DateTime:Europe/Paris","Any","ChoiceList","Ref:Targets","RefList:Targets"]) {
    assert.deepEqual(planColumnFormulaReplacement(trigger(null,{type}),"Trigger","1",10,"trigger"),
      {changed:true,fields:{formula:"1"}});
  }
});


test("formula-set planning and verification preserves every untargeted native field",()=>{
  const source=trigger();
  const replacements=[
    {columnId:"Calculated",formula:"$Code + '!'"},
    {columnId:"Trigger",formula:"$Code",formulaKind:"trigger",recalculation:{mode:"never",dependencyColumnIds:[]}},
    {columnId:"Unrelated",formula:"1"}
  ] as const;
  const planned=planColumnFormulaReplacements(source,replacements,10);
  assert.deepEqual(planned,[{id:"Calculated",fields:{formula:"$Code + '!'"}},
    {id:"Trigger",fields:{recalcWhen:1,recalcDeps:null}},{id:"Unrelated",fields:{}}]);
  const after={columns:source.columns.map(c=>({...c,fields:{...c.fields,...planned.find(p=>p.id===c.id)?.fields}}))};
  verifyColumnFormulaReplacements(source,after,replacements,10);
  assert.throws(()=>verifyColumnFormulaReplacements(source,{columns:after.columns.map(c=>
    c.id==="Unrelated"?{...c,fields:{...c.fields,widgetOptions:"changed"}}:c)},replacements,10));
  assert.throws(()=>planColumnFormulaReplacements(source,[replacements[0],replacements[0]],10));
  assert.throws(()=>planColumnFormulaReplacements(source,[replacements[0],{columnId:"Code",formula:"1"}],10));
});

test("guarded formula reconciliation accepts only expected or already-desired logical fields",()=>{
  const desired={columnId:"Calculated",formula:"$Code + '!'",expected:{formula:"$Code"}};
  assert.deepEqual(planColumnFormulaReplacements(before,[desired],10),[{id:"Calculated",fields:{formula:desired.formula}}]);
  const after={columns:before.columns.map(c=>c.id==="Calculated"?{...c,fields:{...c.fields,formula:desired.formula}}:c)};
  verifyColumnFormulaReplacements(before,after,[desired],10);
  assert.deepEqual(planColumnFormulaReplacements(after,[desired],10),[{id:"Calculated",fields:{}}]);
  assert.throws(()=>planColumnFormulaReplacements(before,[{...desired,expected:{formula:"unrelated"}}],10),/conflict/);
  const blank={columns:before.columns.map(c=>c.id==="Calculated"?{...c,fields:{...c.fields,formula:""}}:c)};
  assert.deepEqual(planColumnFormulaReplacements(blank,[{...desired,expected:{formula:""}}],10),
    [{id:"Calculated",fields:{formula:desired.formula}}]);
  const policy={mode:"default",dependencyColumnIds:["Code","Calculated"]} as const;
  const old={mode:"default",dependencyColumnIds:["Code"]} as const;
  const change={columnId:"Trigger",formula:"new",formulaKind:"trigger",recalculation:policy,
    expected:{formula:"$Code",recalculation:old}} as const;
  assert.deepEqual(planColumnFormulaReplacements(trigger(),[change],10),[{id:"Trigger",fields:{formula:"new",recalcDeps:["L",1,2]}}]);
  assert.deepEqual(planColumnFormulaReplacements(trigger(["L",1,2]),[change],10),[{id:"Trigger",fields:{formula:"new"}}]);
  assert.deepEqual(planColumnFormulaReplacements(trigger(["L",1],{formula:"new"}),[change],10),[{id:"Trigger",fields:{recalcDeps:["L",1,2]}}]);
  assert.deepEqual(planColumnFormulaReplacements(trigger(["L",1,2],{formula:"new"}),[change],10),[{id:"Trigger",fields:{}}]);
  for(const native of [trigger(["L",2]),trigger(["L",2,1]),trigger(["L",1],{recalcWhen:2}),trigger(null,{recalcWhen:1})])
    assert.throws(()=>planColumnFormulaReplacements(native,[change],10),/conflict/);
  const noDeps={...change,expected:{formula:"$Code",recalculation:{mode:"default",dependencyColumnIds:[]}}} as const;
  assert.deepEqual(planColumnFormulaReplacements(trigger(["L"]),[noDeps],10),[{id:"Trigger",fields:{formula:"new",recalcDeps:["L",1,2]}}]);
  assert.throws(()=>planColumnFormulaReplacements(trigger(),[{...change,expected:{formula:"$Code"}}],10),/requested fields/);
  assert.throws(()=>planColumnFormulaReplacements(trigger(),[{...change,recalculation:undefined}],10),/requested fields/);
  assert.throws(()=>planColumnFormulaReplacements(trigger(),[{...change,expected:{formula:"$Code",recalculation:{mode:"default",dependencyColumnIds:["Missing"]}}}],10));
  assert.throws(()=>planColumnFormulaReplacements(trigger(),[desired,{...change,expected:{formula:"wrong",recalculation:old}}],10),/conflict/);
  for(const expected of [{formula:"\0"},{formula:"x".repeat(4097)},{formula:"$Code",extra:true}])
    assert.throws(()=>planColumnFormulaReplacements(before,[{...desired,expected}],10),/Guarded replacement/);
});
