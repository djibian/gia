import assert from "node:assert/strict";
import test from "node:test";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import type { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";

import { errorResult } from "../src/mcp/results.js";
import { GristApiError, GristTransportError } from "../src/grist/client.js";

function buildHarness(singleWidget = false, batchReply: "acknowledged" | "uncertain" | "collision" = "acknowledged",
  hidden: { viewId?: number; sectionId?: number; onRead?: (tableId: string) => void;
    writeError?: Error; ignoreExistingWrite?: boolean } = {}) {
  let pageCreated = false;
  let widgetCreated = false;
  let widget12Deleted = false;
  let pageName = "Vue générale";
  let widgetTitle = "";
  let widgetDescription = "";
  let selectBySource = 0;
  const capabilities: string[] = [];
  const uiCalls: unknown[] = [];

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    listTables: async () => ({
      tables: [{ id: "Personnes", fields: { tableRef: 2 } }]
    }),
    queryRecords: async (_documentId: string, tableId: string) => {
      hidden.onRead?.(tableId);
      if (tableId === "_grist_Pages") {
        return {
          records: pageCreated
            ? [{ id: 12, fields: { viewRef: 7, indentation: 0, pagePos: 1 } }]
            : []
        };
      }
      if (tableId === "_grist_Views") {
        return {
          records: [
            ...(pageCreated ? [{ id: 7, fields: { name: pageName, type: "empty", layoutSpec: "" } }] : []),
            ...(hidden.viewId !== undefined ? [{id:hidden.viewId,fields:{name:"Internal view",type:"raw"}}] : [])
          ]
        };
      }
      if (tableId === "_grist_Views_section") {
        return {
          records: [
            ...(widgetCreated && pageCreated
            ? [
                {
                  id: 11,
                  fields: {
                    parentId: 7,
                    tableRef: 2,
                    parentKey: "record",
                    title: "Source",
                    description: "",
                    chartType: "",
                    options: "{}",
                    layoutSpec: "",
                    sortColRefs: "[]",
                    linkSrcSectionRef: 0,
                    linkSrcColRef: 0,
                    linkTargetColRef: 0
                  }
                },
                ...(!widget12Deleted && !singleWidget
                  ? [
                      {
                        id: 12,
                        fields: {
                          parentId: 7,
                          tableRef: 2,
                          parentKey: "record",
                          title: widgetTitle,
                          description: widgetDescription,
                          chartType: "",
                          options: "{}",
                          layoutSpec: "",
                          sortColRefs: "[]",
                          linkSrcSectionRef: selectBySource,
                          linkSrcColRef: 0,
                          linkTargetColRef: 0
                        }
                      }
                    ]
                  : [])
              ]
            : []),
            ...(hidden.sectionId !== undefined ? [{id:hidden.sectionId,fields:{parentId:0,tableRef:2}}] : [])
          ]
        };
      }
      return { records: [] };
    }
  } as unknown as GristService;

  const authorization = {
    assertDocumentAllowed: async (
      _principal: Principal,
      documentId: string,
      capability: string
    ) => {
      capabilities.push(capability);
      return documentId;
    }
  } as unknown as AuthorizationService;

  const audit = {
    nextRequestId: () => "request-ui",
    record: () => undefined
  } as unknown as AuditLogger;

  const principal: Principal = {
    id: "test-client",
    transport: "mcp",
    grants: [
      {
        documentIds: ["doc-1"],
        workspaceIds: [],
        capabilities: ["doc.schema:write"]
      }
    ]
  };

  const uiActions = {
    createEmptyPage: async (documentId: string, tableId: string, name: string) => {
      uiCalls.push({ action: "page", documentId, tableId, name });
      pageCreated = true;
      pageName = name;
      return { pageId: 7 };
    },
    addPageWidget: async (
      documentId: string,
      pageId: number,
      tableRef: number,
      type: string
    ) => {
      uiCalls.push({ action: "widget", documentId, pageId, tableRef, type });
      const widgetId = widgetCreated ? hidden.sectionId ?? 11 : 11;
      widgetCreated = true;
      widget12Deleted = false;
      return { pageId, tableRef, widgetId };
    },
    addPageWidgets: async (documentId: string, pageId: number, specs: Array<{tableRef:number;type:string}>) => {
      uiCalls.push({action:"widget-batch", documentId, pageId, specs});
      if (batchReply === "uncertain") throw new Error("private diagnostic");
      // Acknowledge native IDs, but deliberately leave the readback unchanged.
      return specs.map((spec,index)=>({pageId,tableRef:spec.tableRef,widgetId:batchReply==="collision" && index===0 ? 11 : 31+index}));
    },
    renamePage: async (documentId: string, pageId: number, name: string) => {
      uiCalls.push({ action: "rename-page", documentId, pageId, name });
      if (hidden.writeError) throw hidden.writeError;
      if (hidden.ignoreExistingWrite) return;
      pageName = name;
    },
    deletePage: async (documentId: string, pageId: number) => {
      uiCalls.push({ action: "delete-page", documentId, pageId });
      if (hidden.writeError) throw hidden.writeError;
      if (hidden.ignoreExistingWrite) return;
      pageCreated = false;
      widgetCreated = false;
    },
    deletePageWidget: async (documentId: string, widgetId: number) => {
      uiCalls.push({ action: "delete-widget", documentId, widgetId });
      if (hidden.writeError) throw hidden.writeError;
      if (hidden.ignoreExistingWrite) return;
      if (widgetId === 12) widget12Deleted = true;
    },
    updatePageWidget: async (
      documentId: string,
      widgetId: number,
      update: {
        title?: string;
        description?: string;
        selectBy?: { sourceSectionId: number } | null;
      }
    ) => {
      uiCalls.push({ action: "update-widget", documentId, widgetId, update });
      if (update.title !== undefined) widgetTitle = update.title;
      if (update.description !== undefined) widgetDescription = update.description;
      if (update.selectBy !== undefined) {
        selectBySource = update.selectBy?.sourceSectionId ?? 0;
      }
    }
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(
      inner,
      authorization,
      audit,
      principal,
      uiActions
    ),
    capabilities,
    uiCalls
  };
}

