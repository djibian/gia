import { isDeepStrictEqual } from "node:util";
import { openDisposableGrist, type DisposableGrist } from "./authorization-qualification.js";
import {
  applyActions, assertThat, callTool, createTestApiKey, gristApi, startBridge, stopBridge,
  driverRequest, startBrowser, navigate, delay
} from "./grist-harness.js";

// Native, disposable browser evidence only; never a production authentication path.
const ownerEmail = "dropdown-owner@getgrist.com";
const viewerEmail = "dropdown-viewer@getgrist.com";
const tableId = "SelectionRows";
const candidatesId = "Candidates";
const markers = ["OPTION_ALPHA", "OPTION_BETA", "OPTION_CONTROL"];
const contexts = ["CONTEXT_ONE", "CONTEXT_TWO"];
const conditionText = "choice.id in $Eligible";
const scope = "native_grid_reference_dropdown";
type Columns = { columns: Array<{ id: string; fields: { colRef: number; widgetOptions?: string } }> };
type MetaRecords = { records: Array<{ id: number; fields: Record<string, unknown> }> };
type Menu = { options: string[]; message: string };

async function run({ baseUrl, version }: DisposableGrist): Promise<void> {
  const ownerKey = await createTestApiKey(baseUrl, ownerEmail, "Dropdown Owner");
  const viewerKey = await createTestApiKey(baseUrl, viewerEmail, "Dropdown Viewer");
  const orgs = await gristApi(baseUrl, ownerKey, "/api/orgs") as Array<{id: number; domain?: string}>;
  const org = orgs[0];
  assertThat(org && typeof org.id === "number", "dropdown_org_missing");
  const workspaceId = await gristApi(baseUrl, ownerKey, "/api/orgs/" + org.id + "/workspaces", {
    method: "POST", body: JSON.stringify({name: "Disposable Dropdown Qualification"})
  });
  assertThat(typeof workspaceId === "number", "dropdown_workspace_missing");
  const created = await gristApi(baseUrl, ownerKey, "/api/workspaces/" + workspaceId + "/docs", {
    method: "POST", body: JSON.stringify({name: "Native Dropdown Qualification"})
  });
  const docId = typeof created === "string" ? created : (created as {id?: unknown})?.id;
  assertThat(typeof docId === "string" && docId.length > 0, "dropdown_doc_missing");
  const docPath = "/api/docs/" + encodeURIComponent(docId);
  const doc = await gristApi(baseUrl, ownerKey, docPath) as {id?: unknown; urlId?: unknown};
  assertThat(doc.id === docId, "dropdown_native_document_identity_unconfirmed");
  const routeId = typeof doc.urlId === "string" && doc.urlId.length > 0 ? doc.urlId : docId;
  await applyActions(baseUrl, ownerKey, docId, [
    ["AddTable", candidatesId, [{id: "Label", type: "Text"}]],
    ["AddTable", tableId, [
      {id: "Context", type: "Text"}, {id: "Eligible", type: "RefList:" + candidatesId},
      {id: "Single", type: "Ref:" + candidatesId}, {id: "Multiple", type: "RefList:" + candidatesId}
    ]],
    ...markers.map((Label, index) => ["AddRecord", candidatesId, index + 1, {Label}]),
    ["AddRecord", tableId, 1, {Context: contexts[0], Eligible: ["L", 1, 3]}],
    ["AddRecord", tableId, 2, {Context: contexts[1], Eligible: ["L", 2, 3]}]
  ]);
  const columns = async (id: string) => (await gristApi(baseUrl, ownerKey,
    docPath + "/tables/" + id + "/columns") as Columns).columns;
  const colRef = (cols: Columns["columns"], id: string) => {
    const ref = cols.find(c => c.id === id)?.fields.colRef;
    assertThat(typeof ref === "number" && ref > 0, "dropdown_column_missing");
    return ref;
  };
  const labels = colRef(await columns(candidatesId), "Label");
  const source = await columns(tableId);
  const singleRef = colRef(source, "Single");
  await applyActions(baseUrl, ownerKey, docId, ["Eligible", "Single", "Multiple"].flatMap(id => [
    ["UpdateRecord", "_grist_Tables_column", colRef(source, id), {visibleCol: labels}],
    ["SetDisplayFormula", tableId, null, colRef(source, id), "$" + id + ".Label"]
  ]));
  const bridge = await startBridge({baseUrl, apiKey: ownerKey, documentIds: [docId]});
  try {
    for (const columnId of ["Single", "Multiple"]) {
      const result = await callTool(bridge.baseUrl, "grist_change_structure", {
        action: "update_dropdown_condition", documentId: docId, tableId, columnId,
        condition: {kind: "choice_id_in_record_reflist", recordColumnId: "Eligible"}
      }) as {persistedOptionsVerified?: boolean};
      assertThat(result.persistedOptionsVerified, "dropdown_persistence_not_verified");
    }
    const current = await columns(tableId);
    for (const id of ["Single", "Multiple"]) {
      const raw = current.find(c => c.id === id)?.fields.widgetOptions;
      assertThat(typeof raw === "string" && JSON.parse(raw).dropdownCondition?.text === conditionText,
        "dropdown_native_condition_missing");
    }

    const readMeta = async (table: string) => (await gristApi(baseUrl, ownerKey,
      docPath + "/tables/" + table + "/records?hidden=true") as MetaRecords).records;
    const table = (await readMeta("_grist_Tables")).find(row => row.fields.tableId === tableId);
    assertThat(table, "dropdown_table_metadata_missing");
    const sections = (await readMeta("_grist_Views_section")).filter(row =>
      row.fields.tableRef === table.id && row.fields.parentKey === "record" &&
      typeof row.fields.parentId === "number" && row.fields.parentId > 0);
    assertThat(sections.length === 1, "dropdown_grid_section_ambiguous");
    const section = sections[0]!;
    const fields = (await readMeta("_grist_Views_section_field")).filter(row =>
      row.fields.parentId === section.id && row.fields.colRef === singleRef);
    assertThat(fields.length === 1, "dropdown_grid_field_ambiguous");
    const field = fields[0]!;
    const gridUrl = new URL("/o/" + encodeURIComponent(org.domain || "docs") +
      "/doc/" + encodeURIComponent(docId) + "/p/" + section.fields.parentId, baseUrl);
    const {driver, driverBase, sessionId} = await startBrowser();
    const session = "/session/" + sessionId;
    const execute = (script: string, args: unknown[] = []) =>
      driverRequest(driverBase, "POST", session + "/execute/sync", {script, args});
    const login = async (email: string, name: string) => {
      const url = new URL("/test/login", baseUrl);
      url.searchParams.set("username", email);
      url.searchParams.set("name", name);
      await navigate(driverBase, sessionId, url.toString());
    };
    const openEditor = async (column: string, context: string) => {
      await navigate(driverBase, sessionId, gridUrl.toString());
      for (let attempt = 0; attempt < 50; attempt++) {
        const element = await execute(`
          const path = location.pathname.split("/").map(decodeURIComponent);
          if (location.origin !== arguments[0] || !path.includes(arguments[1]) ||
            path.at(-2) !== "p" || path.at(-1) !== arguments[4] ||
            window.gristDocPageModel?.currentDocId.get() !== arguments[5]) return null;
          const root = document.querySelector(".active_section");
          if (!root) return null;
          const index = name => {
            const header = [...root.querySelectorAll(".column_name")].find(el =>
              el.querySelector(".test-column-title-text")?.textContent?.trim() === name || el.innerText.trim() === name);
            return header ? [...header.parentElement.children].indexOf(header) : -1;
          };
          const contextIndex = index("Context"), targetIndex = index(arguments[2]);
          if (contextIndex < 0 || targetIndex < 0) return null;
          const cells = row => [...row.querySelectorAll(".record:not(.column_names) .field")];
          const row = [...root.querySelectorAll(".gridview_row")].find(row =>
            cells(row)[contextIndex]?.innerText.trim() === arguments[3]);
          return row ? cells(row)[targetIndex] ?? null : null;
        `, [gridUrl.origin, routeId, column, context, String(section.fields.parentId), docId]).catch(() => undefined) as
          Record<string, unknown> | undefined;
        const id = element?.["element-6066-11e4-a52e-4f735466cecf"];
        if (typeof id === "string") {
          // Select the real cell and confirm the native cursor before requesting
          // edit. The cursor may change appearance after focus enters an editor.
          // Select a visible point belonging to this precise cell. A clipped
          // virtual-grid cell can have a centre covered by another element.
          const point = await execute(`
            const cell = arguments[0];
            const rect = cell.getBoundingClientRect();
            const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
            const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
            for (const fx of [0.5, 0.25, 0.75]) for (const fy of [0.5, 0.25, 0.75]) {
              if (right <= left || bottom <= top) return null;
              const x = Math.floor(left + (right-left)*fx), y = Math.floor(top + (bottom-top)*fy);
              if (cell.contains(document.elementFromPoint(x,y))) return {x,y};
            }
            return null;
          `, [element]).catch(() => undefined) as {x?: number; y?: number} | undefined;
          if (!Number.isInteger(point?.x) || !Number.isInteger(point?.y)) {
            console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_cell_not_interactable"}));
            throw new Error("dropdown_grid_cell_not_interactable");
          }
          try {
            await driverRequest(driverBase, "POST", session + "/actions", {
              actions: [{type: "pointer", id: "mouse", parameters: {pointerType: "mouse"}, actions: [
                {type: "pointerMove", duration: 0, origin: "viewport", x: point!.x, y: point!.y},
                {type: "pointerDown", button: 0}, {type: "pointerUp", button: 0}
              ]}]
            });
          } catch {
            console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_pointer_failed"}));
            throw new Error("dropdown_grid_pointer_failed");
          }
          let selected = false;
          for (let attempt = 0; attempt < 30; attempt++) {
            selected = await execute(`
              const cell = arguments[0];
              return !!cell?.isConnected && !!cell.querySelector(".active_cursor");
            `, [element]).catch(() => false) === true;
            if (selected) break;
            await delay(150);
          }
          if (!selected) {
            console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_cursor_unconfirmed"}));
            throw new Error("dropdown_grid_cursor_unconfirmed");
          }
          try { await driverRequest(driverBase, "POST", session + "/actions", {
            actions: [{type: "key", id: "keyboard", actions: [
              {type: "keyDown", value: "\uE007"}, {type: "keyUp", value: "\uE007"}
            ]}]
          }); } catch {
            console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_key_failed"}));
            throw new Error("dropdown_grid_key_failed");
          }
          let diagnostic: unknown;
          for (let attempt = 0; attempt < 30; attempt++) {
            diagnostic = await execute(`
              const cell = arguments[0];
              const editors = [...document.querySelectorAll(".default_editor .test-widget-text-editor")]
                .filter(el => el.getClientRects().length);
              return {cellConnected: !!cell?.isConnected,
                selected: !!cell?.querySelector(".selected_cursor"),
                editor: editors.length === 1,
                editorFocused: editors.length === 1 && editors[0].contains(document.activeElement),
                readonly: editors.length === 1 && !!editors[0].closest(".readonly_editor")};
            `, [element]).catch(() => undefined);
            const state = diagnostic as {cellConnected?: boolean; editor?: boolean} | undefined;
            if (state?.cellConnected && state.editor) return;
            await delay(150);
          }
          console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_editor_unconfirmed", diagnostic}));
          throw new Error("dropdown_grid_editor_unconfirmed");
        }
        await delay(400);
      }
      const diagnostic = await execute(`
        const path = location.pathname.split("/").map(decodeURIComponent);
        const root = document.querySelector(".active_section");
        return {sameOrigin: location.origin === arguments[0], documentMatch: path.includes(arguments[1]),
          pageMatch: path.at(-2) === "p" && path.at(-1) === arguments[2],
          activeSection: !!root, gridRows: !!root?.querySelector(".gridview_row"),
          columnTitles: !!root?.querySelector(".test-column-title-text"),
          contextVisible: root?.innerText.includes(arguments[3]) === true};
      `, [gridUrl.origin, routeId, String(section.fields.parentId), context]).catch(() => undefined);
      console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_context_unconfirmed", diagnostic}));
      throw new Error("dropdown_grid_context_unconfirmed");
    };
    const observe = async (): Promise<Menu | undefined> => {
      // v1.7.16/17 predate the native search-text marker. Each case opens a
      // freshly navigated blank reference editor; require stable rendered samples.
      const legacy = version === "1.7.16" || version === "1.7.17";
      let previous: Menu | undefined;
      let stable = 0;
      for (let attempt = 0; attempt < 40; attempt++) {
        const menu = await execute(`
          const editor = document.querySelector(".default_editor:not(.readonly_editor) .test-widget-text-editor");
          const input = document.activeElement;
          if (!editor?.contains(input) || input.value !== "") return null;
          const menus = [...document.querySelectorAll(".test-autocomplete")].filter(el => el.getClientRects().length);
          if (menus.length !== 1) return null;
          const menu = menus[0];
          if (!arguments[0] && menu.getAttribute("data-ac-search-text") !== "") return null;
          return {options: [...menu.querySelectorAll("li")].map(el => el.innerText.trim()).sort(),
            message: menu.querySelector(".test-autocomplete-no-items-message")?.innerText.trim() ?? ""};
        `, [legacy]).catch(() => undefined) as Menu | undefined;
        if (menu && (menu.options.length || menu.message)) {
          stable = previous && isDeepStrictEqual(previous, menu) ? stable + 1 : 1;
          if (stable >= 3) return menu;
          previous = menu;
        } else {
          previous = undefined;
          stable = 0;
        }
        await delay(250);
      }
      console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_menu_unconfirmed"}));
      return undefined;
    };
    const qualify = async (id: string, column: string, context: string, expected: string[], error = false) => {
      const menu = await (async () => { await openEditor(column, context); return observe(); })().catch(() => undefined);
      const matches = menu && isDeepStrictEqual(menu.options, [...expected].sort()) &&
        (error ? menu.message === "Error in dropdown condition" : menu.message === "");
      const status = !menu ? "UNKNOWN" : matches ? "PASS" : "FAIL";
      console.log(JSON.stringify({version, surface: "web", scope, id, status}));
      if (status !== "PASS") process.exitCode = 1;
    };
    try {
      await login(ownerEmail, "Dropdown Owner");
      for (const column of ["Single", "Multiple"]) {
        await qualify(column + "-first-context", column, contexts[0]!, [markers[0]!, markers[2]!]);
        await qualify(column + "-second-context", column, contexts[1]!, [markers[1]!, markers[2]!]);
      }
      // A nonempty field override replaces column options in the grid, even without a predicate.
      await applyActions(baseUrl, ownerKey, docId, [
        ["UpdateRecord", "_grist_Views_section_field", field.id, {widgetOptions: '{"alignment":"left"}'}]
      ]);
      await qualify("field-override-without-predicate", "Single", contexts[0]!, markers);
      await applyActions(baseUrl, ownerKey, docId, [
        ["UpdateRecord", "_grist_Views_section_field", field.id, {widgetOptions: ""}]
      ]);
      await qualify("cleared-field-override", "Single", contexts[0]!, [markers[0]!, markers[2]!]);

      // Malformed semantic condition: native compiler reports an error, not a denial of every choice.
      await applyActions(baseUrl, ownerKey, docId, [
        ["UpdateRecord", "_grist_Tables_column", singleRef,
          {widgetOptions: JSON.stringify({dropdownCondition: {text: "unknownVariable"}})}]
      ]);
      await qualify("invalid-predicate-error", "Single", contexts[0]!, [], true);
      const apiRows = await gristApi(baseUrl, ownerKey, docPath + "/tables/" + candidatesId + "/records") as MetaRecords;
      const apiStatus = isDeepStrictEqual(apiRows.records.map(row => row.fields.Label).sort(), [...markers].sort()) ?
        "PASS" : "FAIL";
      console.log(JSON.stringify({version, surface: "api", scope: "candidate_row_access_not_grid_filter", status: apiStatus}));
      if (apiStatus !== "PASS") process.exitCode = 1;

      await gristApi(baseUrl, ownerKey, docPath + "/access", {
        method: "PATCH", body: JSON.stringify({delta: {users: {[viewerEmail]: "viewers"}}})
      });
      const viewerRows = await gristApi(baseUrl, viewerKey, docPath + "/tables/" + tableId + "/records") as MetaRecords;
      assertThat(viewerRows.records.length === 2, "dropdown_readonly_fixture_unconfirmed");
      await login(viewerEmail, "Dropdown Viewer");
      // A viewer may read the row, but no editable RefList autocomplete should be available.
      const opened = await openEditor("Multiple", contexts[0]!).then(() => true).catch(() => false);
      const readOnlyMenu = opened && await execute(`
        return [...document.querySelectorAll(".test-autocomplete")].some(el => el.getClientRects().length);
      `).catch(() => false);
      const readonlyEditor = opened && await execute(`
        const editor = document.querySelector(".default_editor.readonly_editor .test-widget-text-editor");
        return !!editor?.getClientRects().length &&
          ![...document.querySelectorAll(".test-autocomplete")].some(el => el.getClientRects().length);
      `).catch(() => false);
      const unsupported = readonlyEditor && !readOnlyMenu;
      console.log(JSON.stringify({version, surface: "web", scope, id: "readonly-context",
        status: unsupported ? "UNSUPPORTED" : readOnlyMenu ? "FAIL" : "UNKNOWN"}));
      if (!unsupported) process.exitCode = 1;
    } finally {
      await driverRequest(driverBase, "DELETE", session).catch(() => {});
      driver.kill("SIGTERM");
    }
  } finally {
    await stopBridge(bridge.child);
  }
}

async function main(): Promise<void> {
  let target: DisposableGrist;
  try {
    target = await openDisposableGrist(
      process.env.GIA_QUALIFICATION_CONTAINER ?? "", process.env.GRIST_COMPAT_VERSION ?? "");
  } catch {
    console.log(JSON.stringify({surface: "web", scope, stage: "disposable_provenance", status: "NOT_TESTED"}));
    process.exitCode = 1;
    return;
  }
  await run(target).catch(() => {
    console.log(JSON.stringify({version: target.version, surface: "web", scope,
      stage: "synthetic_browser_setup", status: "NOT_TESTED"}));
    process.exitCode = 1;
  });
}
await main();
