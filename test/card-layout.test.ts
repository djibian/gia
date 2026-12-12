import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeCardLayout,
  resolveCardLayoutUpdate, planGuardedCardLayout
} from "../src/grist/cardLayout.js";

const tables = {
  tables: [
    {
      id: "People",
      fields: { tableRef: 1 },
      columns: [
        { id: "Name", fields: { colRef: 11, type: "Text" } },
        { id: "Email", fields: { colRef: 12, type: "Text" } }
      ]
    }
  ]
};

const widget = { id: 7, tableRef: 1 };

const sectionFields = {
  records: [
    { id: 101, fields: { parentId: 7, parentPos: 2, colRef: 11, width: 120 } },
    { id: 102, fields: { parentId: 7, parentPos: 1, colRef: 12, width: 0 } }
  ]
};

test("normalizes private card-layout field refs to stable column IDs", () => {
  assert.deepEqual(
    normalizeCardLayout(
      widget,
      {
        children: [
          { leaf: 101, size: 40 },
          { leaf: 102 }
        ]
      },
      tables,
      sectionFields
    ),
    {
      cardLayout: {
        root: {
          kind: "group",
          children: [
            { kind: "field", columnId: "Name", size: 40 },
            { kind: "field", columnId: "Email" }
          ]
        },
        unplacedColumnIds: []
      }
    }
  );
});

test("reports implicit native layout as stable unplaced visible fields", () => {
  assert.deepEqual(
    normalizeCardLayout(widget, undefined, tables, sectionFields),
    {
      cardLayout: {
        unplacedColumnIds: ["Email", "Name"]
      }
    }
  );
});

test("prunes stale native field refs after hide and accepts a re-shown field with a new ref", () => {
  const hiddenFields = {
    records: [
      { id: 101, fields: { parentId: 7, parentPos: 1, colRef: 11, width: 120 } }
    ]
  };
  assert.deepEqual(
    normalizeCardLayout(
      widget,
      { children: [{ leaf: 101 }, { leaf: 102 }] },
      tables,
      hiddenFields
    ),
    {
      cardLayout: {
        root: { kind: "field", columnId: "Name" },
        unplacedColumnIds: []
      }
    }
  );

  const reshownFields = {
    records: [
      { id: 101, fields: { parentId: 7, parentPos: 1, colRef: 11, width: 120 } },
      { id: 202, fields: { parentId: 7, parentPos: 2, colRef: 12, width: 0 } }
    ]
  };
  assert.deepEqual(
    normalizeCardLayout(
      widget,
      { children: [{ leaf: 101 }, { leaf: 102 }] },
      tables,
      reshownFields
    ),
    {
      cardLayout: {
        root: { kind: "field", columnId: "Name" },
        unplacedColumnIds: ["Email"]
      }
    }
  );
});

test("resolves a complete stable-column layout to private field refs", () => {
  assert.deepEqual(
    resolveCardLayoutUpdate(widget, tables, sectionFields, {
      root: {
        kind: "group",
        children: [
          { kind: "field", columnId: "Email", size: 25 },
          { kind: "field", columnId: "Name" }
        ]
      }
    }),
    {
      layoutSpecJson: JSON.stringify({
        children: [
          { leaf: 102, size: 25 },
          { leaf: 101 }
        ]
      }),
      expectedLayout: {
        root: {
          kind: "group",
          children: [
            { kind: "field", columnId: "Email", size: 25 },
            { kind: "field", columnId: "Name" }
          ]
        },
        unplacedColumnIds: []
      }
    }
  );
});