test("page creation requires structure capability and returns the re-read page", async () => {
  const { service, capabilities, uiCalls } = buildHarness();

  const result = await service.createPage("doc-1", "Personnes", "Vue générale");

  assert.deepEqual(capabilities, ["doc.schema:write"]);
  assert.deepEqual(uiCalls, [
    {
      action: "page",
      documentId: "doc-1",
      tableId: "Personnes",
      name: "Vue générale"
    }
  ]);
  assert.deepEqual(result, {
    documentId: "doc-1",
    page: {
      id: 7,
      pageRecordId: 12,
      name: "Vue générale",
      type: "empty",
      indentation: 0,
      pagePos: 1,
      widgetCount: 0,
      widgetIds: []
    }
  });
});


test("ensure_page creates once and retains the resulting stable named page", async () => {
  const {service, capabilities, uiCalls} = buildHarness();
  const first = await service.ensurePage("doc-1", "Personnes", "Vue générale") as {
    changed:boolean;createdPageId:number;persistedPageVerified:boolean;
    page:{id:number;widgetIds:number[]};
  };
  assert.equal(first.changed,true);
  assert.equal(first.createdPageId,7);
  assert.equal(first.persistedPageVerified,true);
  assert.deepEqual(first.page.widgetIds,[]);
  const second = await service.ensurePage("doc-1", "Personnes", "Vue générale") as {
    changed:boolean;page:{id:number};
  };
  assert.equal(second.changed,false);
  assert.equal(second.page.id,7);
  assert.deepEqual(uiCalls,[{action:"page",documentId:"doc-1",
    tableId:"Personnes",name:"Vue générale"}]);
  assert.deepEqual(capabilities,["doc.schema:write","doc.schema:write"]);
  await assert.rejects(()=>service.ensurePage("doc-1","Personnes",""),
    /nonempty page reconciliation/);
});

test("ensure_widget creates once, reuses the native ID and rejects ambiguous sections", async () => {
  const { service, capabilities, uiCalls } = buildHarness(true);
  await service.createPage("doc-1", "Personnes", "Vue générale");
  uiCalls.length = 0;
  capabilities.length = 0;
  const first = await service.ensurePageWidget("doc-1", 7, "Personnes", "record") as {
    changed: boolean; createdWidgetId: number; persistedWidgetVerified: boolean;
    widget: {id: number};
  };
  assert.equal(first.changed, true);
  assert.equal(first.persistedWidgetVerified, true);
  assert.equal(first.createdWidgetId, 11);
  assert.equal(first.widget.id, 11);
  const repeated = await service.ensurePageWidget("doc-1", 7, "Personnes", "record") as {
    changed: boolean; widget: {id:number};
  };
  assert.equal(repeated.changed, false);
  assert.equal(repeated.widget.id, 11);
  assert.equal(uiCalls.filter(call => (call as {action:string}).action === "widget").length, 1);
  assert.deepEqual(capabilities, ["doc.schema:write", "doc.schema:write"]);

  await assert.rejects(
    () => service.ensurePageWidget("doc-1", 0, "Personnes", "record"),
    /positive integer/
  );
  await assert.rejects(
    () => service.ensurePageWidget("doc-1", 7, "Absent", "record"),
    /table|Table|unavailable|unknown/i
  );

  const duplicate = buildHarness();
  await duplicate.service.createPage("doc-1", "Personnes", "Vue générale");
  await duplicate.service.addPageWidget("doc-1", 7, "Personnes", "record");
  duplicate.uiCalls.length = 0;
  await assert.rejects(
    () => duplicate.service.ensurePageWidget("doc-1", 7, "Personnes", "record"),
    /ambiguous/
  );
  assert.equal(duplicate.uiCalls.length, 0);
});

