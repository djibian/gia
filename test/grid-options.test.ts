import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeGridOptions,
  resolveGridOptionsUpdate, inspectFrozenColumns, inspectGridRowHeight
} from "../src/grist/gridOptions.js";

const tableWidget = {
  id: 21,
  type: "record",
  options: {
    verticalGridlines: false,
    customView: { keep: true },
    unrelated: [1, 2, 3]
  }
};

test("normalizes documented grid defaults only for missing settings", () => {
  assert.deepEqual(normalizeGridOptions(tableWidget), {
    gridOptions: {
      verticalGridlines: false,
      horizontalGridlines: true,
      zebraStripes: false,
      rowNumbers: "number"
    }
  });

  assert.deepEqual(normalizeGridOptions({ id: 1, type: "record" }), {
    gridOptions: {
      verticalGridlines: true,
      horizontalGridlines: true,
      zebraStripes: false,
      rowNumbers: "number"
    }
  });

  assert.equal(normalizeGridOptions({ id: 2, type: "single", options: {} }), undefined);
});

test("marks malformed present values incomplete instead of replacing them with defaults", () => {
  assert.deepEqual(
    normalizeGridOptions({
      id: 21,
      type: "record",
      options: {
        verticalGridlines: "yes",
        horizontalGridlines: false,
        zebraStripes: true,
        rowNumbers: "unexpected"
      }
    }),
    {
      gridOptions: {
        horizontalGridlines: false,
        zebraStripes: true
      },
      gridOptionsNormalizationIncomplete: true
    }
  );

  assert.deepEqual(normalizeGridOptions({ id: 21, type: "record", options: "broken" }), {
    gridOptions: {},
    gridOptionsNormalizationIncomplete: true
  });
});

test("updates only targeted grid settings while preserving every unrelated option", () => {
  const result = resolveGridOptionsUpdate(tableWidget, {
    horizontalGridlines: false,
    zebraStripes: true,
    rowNumbers: "rowId"
  });

  assert.deepEqual(result.options, {
    verticalGridlines: false,
    horizontalGridlines: false,
    zebraStripes: true,
    rowNumbers: "rowId",
    customView: { keep: true },
    unrelated: [1, 2, 3]
  });
  assert.deepEqual(JSON.parse(result.optionsJson), result.options);
  assert.deepEqual(tableWidget.options, {
    verticalGridlines: false,
    customView: { keep: true },
    unrelated: [1, 2, 3]
  });
});

test("allows an absent options object but refuses malformed current options and non-table targets", () => {
  assert.deepEqual(
    resolveGridOptionsUpdate({ id: 21, type: "record" }, { rowNumbers: "hidden" }).options,
    { rowNumbers: "hidden" }
  );
  assert.throws(
    () =>
      resolveGridOptionsUpdate(
        { id: 21, type: "record", options: "broken" },
        { zebraStripes: true }
      ),
    /refusing to overwrite/
  );
  assert.throws(
    () => resolveGridOptionsUpdate({ id: 21, type: "chart", options: {} }, { zebraStripes: true }),
    /not a table widget/
  );
});

test("frozen prefix follows native field order, clamp and stable visible identity",()=>{
  const widget={...tableWidget,tableRef:2,tableId:"People"};
  const tables={tables:[{id:"People",fields:{tableRef:2},columns:["A","B","C"].map((id,i)=>({id,fields:{colRef:11+i}}))}]};
  const fields={records:[{id:31,fields:{parentId:21,colRef:13,parentPos:3,width:100}},
    {id:32,fields:{parentId:21,colRef:11,parentPos:1,width:100}},
    {id:33,fields:{parentId:21,colRef:12,parentPos:2,width:100}}]};
  const metadata={tables,fields};
  assert.deepEqual(inspectFrozenColumns(widget,metadata),{status:"observed",columnIds:[],clamped:false});
  const options=resolveGridOptionsUpdate(widget,{frozenColumnIds:["A","B"]},metadata).options;
  assert.deepEqual(options,{...widget.options,numFrozen:2});
  assert.deepEqual(inspectFrozenColumns({...widget,options},metadata),{status:"observed",columnIds:["A","B"],clamped:false});
  assert.deepEqual(inspectFrozenColumns({...widget,options:{numFrozen:9}},metadata),{status:"observed",columnIds:["A","B"],clamped:true});
  assert.deepEqual(resolveGridOptionsUpdate({...widget,options},{frozenColumnIds:[]},metadata).options,{...widget.options,numFrozen:0});
  assert.deepEqual(resolveGridOptionsUpdate(widget,{frozenColumnIds:[]},metadata).options,widget.options);
  for(const frozenColumnIds of [["B"],["A","A"],["A","C"],["A","B","C"],["Missing"]])
    assert.throws(()=>resolveGridOptionsUpdate(widget,{frozenColumnIds},metadata),/exact leading/);
  const guarded={frozenColumnIds:["A","B"],expectedFrozenColumnIds:[]};
  assert.deepEqual(resolveGridOptionsUpdate(widget,guarded,metadata).options,options);
  assert.deepEqual(resolveGridOptionsUpdate({...widget,options},guarded,metadata).options,options);
  for(const numFrozen of [1,9])
    assert.throws(()=>resolveGridOptionsUpdate({...widget,options:{numFrozen}},guarded,metadata),/conflicts/);
  assert.throws(()=>resolveGridOptionsUpdate({...widget,options},{...guarded,expectedFrozenColumnIds:["B"]},metadata),/public table and valid/);
  assert.throws(()=>resolveGridOptionsUpdate(widget,{...guarded,zebraStripes:true},metadata),/standalone/);
  assert.throws(()=>resolveGridOptionsUpdate(widget,{expectedFrozenColumnIds:[]},metadata));
  const protectedTable={...widget,tableId:"_grist_Tables"};
  const protectedMetadata={...metadata,tables:{tables:[{...tables.tables[0]!,id:"_grist_Tables"}]}};
  assert.throws(()=>resolveGridOptionsUpdate(protectedTable,guarded,protectedMetadata),/public table and valid/);
  const tied=structuredClone(fields);
  tied.records[0]!.fields.parentPos=2;
  for(const invalid of [undefined,{tables,fields:tied},{tables,fields:{records:[...fields.records,{id:99,fields:{parentId:21,colRef:99,parentPos:4}}]}}]){
    assert.deepEqual(inspectFrozenColumns(widget,invalid),{status:"incomplete"});
    assert.throws(()=>resolveGridOptionsUpdate(widget,{frozenColumnIds:[]},invalid));
  }
  assert.deepEqual(inspectFrozenColumns({...widget,options:{numFrozen:"2"}},metadata),{status:"incomplete"});
});

