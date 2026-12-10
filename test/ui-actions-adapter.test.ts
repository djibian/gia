import assert from "node:assert/strict";
import test from "node:test";

test("duplicate view metadata cannot bypass the last-visible-page deletion guard", async () => {
  const writes: unknown[] = [];
  const client = {
    queryRecords: async (_id: string, tableId: string) => ({ records: tableId === "_grist_Pages"
      ? [{ id: 1, fields: { viewRef: 7 } }]
      : tableId === "_grist_Views" ? [{ id: 7, fields: { name: "Only page" } }, { id: 7, fields: { name: "GristDocTour" } }] : [] }),
    applyUserActions: async (...args: unknown[]) => { writes.push(args); return {}; }
  };
  await assert.rejects(() => new GristUiActionsAdapter(client).deletePage("doc", 7), /malformed view metadata/);
  assert.deepEqual(writes, []);
});

import type { GristClient } from "../src/grist/client.js";
import { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

function harness(
  retValues: unknown[] = [],
  pageIds: number[] = [7, 8],
  pageNames: Record<number, string> = {},
  hiddenPrimaryViewIds: number[] = []
) {
  const observed: unknown[][][] = [];
  const metadataQueries: unknown[] = [];
  const client = {
    applyUserActions: async (_documentId: string, actions: unknown[][]) => {
      observed.push(actions);
      return { actionNum: 1, retValues };
    },
    queryRecords: async (
      documentId: string,
      tableId: string,
      options: { limit?: number; hidden?: boolean } = {}
    ) => {
      metadataQueries.push({ documentId, tableId, options });
      if (tableId === "_grist_Pages") {
        return {
          records: pageIds.map((id) => ({ id, fields: { viewRef: id } }))
        };
      }
      if (tableId === "_grist_Views") {
        return {
          records: pageIds.map((id) => ({
            id,
            fields: { name: pageNames[id] ?? `Page ${id}` }
          }))
        };
      }
      if (tableId === "_grist_Tables") {
        return {
          records: hiddenPrimaryViewIds.map((primaryViewId, index) => ({
            id: index + 1,
            fields: {
              tableId: `GristHidden_${index + 1}`,
              primaryViewId
            }
          }))
        };
      }
      return { records: [] };
    }
  } as Pick<GristClient, "applyUserActions" | "queryRecords">;
  return {
    adapter: new GristUiActionsAdapter(client),
    observed,
    metadataQueries
  };
}

const expectedVisibilityQueries = [
  {
    documentId: "doc-1",
    tableId: "_grist_Pages",
    options: { limit: 5000, hidden: true }
  },
  {
    documentId: "doc-1",
    tableId: "_grist_Views",
    options: { limit: 5000, hidden: true }
  },
  {
    documentId: "doc-1",
    tableId: "_grist_Tables",
    options: { limit: 5000, hidden: true }
  }
];

test("createEmptyPage emits exactly one bounded AddView action", async () => {
  const { adapter, observed } = harness([{ id: 7, sections: [] }]);

  const result = await adapter.createEmptyPage("doc-1", "Personnes", "Vue générale");

  assert.deepEqual(result, { pageId: 7 });
  assert.deepEqual(observed, [
    [["AddView", "Personnes", "empty", "Vue générale"]]
  ]);
});

test("addPageWidget emits exactly one bounded CreateViewSection action", async () => {
  const { adapter, observed } = harness([
    { tableRef: 2, viewRef: 7, sectionRef: 11 }
  ]);

  const result = await adapter.addPageWidget(
    "doc-1",
    7,
    2,
    "record"
  );

  assert.deepEqual(result, { pageId: 7, tableRef: 2, widgetId: 11 });
  assert.deepEqual(observed, [
    [["CreateViewSection", 2, 7, "record", null, null]]
  ]);
});

test("addPageWidgets emits one bounded native batch with stable ordered returned IDs", async () => {
  const {adapter,observed}=harness([
    {tableRef:2,viewRef:7,sectionRef:31},
    {tableRef:3,viewRef:7,sectionRef:32}
  ]);
  assert.deepEqual(await adapter.addPageWidgets("doc-1",7,[
    {tableRef:2,type:"record"},{tableRef:3,type:"form"}
  ]), [
    {pageId:7,tableRef:2,widgetId:31},{pageId:7,tableRef:3,widgetId:32}
  ]);
  assert.deepEqual(observed, [[
    ["CreateViewSection",2,7,"record",null,null],
    ["CreateViewSection",3,7,"form",null,null]
  ]]);
});

test("addPageWidgets refuses incomplete and duplicate native batch result identities", async () => {
  const {adapter,observed}=harness([
    {tableRef:2,viewRef:7,sectionRef:31},
    {tableRef:3,viewRef:7,sectionRef:31}
  ]);
  await assert.rejects(()=>adapter.addPageWidgets("doc-1",7,[
    {tableRef:2,type:"record"},{tableRef:3,type:"form"}
  ]), /ambiguous IDs/);
  assert.equal(observed.length,1);
  await assert.rejects(()=>adapter.addPageWidgets("doc-1",7,[{tableRef:2,type:"record"}]),
    /two to eight/);
  assert.equal(observed.length,1);
});

test("addPageWidget creates a native summary with only resolved private group-by refs", async () => {
  const { adapter, observed } = harness([
    { tableRef: 2, viewRef: 7, sectionRef: 12 }
  ]);

  const result = await adapter.addPageWidget(
    "doc-1",
    7,
    2,
    "record",
    [11, 12]
  );

  assert.deepEqual(result, { pageId: 7, tableRef: 2, widgetId: 12 });
  assert.deepEqual(observed, [
    [["CreateViewSection", 2, 7, "record", [11, 12], null]]
  ]);
});

test("addPageWidget accepts native grand-total summary response that echoes the source table", async () => {
  const { adapter, observed } = harness([
    { tableRef: 2, viewRef: 7, sectionRef: 13 }
  ]);

  const result = await adapter.addPageWidget(
    "doc-1",
    7,
    2,
    "record",
    []
  );

  assert.deepEqual(result, { pageId: 7, tableRef: 2, widgetId: 13 });
  assert.deepEqual(observed, [
    [["CreateViewSection", 2, 7, "record", [], null]]
  ]);
});

test("renamePage emits only the bounded _grist_Views name update", async () => {
  const { adapter, observed } = harness();

  await adapter.renamePage("doc-1", 7, "Nouvelle page");

  assert.deepEqual(observed, [
    [["UpdateRecord", "_grist_Views", 7, { name: "Nouvelle page" }]]
  ]);
});

test("deletePage proves there is another visible page before bounded removal", async () => {
  const { adapter, observed, metadataQueries } = harness();

  await adapter.deletePage("doc-1", 7);

  assert.deepEqual(metadataQueries, expectedVisibilityQueries);
  assert.deepEqual(observed, [
    [["RemoveRecord", "_grist_Views", 7]]
  ]);
});

test("deletePage refuses to remove the last visible Grist page before writing", async () => {
  const { adapter, observed, metadataQueries } = harness([], [7]);

  await assert.rejects(
    () => adapter.deletePage("doc-1", 7),
    /last visible Grist page/
  );

  assert.deepEqual(metadataQueries, expectedVisibilityQueries);
  assert.deepEqual(observed, []);
});

test("deletePage does not count a special Grist page as a second visible page", async () => {
  const { adapter, observed } = harness(
    [],
    [7, 8],
    { 7: "Main", 8: "GristDocTour" }
  );

  await assert.rejects(
    () => adapter.deletePage("doc-1", 7),
    /last visible Grist page/
  );

  assert.deepEqual(observed, []);
});

test("deletePage does not count a hidden-table primary view as a second visible page", async () => {
  const { adapter, observed } = harness(
    [],
    [7, 8],
    { 7: "Main", 8: "Hidden table" },
    [8]
  );

  await assert.rejects(
    () => adapter.deletePage("doc-1", 7),
    /last visible Grist page/
  );

  assert.deepEqual(observed, []);
});

test("deletePageWidget emits only a bounded _grist_Views_section record removal", async () => {
  const { adapter, observed } = harness();

  await adapter.deletePageWidget("doc-1", 11);

  assert.deepEqual(observed, [
    [["RemoveRecord", "_grist_Views_section", 11]]
  ]);
});

test("updatePageWidget combines title, description and direct select-by in one bounded action", async () => {
  const { adapter, observed } = harness();

  await adapter.updatePageWidget("doc-1", 11, {
    title: "Fiche personne",
    description: "  Résumé affiché  ",
    selectBy: { sourceSectionId: 9 }
  });

  assert.deepEqual(observed, [
    [["UpdateRecord", "_grist_Views_section", 11, {
      title: "Fiche personne",
      description: "Résumé affiché",
      linkSrcSectionRef: 9,
      linkSrcColRef: 0,
      linkTargetColRef: 0
    }]]
  ]);
});

test("updatePageWidget sends section and visible-field changes in one bounded apply", async () => {
  const { adapter, observed } = harness();

  await adapter.updatePageWidget("doc-1", 11, {
    title: "People",
    visibleFields: {
      expected: [
        { columnId: "City", width: 180 },
        { columnId: "Name", width: 120 }
      ],
      removeFieldIds: [102],
      reposition: [{ fieldId: 101, parentPos: 2 }],
      resize: [{ fieldId: 101, width: 120 }],
      add: [{ columnRef: 13, parentPos: 1, width: 180 }]
    }
  });

  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0], [
    ["UpdateRecord", "_grist_Views_section", 11, { title: "People" }],
    ["BulkRemoveRecord", "_grist_Views_section_field", [102]],
    ["BulkUpdateRecord", "_grist_Views_section_field", [101], {
      parentPos: [2]
    }],
    ["BulkUpdateRecord", "_grist_Views_section_field", [101], {
      width: [120]
    }],
    ["BulkAddRecord", "_grist_Views_section_field", [null], {
      parentId: [11],
      colRef: [13],
      parentPos: [1],
      width: [180]
    }]
  ]);
});