test("ensure_widgets reuses explicitly requested duplicate sections and refuses excess matches", async () => {
  const first = buildHarness();
  const duplicatedSpec = [
    { tableId: "Personnes", type: "record" as const },
    { tableId: "Personnes", type: "record" as const }
  ];
  await first.service.createPage("doc-1", "Personnes", "Vue générale");
  await first.service.addPageWidget("doc-1", 7, "Personnes", "record");
  first.uiCalls.length = 0;
  const repeated = await first.service.ensurePageWidgets("doc-1", 7, duplicatedSpec) as {
    changed: boolean; persistedWidgetsVerified: boolean;
    widgets: Array<{id:number;created:boolean;title:string}>;
  };
  assert.equal(repeated.changed, false);
  assert.equal(repeated.persistedWidgetsVerified, true);
  assert.deepEqual(repeated.widgets.map(widget => widget.id), [11, 12]);
  assert.deepEqual(repeated.widgets.map(widget => widget.created), [false, false]);
  assert.deepEqual(repeated.widgets.map(widget => widget.title), ["Source", ""]);
  assert.deepEqual(first.uiCalls, []);

  const second = buildHarness();
  await second.service.createPage("doc-1", "Personnes", "Vue générale");
  await second.service.addPageWidget("doc-1", 7, "Personnes", "record");
  second.uiCalls.length = 0;
  await assert.rejects(
    () => second.service.ensurePageWidgets("doc-1", 7, [
      {tableId: "Personnes", type: "record"},
      {tableId: "Personnes", type: "form"}
    ]),
    /ambiguous/
  );
  assert.deepEqual(second.uiCalls, []);
});