test("row height reconciles native automatic, limited and uniform modes without disturbing other options",()=>{
  assert.deepEqual(inspectGridRowHeight(tableWidget),{status:"observed",mode:"auto"});
  const uniform=resolveGridOptionsUpdate(tableWidget,{rowHeight:{mode:"uniform",lines:3}}).options;
  assert.deepEqual(uniform,{...tableWidget.options,rowHeight:3,rowHeightUniform:true});
  assert.deepEqual(inspectGridRowHeight({...tableWidget,options:uniform}),{status:"observed",mode:"uniform",lines:3});
  const limited=resolveGridOptionsUpdate({...tableWidget,options:uniform},{rowHeight:{mode:"limited",lines:3}}).options;
  assert.deepEqual(limited,{...uniform,rowHeightUniform:false});
  assert.deepEqual(inspectGridRowHeight({...tableWidget,options:limited}),{status:"observed",mode:"limited",lines:3});
  const auto=resolveGridOptionsUpdate({...tableWidget,options:uniform},{rowHeight:{mode:"auto"}}).options;
  assert.deepEqual(auto,{...tableWidget.options,rowHeightUniform:true});
  assert.deepEqual(inspectGridRowHeight({...tableWidget,options:auto}),{status:"observed",mode:"auto"});
  assert.deepEqual(resolveGridOptionsUpdate({...tableWidget,options:auto},{rowHeight:{mode:"auto"}}).options,auto);
  for(const options of [{rowHeight:"2"},{rowHeight:101},{rowHeight:-1},{rowHeight:1.5},{rowHeightUniform:"true"}]){
    const target={...tableWidget,options};
    assert.deepEqual(inspectGridRowHeight(target),{status:"incomplete"});
    assert.throws(()=>resolveGridOptionsUpdate(target,{rowHeight:{mode:"auto"}}));
    assert.deepEqual(resolveGridOptionsUpdate(target,{zebraStripes:true}).options,{...options,zebraStripes:true});
  }
});

test("guarded row height validates both modes and compares active native state without changing dormant options",()=>{
  const widget={...tableWidget,tableRef:2,tableId:"People",options:{...tableWidget.options,rowHeight:0,rowHeightUniform:true}};
  const desired={mode:"limited" as const,lines:3};
  const guarded={rowHeight:desired,expectedRowHeight:{mode:"auto" as const}};
  const plan=resolveGridOptionsUpdate(widget,guarded).options;
  assert.deepEqual(plan,{...widget.options,rowHeight:3,rowHeightUniform:false});
  assert.deepEqual(resolveGridOptionsUpdate({...widget,options:plan},guarded).options,plan);
  assert.deepEqual(resolveGridOptionsUpdate(widget,{rowHeight:{mode:"auto"},expectedRowHeight:desired}).options,widget.options);
  assert.throws(()=>resolveGridOptionsUpdate({...widget,options:{rowHeight:3,rowHeightUniform:true}},guarded),/conflicts/);
  assert.throws(()=>resolveGridOptionsUpdate({...widget,options:plan},{...guarded,expectedRowHeight:{mode:"limited",lines:0}}),/valid prior mode/);
  assert.throws(()=>resolveGridOptionsUpdate({...widget,options:{rowHeightUniform:"true"}},guarded),/malformed/);
  assert.throws(()=>resolveGridOptionsUpdate({...widget,options:undefined},guarded),/native options object/);
  assert.throws(()=>resolveGridOptionsUpdate({...widget,tableId:"_grist_Tables"},guarded),/public table/);
  assert.throws(()=>resolveGridOptionsUpdate(widget,{...guarded,zebraStripes:true}),/standalone/);
  assert.throws(()=>resolveGridOptionsUpdate(widget,{expectedRowHeight:{mode:"auto"}}));
});