test("updatePageWidget accepts an already-satisfied visible-field plan as a no-op", async () => {
  const { adapter, observed } = harness();

  const dispatched = await adapter.updatePageWidget("doc-1", 11, {
    visibleFields: {
      expected: [
        { columnId: "Email" },
        { columnId: "Name", width: 120 }
      ],
      removeFieldIds: [],
      reposition: [],
      resize: [],
      add: []
    }
  });

  assert.equal(dispatched, false);
  assert.deepEqual(observed, []);
});

test("updatePageWidget clears a description with an empty string", async () => {
  const { adapter, observed } = harness();

  await adapter.updatePageWidget("doc-1", 11, { description: "   " });

  assert.deepEqual(observed, [
    [["UpdateRecord", "_grist_Views_section", 11, { description: "" }]]
  ]);
});

test("updatePageWidget clears all three select-by references atomically", async () => {
  const { adapter, observed } = harness();

  await adapter.updatePageWidget("doc-1", 11, { selectBy: null });

  assert.deepEqual(observed, [
    [["UpdateRecord", "_grist_Views_section", 11, {
      linkSrcSectionRef: 0,
      linkSrcColRef: 0,
      linkTargetColRef: 0
    }]]
  ]);
});

test("adapter fails closed on inconsistent Grist return identifiers", async () => {
  const { adapter } = harness([
    { tableRef: 2, viewRef: 8, sectionRef: 11 }
  ]);

  await assert.rejects(
    () => adapter.addPageWidget("doc-1", 7, 2, "record"),
    /inconsistent identifiers/
  );
});