test("widget creation resolves tableRef internally and returns the re-read widget", async () => {
  const { service, capabilities, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  capabilities.length = 0;
  uiCalls.length = 0;

  const result = await service.addPageWidget(
    "doc-1",
    7,
    "Personnes",
    "record"
  );

  assert.deepEqual(capabilities, ["doc.schema:write"]);
  assert.deepEqual(uiCalls, [
    {
      action: "widget",
      documentId: "doc-1",
      pageId: 7,
      tableRef: 2,
      type: "record"
    }
  ]);
  assert.deepEqual(result, {
    documentId: "doc-1",
    pageId: 7,
    widget: {
      id: 11,
      pageId: 7,
      tableRef: 2,
      tableId: "Personnes",
      type: "record",
      title: "Source",
      options: {},
      sortColRefs: [],
      gridOptions: {
        verticalGridlines: true,
        horizontalGridlines: true,
        zebraStripes: false,
        rowNumbers: "number"
      }
    }
  });
});

test("page rename is re-read and verified", async () => {
  const { service, capabilities, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  capabilities.length = 0;
  uiCalls.length = 0;

  const result = await service.renamePage("doc-1", 7, "Suivi personnes");

  assert.deepEqual(capabilities, ["doc.schema:write"]);
  assert.deepEqual(uiCalls, [
    {
      action: "rename-page",
      documentId: "doc-1",
      pageId: 7,
      name: "Suivi personnes"
    }
  ]);
  assert.deepEqual((result as { page: { name: string } }).page.name, "Suivi personnes");
});

test("page deletion verifies exact target disappearance", async () => {
  const { service, capabilities, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  capabilities.length = 0;
  uiCalls.length = 0;

  const result = await service.deletePage("doc-1", 7);

  assert.deepEqual(capabilities, ["doc.schema:write"]);
  assert.deepEqual(uiCalls, [
    { action: "delete-page", documentId: "doc-1", pageId: 7 }
  ]);
  assert.deepEqual(result, { documentId: "doc-1", deletedPageId: 7 });
});

test("widget deletion verifies membership before write and absence after re-read", async () => {
  const { service, capabilities, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  await service.addPageWidget("doc-1", 7, "Personnes", "record");
  capabilities.length = 0;
  uiCalls.length = 0;

  const result = await service.deletePageWidget("doc-1", 7, 12);

  assert.deepEqual(capabilities, ["doc.schema:write"]);
  assert.deepEqual(uiCalls, [
    { action: "delete-widget", documentId: "doc-1", widgetId: 12 }
  ]);
  assert.deepEqual(result, {
    documentId: "doc-1",
    pageId: 7,
    deletedWidgetId: 12
  });
});

test("widget deletion rejects an unknown target before any write", async () => {
  const { service, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  await service.addPageWidget("doc-1", 7, "Personnes", "record");
  uiCalls.length = 0;

  await assert.rejects(
    () => service.deletePageWidget("doc-1", 7, 99),
    /does not exist on page 7/
  );
  assert.deepEqual(uiCalls, []);
});

test("widget title, description and same-table direct select-by are re-read and verified", async () => {
  const { service, capabilities, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  await service.addPageWidget("doc-1", 7, "Personnes", "record");
  capabilities.length = 0;
  uiCalls.length = 0;

  const result = await service.updatePageWidget("doc-1", 7, 12, {
    title: "Fiche personne",
    description: "  Résumé affiché  ",
    selectBy: { sourceWidgetId: 11 }
  });

  assert.deepEqual(capabilities, ["doc.schema:write"]);
  assert.deepEqual(uiCalls, [
    {
      action: "update-widget",
      documentId: "doc-1",
      widgetId: 12,
      update: {
        title: "Fiche personne",
        description: "Résumé affiché",
        selectBy: { sourceSectionId: 11 }
      }
    }
  ]);
  assert.deepEqual(result, {
    documentId: "doc-1",
    pageId: 7,
    widget: {
      id: 12,
      pageId: 7,
      tableRef: 2,
      tableId: "Personnes",
      type: "record",
      title: "Fiche personne",
      description: "Résumé affiché",
      options: {},
      sortColRefs: [],
      selectBy: { sourceSectionId: 11 },
      gridOptions: {
        verticalGridlines: true,
        horizontalGridlines: true,
        zebraStripes: false,
        rowNumbers: "number"
      }
    }
  });
});

test("widget description can be cleared and is verified as absent", async () => {
  const { service, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  await service.addPageWidget("doc-1", 7, "Personnes", "record");
  await service.updatePageWidget("doc-1", 7, 12, {
    description: "Texte temporaire"
  });
  uiCalls.length = 0;

  const result = await service.updatePageWidget("doc-1", 7, 12, {
    description: "   "
  });

  assert.deepEqual(uiCalls, [
    {
      action: "update-widget",
      documentId: "doc-1",
      widgetId: 12,
      update: { description: "" }
    }
  ]);
  assert.equal(
    (result as { widget: { description?: string } }).widget.description,
    undefined
  );
});

test("direct select-by rejects a cycle without verified ordinary-table metadata before any write", async () => {
  const { service, uiCalls } = buildHarness();

  await service.createPage("doc-1", "Personnes", "Vue générale");
  await service.addPageWidget("doc-1", 7, "Personnes", "record");
  await service.updatePageWidget("doc-1", 7, 12, {
    selectBy: { sourceWidgetId: 11 }
  });
  uiCalls.length = 0;

  await assert.rejects(
    () => service.updatePageWidget("doc-1", 7, 11, {
      selectBy: { sourceWidgetId: 12 }
    }),
    /would create a cycle/
  );
  assert.deepEqual(uiCalls, []);
});


test("Form linking refuses to overwrite a source layout changed during the native share lookup", async () => {
  let sourceLayout = "";
  let writeCalls = 0;
  let drift=true,owner=true,allowed=true;
  let ownerChecks=0,lookups=0;
  const inner = {
    maxReadRecords: 100,
    assertDocumentOwner: async () => {ownerChecks++;if(!owner)throw Error("Owner required");},
    listTables: async () => ({
      tables: [{ id: "Responses", fields: { tableRef: 10 },
        columns: [{ id: "Name", fields: { colRef: 11, type: "Text", isFormula: false } }] }]
    }),
    queryRecords: async (_documentId: string, tableId: string) => {
      switch (tableId) {
        case "_grist_Pages": return { records: [
          { id: 21, fields: { viewRef: 7, indentation: 0, pagePos: 1, shareRef: 0 } },
          { id: 22, fields: { viewRef: 8, indentation: 0, pagePos: 2, shareRef: 9 } }
        ] };
        case "_grist_Views": return { records: [
          { id: 7, fields: { name: "Source", type: "empty", layoutSpec: "" } },
          { id: 8, fields: { name: "Target", type: "empty", layoutSpec: "" } }
        ] };
        case "_grist_Views_section": return { records: [
          { id: 31, fields: { parentId: 7, parentKey: "form", tableRef: 10,
            options: "{}", layoutSpec: sourceLayout, shareOptions: "" } },
          { id: 32, fields: { parentId: 8, parentKey: "form", tableRef: 10,
            options: "{}", layoutSpec: "", shareOptions: '{"form":true,"publish":true}' } }
        ] };
        case "_grist_Views_section_field": return { records: [
          { id: 41, fields: { parentId: 31, colRef: 11, parentPos: 1, width: 0 } },
          { id: 42, fields: { parentId: 32, colRef: 11, parentPos: 1, width: 0 } }
        ] };
        case "_grist_Shares": return { records: [
          { id: 9, fields: { linkId: "localShare", options: '{"publish":true}' } }
        ] };
        default: return { records: [] };
      }
    },
    resolvePublicFormPath: async () => {
      lookups++;
      if(drift)sourceLayout = JSON.stringify({ type: "Layout", children: [],
        successURL: "https://protected.example.invalid/" });
      return "/forms/realPublicKey/32";
    }
  } as unknown as GristService;
  const authorization = {
    assertDocumentAllowed: async (_principal: Principal, id: string) => {if(!allowed)throw Error("DENIED");return id;}
  } as unknown as AuthorizationService;
  const audit = { nextRequestId: () => "form-link-test", record: () => undefined } as unknown as AuditLogger;
  const principal: Principal = {
    id: "form-link-test", transport: "mcp",
    grants: [{ documentIds: ["doc-1"], workspaceIds: [], capabilities: ["doc.schema:write"] }]
  };
  const writes = { updateFormLayout: async () => { writeCalls += 1; } } as unknown as GristUiActionsAdapter;
  const service = new AuthorizedGristService(inner, authorization, audit, principal, writes);
  const layout={confirmPublicLink:true,children:[
    {type:"form_link",label:"Next",targetPageId:8,targetWidgetId:32},
    {type:"section",children:[{type:"field",columnId:"Name"}]},
    {type:"submit"}
  ]} as const;
  const preview={preview:true};
  for(const options of [{},preview]){
    sourceLayout="";
    await assert.rejects(()=>service.updateFormLayout("doc-1",7,31,layout,options),
      /Native Form or its share changed during link resolution/);
  }
  drift=false;sourceLayout="";
  const result=await service.updateFormLayout("doc-1",7,31,layout,preview);
  assert.deepEqual(result,{documentId:"doc-1",pageId:7,widgetId:31,preview:true,pendingChange:true});
  assert.equal(sourceLayout,"");assert.equal(lookups,3);
  assert.equal(ownerChecks,3);
  await assert.rejects(service.updateFormLayout("doc-1",7,31,{children:layout.children},preview),/confirmPublicLink/);
  owner=false;
  await assert.rejects(service.updateFormLayout("doc-1",7,31,layout,preview),/Owner required/);
  allowed=false;const checks=ownerChecks;
  await assert.rejects(service.updateFormLayout("doc-1",7,31,layout,preview),/DENIED/);
  assert.equal(ownerChecks,checks);assert.equal(lookups,3);
  assert.equal(writeCalls,0);
});

test("UI batch failures preserve only complete acknowledged new identities for recovery", async () => {
  const specs = [{tableId:"Personnes",type:"record" as const},{tableId:"Personnes",type:"form" as const}];
  for (const operation of ["addPageWidgets","ensurePageWidgets"] as const) {
    for (const reply of ["acknowledged","uncertain","collision"] as const) {
      const h=buildHarness(true,reply);
      await h.service.createPage("doc-1","Personnes","Vue générale");
      const targets = reply==="collision"
        ? [{tableId:"Personnes",type:"form" as const},{tableId:"Personnes",type:"detail" as const}]
        : specs;
      if(reply==="collision") await h.service.addPageWidget("doc-1",7,"Personnes","record");
      h.uiCalls.length=0;
      await assert.rejects(h.service[operation]("doc-1",7,targets),(error:unknown)=>{
        const result=JSON.parse(errorResult(error).content[0]!.text);
        assert.equal(result.effectState, reply==="acknowledged" ? "APPLIED" : "UNCERTAIN");
        assert.deepEqual(result.createdIds, reply==="acknowledged" ? [31,32] : undefined);
        assert.equal(result.postconditionVerified,false);
        assert.equal(result.retryWholeOperation,false);
        assert.equal(JSON.stringify(result).includes("private diagnostic"),false);
        return true;
      });
      assert.equal(h.uiCalls.length,1);
    }
  }
});

test("a native response reusing a prior widget ID cannot be reported as a new creation", async () => {
  const h=buildHarness(true);
  await h.service.createPage("doc-1","Personnes","Vue générale");
  await h.service.addPageWidget("doc-1",7,"Personnes","record");
  h.uiCalls.length=0;
  await assert.rejects(h.service.addPageWidget("doc-1",7,"Personnes","record"),(error:unknown)=>{
    const result=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(result.effectState,"UNCERTAIN");
    assert.equal(Object.hasOwn(result,"createdId"),false);
    return true;
  });
  assert.equal(h.uiCalls.length,1);
});


test("creation evidence rejects existing native views outside navigation", async () => {
  for (const operation of ["createPage","ensurePage"] as const) {
    const h = buildHarness(true, "acknowledged", {viewId:7});
    assert.deepEqual((await h.service.getPages("doc-1") as {pages:unknown[]}).pages, []);
    await assert.rejects(h.service[operation]("doc-1","Personnes","Vue générale"), (error:unknown) => {
      const result = JSON.parse(errorResult(error).content[0]!.text);
      assert.equal(result.effectState,"UNCERTAIN");
      assert.equal(Object.hasOwn(result,"createdId"),false);
      return true;
    });
    assert.equal(h.uiCalls.length,1);
  }
});

test("raw native section IDs cannot become evidence of scalar or batch widget creation", async () => {
  const assertUncertain = (error:unknown) => {
    const result = JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(result.code,"write_verification_failed");
    assert.equal(result.effectState,"UNCERTAIN");
    assert.equal(Object.hasOwn(result,"createdId"),false);
    assert.equal(Object.hasOwn(result,"createdIds"),false);
    assert.equal(result.retryWholeOperation,false);
    return true;
  };
  for (const operation of ["addPageWidget","ensurePageWidget"] as const) {
    const h=buildHarness(true,"acknowledged",{sectionId:11});
    await h.service.createPage("doc-1","Personnes","Vue générale");
    const page=await h.service.getPages("doc-1") as {pages:Array<{widgetIds:number[]}>};
    assert.deepEqual(page.pages[0]!.widgetIds,[]);
    assert.equal(JSON.stringify(page).includes("nativeUiIdentities"),false);
    h.uiCalls.length=0;
    await assert.rejects(h.service[operation]("doc-1",7,"Personnes","record"),assertUncertain);
    assert.equal(h.uiCalls.length,1);
  }
  const specs=[{tableId:"Personnes",type:"record" as const},{tableId:"Personnes",type:"form" as const}];
  for (const operation of ["addPageWidgets","ensurePageWidgets"] as const) {
    const h=buildHarness(true,"acknowledged",{sectionId:31});
    await h.service.createPage("doc-1","Personnes","Vue générale");
    h.uiCalls.length=0;
    await assert.rejects(h.service[operation]("doc-1",7,specs),assertUncertain);
    assert.equal(h.uiCalls.length,1);
  }
  // Existing public grid + one missing Form: the scalar adapter echoes a raw ID.
  const h=buildHarness(true,"acknowledged",{sectionId:31});
  await h.service.createPage("doc-1","Personnes","Vue générale");
  await h.service.addPageWidget("doc-1",7,"Personnes","record");
  h.uiCalls.length=0;
  await assert.rejects(h.service.ensurePageWidgets("doc-1",7,specs),assertUncertain);
  assert.equal(h.uiCalls.length,1);
});

test("creation preflight detects changes to non-public native identities before writing", async () => {
  for (const operation of ["ensurePage","ensurePageWidget","addPageWidgets","ensurePageWidgets"] as const) {
    const hidden: {viewId?: number; sectionId?: number; onRead?: (tableId:string)=>void} = {};
    const h=buildHarness(true,"acknowledged",hidden);
    if (operation !== "ensurePage") await h.service.createPage("doc-1","Personnes","Vue générale");
    h.uiCalls.length=0;
    let reads=0;
    hidden.onRead=tableId=>{
      if (tableId !== (operation==="ensurePage" ? "_grist_Views" : "_grist_Views_section")) return;
      if (++reads===2) {
        if (operation==="ensurePage") hidden.viewId=7;
        else hidden.sectionId=31;
      }
    };
    const specs=[{tableId:"Personnes",type:"record" as const},{tableId:"Personnes",type:"form" as const}];
    const request = operation==="ensurePage" ? h.service.ensurePage("doc-1","Personnes","Vue générale")
      : operation==="ensurePageWidget" ? h.service.ensurePageWidget("doc-1",7,"Personnes","record")
      : h.service[operation]("doc-1",7,specs);
    await assert.rejects(request,/changed before/);
    assert.equal(reads,2);
    assert.equal(h.uiCalls.length,0);
  }
});


test("existing UI mutations distinguish acknowledged mismatch and native uncertainty without creation IDs", async () => {
  for (const action of ["rename_page","delete_page","delete_page_widget"] as const) {
    for (const scenario of ["mismatch","http","transport","read_failure"] as const) {
      const privateDiagnostic="private native UI diagnostic";
      const flags: Parameters<typeof buildHarness>[2] = {};
      const h=buildHarness(false,"acknowledged",flags);
      await h.service.createPage("doc-1","Personnes","Vue générale");
      if (action==="delete_page_widget") await h.service.addPageWidget("doc-1",7,"Personnes","record");
      h.uiCalls.length=0;h.capabilities.length=0;
      flags.ignoreExistingWrite=scenario==="mismatch";
      if(scenario==="http") flags.writeError=new GristApiError("HTTP 503",503,privateDiagnostic,"UNCERTAIN");
      if(scenario==="transport") flags.writeError=new GristTransportError("Transport error","UNCERTAIN",new Error(privateDiagnostic));
      let reads=0;
      flags.onRead=table=>{
        if(table==="_grist_Pages") reads++;
        if(scenario==="read_failure"&&h.uiCalls.length) throw new Error(privateDiagnostic);
      };
      const request=action==="rename_page"?h.service.renamePage("doc-1",7,"New name"):
        action==="delete_page"?h.service.deletePage("doc-1",7):h.service.deletePageWidget("doc-1",7,12);
      await assert.rejects(request,(error:unknown)=>{
        const result=JSON.parse(errorResult(error).content[0]!.text);
        const acknowledged=scenario==="mismatch"||scenario==="read_failure";
        assert.equal(result.effectState,acknowledged?"APPLIED":"UNCERTAIN");
        assert.equal(result.code,acknowledged?"write_verification_failed":"uncertain_write");
        assert.equal(result.operation,acknowledged?action:undefined);
        assert.equal(result.postconditionVerified,acknowledged?false:undefined);
        assert.equal(result.status,scenario==="http"?503:undefined);
        assert.equal(result.retryWholeOperation,false);
        assert.equal(Object.hasOwn(result,"createdId"),false);
        assert.equal(Object.hasOwn(result,"createdIds"),false);
        assert.equal(JSON.stringify(result).includes(privateDiagnostic),false);
        return true;
      });
      assert.equal(reads,scenario==="http"||scenario==="transport"?1:2);
      assert.equal(h.uiCalls.length,1);
      assert.deepEqual(h.capabilities,["doc.schema:write"]);
    }
  }
});

test("construction UI preview exposes only matched IDs and pending slots without native writes",async()=>{
  const h=buildHarness(true),name="Vue générale";
  assert.deepEqual(await h.service.ensurePage("doc-1","Personnes",name,{preview:true}),{
    documentId:"doc-1",preview:true,pageId:null,pendingCreation:true});
  assert.deepEqual(h.uiCalls,[]);
  await h.service.ensurePage("doc-1","Personnes",name);
  h.uiCalls.length=0;
  assert.deepEqual(await h.service.ensurePage("doc-1","Personnes",name,{preview:true}),{
    documentId:"doc-1",preview:true,pageId:7,pendingCreation:false});
  assert.deepEqual(await h.service.ensurePageWidget("doc-1",7,"Personnes","record",undefined,{preview:true}),{
    documentId:"doc-1",pageId:7,preview:true,widgetId:null,pendingCreation:true});
  assert.deepEqual(h.uiCalls,[]);
  await h.service.ensurePageWidget("doc-1",7,"Personnes","record");
  h.uiCalls.length=0;
  assert.deepEqual(await h.service.ensurePageWidget("doc-1",7,"Personnes","record",undefined,{preview:true}),{
    documentId:"doc-1",pageId:7,preview:true,widgetId:11,pendingCreation:false});
  assert.deepEqual(await h.service.ensurePageWidgets("doc-1",7,[
    {tableId:"Personnes",type:"record"},{tableId:"Personnes",type:"record"}
  ],{preview:true}),{documentId:"doc-1",pageId:7,preview:true,widgetIds:[11,null],pendingCreationIndices:[1]});
  assert.deepEqual(h.uiCalls,[]);
  assert.ok(h.capabilities.every(c=>c==="doc.schema:write"));
  await assert.rejects(h.service.ensurePageWidget("doc-1",99,"Personnes","record",undefined,{preview:true}));
  const duplicate=buildHarness();
  await duplicate.service.createPage("doc-1","Personnes",name);
  await duplicate.service.addPageWidget("doc-1",7,"Personnes","record");
  duplicate.uiCalls.length=0;
  await assert.rejects(duplicate.service.ensurePageWidget("doc-1",7,"Personnes","record",undefined,{preview:true}),/ambiguous/);
  assert.deepEqual(duplicate.uiCalls,[]);
});

test("Form field preview resolves the existing native field and returns only pending change",async()=>{
  let reads=0,writes=0;
  let raw='{"question":"Old","opaque":"private"}';
  const inner={
    maxReadRecords:100,
    listTables:async()=>({tables:[{id:"Responses",fields:{tableRef:10},
      columns:[{id:"Name",fields:{colRef:11,type:"Text",isFormula:false}}]}]}),
    queryRecords:async(_id:string,table:string)=>{
      reads++;
      switch(table){
        case "_grist_Pages":return {records:[{id:21,fields:{viewRef:7,indentation:0,pagePos:1,shareRef:0}}]};
        case "_grist_Views":return {records:[{id:7,fields:{name:"Form",type:"empty",layoutSpec:""}}]};
        case "_grist_Views_section":return {records:[{id:31,fields:{parentId:7,parentKey:"form",tableRef:10,options:"{}",layoutSpec:"",shareOptions:""}}]};
        case "_grist_Views_section_field":return {records:[{id:41,fields:{parentId:31,colRef:11,parentPos:1,width:0,widgetOptions:raw}}]};
        default:return {records:[]};
      }
    }
  } as unknown as GristService;
  let denied=false;
  const auth={assertDocumentAllowed:async(_p:Principal,id:string,capability:string)=>{
    assert.equal(capability,"doc.schema:write");if(denied)throw Error("DENIED");return id;
  }} as unknown as AuthorizationService;
  const principal:Principal={id:"form-preview",transport:"mcp",
    grants:[{documentIds:["doc-1"],workspaceIds:[],capabilities:["doc.schema:write"]}]};
  const audit={nextRequestId:()=>"form-preview",record:()=>undefined} as unknown as AuditLogger;
  const adapter={updateFormFieldOptions:async(_id:string,ref:number,options:string)=>{
    assert.equal(ref,41);writes++;raw=options;
  }} as unknown as GristUiActionsAdapter;
  const service=new AuthorizedGristService(inner,auth,audit,principal,adapter);
  const preview={preview:true},base={documentId:"doc-1",pageId:7,widgetId:31,columnId:"Name"};
  assert.deepEqual(await service.updateFormFieldOptions("doc-1",7,31,"Name",{required:true},preview),
    {...base,preview:true,pendingChange:true});
  assert.deepEqual(await service.updateFormFieldOptions("doc-1",7,31,"Name",{question:"Old"},preview),
    {...base,preview:true,pendingChange:false});
  assert.equal(writes,0);assert.equal(raw,'{"question":"Old","opaque":"private"}');
  await assert.rejects(service.updateFormFieldOptions("doc-1",7,31,"Name",{question:"https://example.test"},preview),/non-link-bearing/);
  await assert.rejects(service.updateFormFieldOptions("doc-1",7,99,"Name",{required:true},preview),/verified native Form/);
  await assert.rejects(service.updateFormFieldOptions("doc-1",7,31,"Missing",{required:true},preview),/uniquely resolved/);
  await assert.rejects(service.updateFormFieldOptions("doc-1",7,31,"gristHelper_Private",{required:true},preview),/public/);
  assert.equal(writes,0);
  assert.deepEqual(await service.updateFormFieldOptions("doc-1",7,31,"Name",{required:true}),
    {...base,changed:true,persistedOptionsVerified:true,nativeFormRenderingQualified:false});
  assert.deepEqual(JSON.parse(raw),{question:"Old",opaque:"private",formRequired:true});
  assert.equal(writes,1);
  const update={question:null,required:false};
  const expected={question:"Old",required:true};
  await assert.rejects(service.updateFormFieldOptions("doc-1",7,31,"Name",update,
    {expected:{question:"Different",required:true}}),/differs from expected and desired/);
  assert.deepEqual(await service.updateFormFieldOptions("doc-1",7,31,"Name",update,{expected,preview:true}),
    {...base,preview:true,pendingChange:true});
  assert.equal(writes,1);
  await service.updateFormFieldOptions("doc-1",7,31,"Name",update,{expected});
  assert.deepEqual(JSON.parse(raw),{opaque:"private",formRequired:false});
  assert.deepEqual(await service.updateFormFieldOptions("doc-1",7,31,"Name",update,{expected,preview:true}),
    {...base,preview:true,pendingChange:false});
  denied=true;const prior=reads;
  await assert.rejects(service.updateFormFieldOptions("doc-1",7,31,"Name",update,{expected}),/DENIED/);
  assert.equal(reads,prior);assert.equal(writes,2);
});
