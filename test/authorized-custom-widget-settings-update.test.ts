import assert from "node:assert/strict";
import test from "node:test";
import type { McpServer } from "@modelcontextprotocol/server";

import type { AuditLogger } from "../src/audit/auditLogger.js";
import type { AuthorizationService } from "../src/auth/authorizationService.js";
import type { Principal } from "../src/auth/principal.js";
import { AuthorizedGristService } from "../src/grist/authorizedService.js";
import type { GristService } from "../src/grist/service.js";
import { GristUiActionsAdapter } from "../src/grist/uiActionsAdapter.js";
import { approvedWidgets, planTrustedWidgetInstall } from "../src/grist/trustedWidgetInstall.js";
import { errorResult } from "../src/mcp/results.js";
import { registerLeanTools } from "../src/mcp/leanTools.js";

const PRIVATE_URL = "https://widget.example.invalid/private?apiKey=synthetic-secret-marker";

function harness(applyWrite = true, initialOptions?: unknown, nativeOwner = true) {
  let options: unknown = initialOptions ?? {
    unrelated: { keep: true },
    customView: JSON.stringify({
      url: PRIVATE_URL,
      widgetId: "@example/widget",
      pluginId: "private-plugin",
      access: "none",
      widgetOptions: { keep: [1, 2] },
      columnsMapping: { title: 11 }
    })
  };
  const writes: unknown[] = [];

  const inner = {
    maxReadRecords: 5000,
    maxWriteRecords: 500,
    writeBatchRecords: 200,
    maxSchemaItems: 100,
    assertDocumentOwner: async () => {
      if (!nativeOwner) throw new Error("Native Grist Owner required.");
    },
    getDocumentMetadata: async () => ({
      id: "doc-1",
      name: "Test document",
      type: "normal"
    }),
    listTables: async () => ({
      tables: [
        {
          id: "People",
          fields: { tableRef: 2 },
          columns: [
            { id: "Name", fields: { colRef: 11, type: "Text" } },
            { id: "Email", fields: { colRef: 12, type: "Text" } }
          ]
        }
      ]
    }),
    queryRecords: async (_documentId: string, tableId: string) => {
      if (tableId === "_grist_Pages") {
        return { records: [{ id: 12, fields: { viewRef: 7, indentation: 0, pagePos: 1 } }] };
      }
      if (tableId === "_grist_Views") {
        return { records: [{ id: 7, fields: { name: "Page", type: "empty", layoutSpec: "" } }] };
      }
      if (tableId === "_grist_Views_section") {
        return {
          records: [
            {
              id: 21,
              fields: {
                parentId: 7,
                tableRef: 2,
                parentKey: "custom",
                title: "Custom",
                description: "",
                chartType: "",
                options: options === "" ? "" : JSON.stringify(options),
                layoutSpec: "",
                sortColRefs: "[]",
                linkSrcSectionRef: 0,
                linkSrcColRef: 0,
                linkTargetColRef: 0
              }
            }
          ]
        };
      }
      return { records: [] };
    }
  } as unknown as GristService;

  const authorization = {
    assertDocumentAllowed: async (
      _principal: Principal,
      documentId: string
    ) => documentId
  } as unknown as AuthorizationService;
  const audit = {
    nextRequestId: () => "request-custom-widget",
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
  const previewAdapter = new GristUiActionsAdapter({
    applyUserActions: async () => { throw new Error("Preview dispatched a native write."); }
  });
  const uiActions = {
    previewPageWidgetUpdate: previewAdapter.previewPageWidgetUpdate.bind(previewAdapter),
    updatePageWidget: async (
      documentId: string,
      widgetId: number,
      update: { optionsJson?: string }
    ) => {
      writes.push({ documentId, widgetId, update });
      if (applyWrite && update.optionsJson !== undefined) {
        options = JSON.parse(update.optionsJson);
      }
    }
  } as unknown as GristUiActionsAdapter;

  return {
    service: new AuthorizedGristService(inner, authorization, audit, principal, uiActions),
    writes,
    currentOptions: () => options as Record<string, unknown>
  };
}

test("authorized custom widget update resolves stable IDs and preserves complete options", async () => {
  const { service, writes, currentOptions } = harness();

  const result = await service.updatePageWidget("doc-1", 7, 21, {
    customWidgetSettings: {
      access: "read table",
      confirmDataAccess: true,
      columnsMapping: {
        title: "Name",
        contacts: ["Email"],
        optional: null
      }
    }
  }) as {
    widget: {
      options: unknown;
      customWidgetSettings?: unknown;
      customWidgetSettingsNormalizationIncomplete?: boolean;
    };
  };

  assert.equal(writes.length, 1);
  const written = writes[0] as {
    documentId: string;
    widgetId: number;
    update: { optionsJson: string };
  };
  assert.equal(written.documentId, "doc-1");
  assert.equal(written.widgetId, 21);
  assert.deepEqual(JSON.parse(written.update.optionsJson), {
    unrelated: { keep: true },
    customView: JSON.stringify({
      url: PRIVATE_URL,
      widgetId: "@example/widget",
      pluginId: "private-plugin",
      access: "read table",
      widgetOptions: { keep: [1, 2] },
      columnsMapping: {
        title: 11,
        contacts: [12],
        optional: null
      }
    })
  });
  assert.deepEqual(currentOptions(), JSON.parse(written.update.optionsJson));
  assert.deepEqual(result.widget.options, {
    customView: { access: "read table", widgetId: "@example/widget" }
  });
  assert.equal(JSON.stringify(result).includes(PRIVATE_URL), false);
  assert.deepEqual(result.widget.customWidgetSettings, {
    access: "read table",
    widgetId: "@example/widget",
    columnsMapping: {
      title: "Name",
      contacts: ["Email"],
      optional: null
    }
  });
  assert.equal(result.widget.customWidgetSettingsNormalizationIncomplete, undefined);
});

test("custom widget post-write divergence is non-retryable verification failure", async () => {
  const { service } = harness(false);

  await assert.rejects(
    () =>
      service.updatePageWidget("doc-1", 7, 21, {
        customWidgetSettings: { access: "full", confirmDataAccess: true }
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "UiWriteVerificationError");
      assert.match(error.message, /did not preserve the exact expected options/);
      assert.match(error.message, /do not retry the whole operation blindly/i);
      return true;
    }
  );
});

test("widget data access requires explicit consent and native Owner before write", async () => {
  const missing = harness();
  await assert.rejects(
    () => missing.service.updatePageWidget("doc-1", 7, 21, {
      customWidgetSettings: { access: "full" }
    }),
    /confirmDataAccess:true/
  );
  assert.equal(missing.writes.length, 0);

  const notOwner = harness(true, undefined, false);
  await assert.rejects(
    () => notOwner.service.updatePageWidget("doc-1", 7, 21, {
      customWidgetSettings: { access: "full", confirmDataAccess: true }
    }),
    /Native Grist Owner required/
  );
  assert.equal(notOwner.writes.length, 0);
  const schemaOnly = harness(true, undefined, false);
  await schemaOnly.service.updatePageWidget("doc-1", 7, 21, {
    customWidgetSettings: { access: "none" }
  });
  // A harmless native encoding rewrite is allowed; no Owner escalation.
  assert.equal(schemaOnly.writes.length, 1);
  assert.equal(
    JSON.parse(schemaOnly.currentOptions().customView as string).access,
    "none"
  );
});

test("standing widget grant matches the exact registered selection and still requires native Owner", async (t) => {
  const url = "https://widgets.example.org/tools/widget/";
  const beforeRegistry = process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON;
  const beforeBase = process.env.GRIST_BASE_URL;
  process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON = JSON.stringify([
    { key: "widget", name: "Widget", widgetId: "@example/widget", url, directUrl: true }
  ]);
  process.env.GRIST_BASE_URL = "https://grist.example.org";
  t.after(() => {
    if (beforeRegistry === undefined) delete process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON;
    else process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON = beforeRegistry;
    if (beforeBase === undefined) delete process.env.GRIST_BASE_URL;
    else process.env.GRIST_BASE_URL = beforeBase;
  });
  const exact = { customView: JSON.stringify({ url, access: "none", widgetId: null }) };
  const update = { customWidgetSettings: { access: "full" as const } };
  const allowed = harness(true, exact);
  await allowed.service.updatePageWidget("doc-1", 7, 21, update);
  assert.equal(JSON.parse(allowed.currentOptions().customView as string).access, "full");
  const nonOwner = harness(true, exact, false);
  await assert.rejects(nonOwner.service.updatePageWidget("doc-1", 7, 21, update), /Native Grist Owner/);
  assert.equal(nonOwner.writes.length, 0);
  const unknown = harness(true, { customView: JSON.stringify({ url: url + "other", access: "none" }) });
  await assert.rejects(unknown.service.updatePageWidget("doc-1", 7, 21, update), /confirmDataAccess:true/);
  assert.equal(unknown.writes.length, 0);
  const catalog = harness(true, { customView: JSON.stringify({
    widgetId: "@example/widget", widgetDef: { name: "Widget", widgetId: "@example/widget",
      url, accessLevel: "none", renderAfterReady: false },
    url: null, access: "none", pluginId: ""
  }) });
  await assert.rejects(catalog.service.updatePageWidget("doc-1", 7, 21, update), /confirmDataAccess:true/);
  assert.equal(catalog.writes.length, 0);
});

test("registered inspect and change callbacks never return private custom options", async () => {
  const { service, currentOptions, writes } = harness();
  const callbacks = new Map<string, (input: any) => Promise<any>>();
  const server = {
    registerTool: (name: string, _options: unknown, callback: (input: any) => Promise<any>) => {
      callbacks.set(name, callback);
      return {};
    }
  } as unknown as McpServer;
  registerLeanTools(server, service, {
    maxReadRecords: 200,
    maxWriteRecords: 50,
    maxSchemaItems: 100
  });
  const before = JSON.stringify(currentOptions());
  for (const action of ["document", "pages", "page_widgets"]) {
    const result = await callbacks.get("grist_inspect")!({ action, documentId: "doc-1", pageId: 7 });
    assert.equal(result.isError, undefined);
    assert.equal(JSON.stringify(result).includes("synthetic-secret-marker"), false);
    assert.equal(JSON.stringify(result).includes("private-plugin"), false);
  }
  assert.equal(JSON.stringify(currentOptions()), before);
  const result = await callbacks.get("grist_change_ui")!({
    action: "update_widget",
    documentId: "doc-1",
    pageId: 7,
    widgetId: 21,
    update: { customWidgetSettings: { access: "read table", confirmDataAccess: true } }
  });
  assert.equal(result.isError, undefined);
  assert.equal(JSON.stringify(result).includes("synthetic-secret-marker"), false);
  assert.equal(JSON.stringify(result).includes("private-plugin"), false);
  const customView = JSON.parse(currentOptions().customView as string);
  assert.equal(customView.url, PRIVATE_URL);
  assert.deepEqual(customView.widgetOptions, { keep: [1, 2] });
  assert.equal(writes.length, 1);
});

test("a freshly created native blank custom widget accepts bounded settings", async () => {
  const { service, writes, currentOptions } = harness(true, "");
  const result = await service.updatePageWidget("doc-1", 7, 21, {
    customWidgetSettings: { access: "none", columnsMapping: { title: "Name" } }
  }) as any;
  assert.equal(writes.length, 1);
  assert.equal(typeof currentOptions().customView, "string");
  assert.deepEqual(JSON.parse(currentOptions().customView as string), { access: "none", columnsMapping: { title: 11 } });
  assert.deepEqual(result.widget.customWidgetSettings, { access: "none", columnsMapping: { title: "Name" } });
});


test("widget option reset requires native Owner and persists only the reset", async () => {
  const denied = harness(true, undefined, false);
  await assert.rejects(denied.service.updatePageWidget("doc-1", 7, 21, {
    customWidgetSettings: { resetWidgetOptions: true }
  }), /Native Grist Owner required/);
  assert.equal(denied.writes.length, 0);

  const permitted = harness();
  await permitted.service.updatePageWidget("doc-1", 7, 21, {
    customWidgetSettings: { resetWidgetOptions: true }
  });
  assert.equal(permitted.writes.length, 1);
  const outer = permitted.currentOptions();
  const inner = JSON.parse(outer.customView as string);
  assert.equal(inner.widgetOptions, null);
  assert.equal(inner.access, "none");
  assert.equal(inner.url, PRIVATE_URL);
  assert.equal(inner.widgetId, "@example/widget");
  assert.deepEqual(inner.columnsMapping, { title: 11 });
  assert.deepEqual(outer.unrelated, { keep: true });
});

test("MCP update_widget carries Owner-gated reset intent through normalization", async () => {
  const { service, currentOptions, writes } = harness();
  const callbacks = new Map<string, (input: any) => Promise<any>>();
  const server = {
    registerTool: (name: string, _options: unknown, callback: (input: any) => Promise<any>) => {
      callbacks.set(name, callback);
      return {};
    }
  } as unknown as McpServer;
  registerLeanTools(server, service, {
    maxReadRecords: 200, maxWriteRecords: 50, maxSchemaItems: 100, writeBatchRecords:25, nativeLookupQualified:false
  });
  const reply = await callbacks.get("grist_change_ui")!({
    action: "update_widget", documentId: "doc-1", pageId: 7, widgetId: 21,
    update: { customWidgetSettings: { resetWidgetOptions: true } }
  });
  assert.equal(reply.isError, undefined, JSON.stringify(reply));
  assert.equal(writes.length, 1);
  const native = JSON.parse(currentOptions().customView as string);
  assert.equal(native.widgetOptions, null);
  assert.equal(native.widgetId, "@example/widget");
  assert.equal(native.url, PRIVATE_URL);
  assert.equal(JSON.stringify(reply).includes("synthetic-secret-marker"), false);
});


test("acknowledged but unverified trusted widget reference update never reports an existing widget as created", async (t) => {
  const beforeRegistry=process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON;
  const beforeBase=process.env.GRIST_BASE_URL;
  const base="https://grist.example.org";
  const registry=JSON.stringify([{key:"widget",name:"Widget",widgetId:"@example/widget",url:"https://widgets.example.org/tools/widget/",directUrl:true,referenceOption:{key:"config",version:1,tableSlots:["source"],columnSlots:{name:"source"},defaults:{}}}]);
  process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON=registry;
  process.env.GRIST_BASE_URL=base;
  t.after(()=>{
    if(beforeRegistry===undefined)delete process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON;else process.env.GIA_TRUSTED_CUSTOM_WIDGETS_JSON=beforeRegistry;
    if(beforeBase===undefined)delete process.env.GRIST_BASE_URL;else process.env.GRIST_BASE_URL=beforeBase;
  });
  const installed=planTrustedWidgetInstall({type:"custom",options:{}},approvedWidgets(registry,base)[0]!);
  const h=harness(false,installed.options);
  await assert.rejects(h.service.configureTrustedWidgetReferences("doc-1",7,21,"widget",true,{tables:{source:"People"},columns:{name:"Name"}}),(error:unknown)=>{
    const body=JSON.parse(errorResult(error).content[0]!.text);
    assert.equal(body.code,"write_verification_failed");
    assert.equal(body.operation,"configure_trusted_widget_references");
    assert.equal(body.effectState,"APPLIED");
    assert.equal(body.postconditionVerified,false);
    assert.equal(body.retryWholeOperation,false);
    assert.equal(Object.hasOwn(body,"createdId"),false);
    return true;
  });
  assert.equal(h.writes.length,1);
});

test("widget previews retain custom data access confirmation and native Owner",async()=>{
  const pending={customWidgetSettings:{access:"full" as const,confirmDataAccess:true as const}};
  const {service,writes,currentOptions}=harness();
  const before=structuredClone(currentOptions());
  assert.deepEqual(await service.updatePageWidget("doc-1",7,21,pending,{preview:true}),
    {documentId:"doc-1",pageId:7,widgetId:21,preview:true,pendingNativeDispatch:true});
  await assert.rejects(service.updatePageWidget("doc-1",7,21,
    {customWidgetSettings:{access:"full"}},{preview:true}),/confirmDataAccess/);
  const nonOwner=harness(true,undefined,false);
  await assert.rejects(nonOwner.service.updatePageWidget("doc-1",7,21,pending,{preview:true}),/Owner/);
  assert.deepEqual(nonOwner.writes,[]);
  assert.deepEqual(writes,[]);
  assert.deepEqual(currentOptions(),before);
});