test("updatePageWidget applies only targeted persistent-filter records in the same bounded apply", async () => {
  const { adapter, observed } = harness();

  await adapter.updatePageWidget("doc-1", 11, {
    filters: {
      expected: [
        {
          columnId: "City",
          mode: "include",
          values: ["Nantes"],
          pinned: true
        }
      ],
      removeFilterIds: [301],
      update: [{ filterId: 302, pinned: false }],
      add: [
        {
          columnRef: 13,
          filterJson: "{\"included\":[\"Nantes\"]}",
          pinned: true
        }
      ]
    }
  });

  assert.deepEqual(observed, [
    [
      ["BulkRemoveRecord", "_grist_Filters", [301]],
      ["UpdateRecord", "_grist_Filters", 302, { pinned: false }],
      ["BulkAddRecord", "_grist_Filters", [null], {
        viewSectionRef: [11],
        colRef: [13],
        filter: ["{\"included\":[\"Nantes\"]}"],
        pinned: [true]
      }]
    ]
  ]);
});

test("updatePageWidget accepts an already-satisfied filter plan as a no-op", async () => {
  const { adapter, observed } = harness();

  const dispatched = await adapter.updatePageWidget("doc-1", 11, {
    filters: {
      expected: [],
      removeFilterIds: [],
      update: [],
      add: []
    }
  });

  assert.equal(dispatched, false);
  assert.deepEqual(observed, []);
});

test("contradictory CreateViewSection acknowledgement does not expose a created ID", async () => {
  const {adapter,observed}=harness([{tableRef:3,viewRef:7,sectionRef:31}]);
  await assert.rejects(adapter.addPageWidget("doc-1",7,2,"record"),(error:unknown)=>{
    assert.ok(error instanceof Error);
    assert.equal(error.name,"UiWriteVerificationError");
    assert.equal((error as Error & {createdId?:number}).createdId,undefined);
    return true;
  });
  assert.equal(observed.length,1);
});


test("widget adapter acknowledges a nonempty native bundle only after its response", async () => {
  const {adapter,observed}=harness();
  assert.equal(await adapter.updatePageWidget("doc-1",11,{title:"New title"}),true);
  assert.equal(observed.length,1);
  const failure=new Error("native response lost");
  const failed=new GristUiActionsAdapter({applyUserActions:async()=>{throw failure;}});
  await assert.rejects(failed.updatePageWidget("doc-1",11,{title:"New title"}),error=>error===failure);
});

test("widget bundle preview validates the same plan without native I/O",async()=>{
  const {adapter,observed}=harness();
  assert.equal(adapter.previewPageWidgetUpdate(11,{title:"New title"}),true);
  assert.equal(adapter.previewPageWidgetUpdate(11,{
    visibleFields:{expected:[],removeFieldIds:[],reposition:[],resize:[],add:[]}
  }),false);
  assert.throws(()=>adapter.previewPageWidgetUpdate(11,{optionsJson:"[]"}),/JSON object/);
  assert.throws(()=>adapter.previewPageWidgetUpdate(0,{title:"New title"}));
  assert.deepEqual(observed,[]);
  assert.equal(await adapter.updatePageWidget("doc-1",11,{title:"New title"}),true);
  assert.equal(observed.length,1);
});