test("fails closed for missing, duplicate, unknown or malformed layout state", () => {
  assert.throws(
    () =>
      resolveCardLayoutUpdate(widget, tables, sectionFields, {
        root: { kind: "field", columnId: "Name" }
      }),
    /missing column "Email"/
  );

  assert.throws(
    () =>
      resolveCardLayoutUpdate(widget, tables, sectionFields, {
        root: {
          kind: "group",
          children: [
            { kind: "field", columnId: "Name" },
            { kind: "field", columnId: "Name" }
          ]
        }
      }),
    /appears more than once/
  );

  assert.throws(
    () =>
      resolveCardLayoutUpdate(widget, tables, sectionFields, {
        root: {
          kind: "group",
          children: [
            { kind: "field", columnId: "Missing" },
            { kind: "field", columnId: "Email" }
          ]
        }
      }),
    /not a currently visible/
  );

  assert.deepEqual(
    normalizeCardLayout(widget, { children: [{ leaf: 999 }] }, tables, sectionFields),
    {
      cardLayout: {
        unplacedColumnIds: ["Email", "Name"]
      }
    }
  );
  assert.deepEqual(
    normalizeCardLayout(widget, { children: [{ leaf: "bad" }] }, tables, sectionFields),
    { cardLayoutNormalizationIncomplete: true }
  );
});

test("requires finite positive native flex sizes", () => {
  assert.throws(
    () =>
      resolveCardLayoutUpdate(widget, tables, sectionFields, {
        root: {
          kind: "group",
          children: [
            { kind: "field", columnId: "Email", size: 0 },
            { kind: "field", columnId: "Name" }
          ]
        }
      }),
    /finite positive/
  );
});

test("guarded Card layout requires exact complete native trees, including on replay",()=>{
  const prior={root:{kind:"group" as const,children:[
    {kind:"field" as const,columnId:"Name"},{kind:"field" as const,columnId:"Email"}]}};
  const desired={root:{kind:"group" as const,children:[prior.root.children[1]!,prior.root.children[0]!]}};
  const current={...widget,tableId:"People",layoutSpec:{children:[{leaf:101},{leaf:102}]}};
  const plan=planGuardedCardLayout(current,tables,sectionFields,desired,prior);
  assert.equal(plan.changed,true);
  const updated={...current,layoutSpec:JSON.parse(plan.layoutSpecJson)};
  assert.equal(planGuardedCardLayout(updated,tables,sectionFields,desired,prior).changed,false);
  assert.throws(()=>planGuardedCardLayout(updated,tables,sectionFields,desired,{root:prior.root.children[0]!}),/missing column/);
  assert.throws(()=>planGuardedCardLayout(current,tables,sectionFields,desired,desired),/conflicts/);
  assert.throws(()=>planGuardedCardLayout({...current,layoutSpec:undefined},tables,sectionFields,desired,prior),/conflicts/);
  assert.throws(()=>planGuardedCardLayout({...current,layoutSpec:{children:[{leaf:101},{leaf:999},{leaf:102}]}},tables,sectionFields,desired,prior),/conflicts/);
  assert.throws(()=>planGuardedCardLayout({...current,tableId:"_grist_Tables"},tables,sectionFields,desired,prior),/incomplete or unsupported visible-field metadata/);
  const protectedTable={tables:[{...tables.tables[0]!,id:"_grist_Tables"}]};
  assert.throws(()=>planGuardedCardLayout({...current,tableId:"_grist_Tables"},protectedTable,sectionFields,desired,prior),/public native/);
  const protectedFields={tables:[{...tables.tables[0]!,columns:tables.tables[0]!.columns.map(column=>
    column.id==="Email"?{...column,id:"gristHelper_Display"}:column)}]};
  const protectedPrior={root:{kind:"group" as const,children:[
    {kind:"field" as const,columnId:"Name"},{kind:"field" as const,columnId:"gristHelper_Display"}]}};
  const protectedDesired={root:{kind:"group" as const,children:[...protectedPrior.root.children].reverse()}};
  assert.throws(()=>planGuardedCardLayout(current,protectedFields,sectionFields,protectedDesired,protectedPrior),/public native/);
  assert.equal(planGuardedCardLayout(updated,tables,sectionFields,desired).changed,true);
});
