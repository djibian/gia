import { isDeepStrictEqual } from "node:util";
import { createServer } from "node:http";
import { openDisposableGrist, type DisposableGrist } from "./authorization-qualification.js";
import {
  applyActions, assertThat, callTool, createTestApiKey, gristApi, startBridge, stopBridge,
  driverRequest, startBrowser, navigate, delay
} from "./grist-harness.js";

// Native, disposable browser evidence only; never a production authentication path.
const ownerEmail = "dropdown-owner@getgrist.com";
const viewerEmail = "dropdown-viewer@getgrist.com";
const editorEmail = "dropdown-editor@getgrist.com";
const tableId = "SelectionRows";
const candidatesId = "Candidates";
const markers = ["OPTION_ALPHA", "OPTION_BETA", "OPTION_CONTROL"];
const contexts = ["CONTEXT_ONE", "CONTEXT_TWO"];
const conditionText = "choice.id in $Eligible";
const scope = "native_grid_reference_dropdown";
type Columns = { columns: Array<{ id: string; fields: { colRef: number; widgetOptions?: string } }> };
type MetaRecords = { records: Array<{ id: number; fields: Record<string, unknown> }> };
type Menu = { options: string[]; message: string; rowIds?: number[] };
type NativeIdentity = { fieldId: number; rowId: number; columnId: string; expectedIds: number[] };

// Synthetic keys only: disposable Grist provenance is checked before run().
// Chrome's explicit rejecting proxy blocks all other HTTP(S)/WS(S) origins,
// including the usual implicit loopback bypass. Verify the non-target path
// before enabling the native Authorization header. This is not a production
// browser/authentication implementation.
async function startBearerBrowser(baseUrl: string, key: string): Promise<
  Awaited<ReturnType<typeof startBrowser>> & { closeNetwork: () => void }
> {
  const target = new URL(baseUrl);
  assertThat(target.protocol === "http:" && target.hostname === "127.0.0.1" &&
    !!target.port, "dropdown_bearer_disposable_origin_required");
  let isolationUrl = "";
  let rejected = false;
  const deny = createServer((req, res) => {
    if (req.url === isolationUrl) rejected = true;
    res.writeHead(403);
    res.end();
  });
  deny.on("connect", (_req, socket) => socket.destroy());
  deny.on("upgrade", (_req, socket) => socket.destroy());
  const closeNetwork = () => { deny.closeAllConnections(); deny.close(); };
  let browser: Awaited<ReturnType<typeof startBrowser>> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      deny.once("error", reject);
      deny.listen(0, "127.0.0.1", resolve);
    });
    const address = deny.address();
    assertThat(address && typeof address !== "string", "dropdown_bearer_proxy_missing");
    isolationUrl = "http://127.0.0.1:" + address.port + "/gia-isolation-probe";
    browser = await startBrowser([
      "--proxy-server=http://127.0.0.1:" + address.port,
      "--proxy-bypass-list=<-loopback>;" + target.host,
      "--disable-background-networking", "--disable-quic",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
    ]);
    await navigate(browser.driverBase, browser.sessionId, isolationUrl).catch(() => undefined);
    assertThat(rejected, "dropdown_bearer_non_target_proxy_unconfirmed");
    const cdp = "/session/" + browser.sessionId + "/goog/cdp/execute";
    await driverRequest(browser.driverBase, "POST", cdp, {cmd: "Network.enable", params: {}});
    await driverRequest(browser.driverBase, "POST", cdp, {
      cmd: "Network.setExtraHTTPHeaders", params: {headers: {Authorization: "Bearer " + key}}
    });
    return {...browser, closeNetwork};
  } catch {
    if (browser) {
      await driverRequest(browser.driverBase, "DELETE", "/session/" + browser.sessionId).catch(() => {});
      browser.driver.kill("SIGTERM");
    }
    closeNetwork();
    throw new Error("dropdown_bearer_browser_setup_unconfirmed");
  }
}

async function run({ baseUrl, version }: DisposableGrist): Promise<void> {
  const ownerKey = await createTestApiKey(baseUrl, ownerEmail, "Dropdown Owner");
  const viewerKey = await createTestApiKey(baseUrl, viewerEmail, "Dropdown Viewer");
  const editorKey = await createTestApiKey(baseUrl, editorEmail, "Dropdown Editor");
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
    let {driver, driverBase, sessionId} = await startBrowser();
    let session = "/session/" + sessionId;
    let expectedEmail = ownerEmail;
    let closeNetwork = () => {};
    const closeBrowser = async () => {
      await driverRequest(driverBase, "DELETE", session).catch(() => {});
      driver.kill("SIGTERM");
      closeNetwork();
      closeNetwork = () => {};
    };
    const execute = (script: string, args: unknown[] = []) =>
      driverRequest(driverBase, "POST", session + "/execute/sync", {script, args});
    const login = async (email: string, name: string) => {
      expectedEmail = email;
      const url = new URL("/test/login", baseUrl);
      url.searchParams.set("username", email);
      url.searchParams.set("name", name);
      await navigate(driverBase, sessionId, url.toString());
    };
    const openEditor = async (column: string, context: string) => {
      await navigate(driverBase, sessionId, gridUrl.toString());
      for (let attempt = 0; attempt < 50; attempt++) {
        // Fresh synthetic accounts may see native onboarding or behavioral tips.
        // Close only their known user-facing dismiss controls, using real WebDriver clicks.
        const dismiss = await execute(`
          return [...document.querySelectorAll(".test-onboarding-close, .test-behavioral-prompt-dismiss")]
            .find(el => el.getClientRects().length) ?? null;
        `).catch(() => undefined) as Record<string, unknown> | undefined;
        const dismissId = dismiss?.["element-6066-11e4-a52e-4f735466cecf"];
        if (typeof dismissId === "string") {
          await driverRequest(driverBase, "POST", session + "/element/" + encodeURIComponent(dismissId) + "/click", {})
            .catch(() => undefined);
          await delay(400);
          continue;
        }
        const element = await execute(`
          const path = location.pathname.split("/").map(decodeURIComponent);
          if (location.origin !== arguments[0] || !path.includes(arguments[1]) ||
            path.at(-2) !== "p" || path.at(-1) !== arguments[4] ||
            window.gristDocPageModel?.currentDocId.get() !== arguments[5]) return null;
          const model = window.gristDocPageModel;
          if (model.user.get()?.Email !== arguments[6] ||
            model.isReadonly.get() !== arguments[7]) return null;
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
        `, [gridUrl.origin, routeId, column, context, String(section.fields.parentId), docId, expectedEmail, expectedEmail === viewerEmail]).catch(() => undefined) as
          Record<string, unknown> | undefined;
        const id = element?.["element-6066-11e4-a52e-4f735466cecf"];
        if (typeof id === "string") {
          // Native element click performs scrolling and hit testing. Retry on
          // transient stale elements/overlays instead of treating early DOM as ready.
          try {
            await driverRequest(driverBase, "POST", session + "/element/" + encodeURIComponent(id) + "/click", {});
          } catch {
            if (attempt === 49) {
              const diagnostic = await execute(`
                const cell = arguments[0];
                const rect = cell?.getBoundingClientRect();
                const hit = rect && document.elementFromPoint(
                  (rect.left + rect.right)/2, (rect.top + rect.bottom)/2);
                return {connected: !!cell?.isConnected, hasArea: !!rect && rect.width > 0 && rect.height > 0,
                  hitCell: !!hit && cell.contains(hit), appFocused: document.activeElement?.matches(".copypaste") === true,
                  welcome: !!document.querySelector(".test-onboarding-close"),
                  tip: !!document.querySelector(".test-behavioral-prompt")};
              `, [element]).catch(() => undefined);
              console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_cell_not_interactable", diagnostic}));
            }
            await delay(400);
            continue;
          }
          let selected = false;
          for (let attempt = 0; attempt < 30; attempt++) {
            selected = await execute(`
              const cell = arguments[0];
              return !!cell?.isConnected && !!cell.querySelector(".active_cursor") &&
                document.activeElement?.matches(".copypaste") === true;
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
          contextVisible: root?.innerText.includes(arguments[3]) === true,
          expectedUser: window.gristDocPageModel?.user.get()?.Email === arguments[4],
          expectedReadonly: window.gristDocPageModel?.isReadonly.get() === arguments[5]};
      `, [gridUrl.origin, routeId, String(section.fields.parentId), context, expectedEmail, expectedEmail === viewerEmail]).catch(() => undefined);
      console.log(JSON.stringify({version, surface: "web", scope, stage: "grid_context_unconfirmed", diagnostic}));
      throw new Error("dropdown_grid_context_unconfirmed");
    };
    const observe = async (identity?: NativeIdentity): Promise<Menu | undefined> => {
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
          const labels = [...menu.querySelectorAll("li")].map(el => el.innerText.trim());
          const result = {options: [...labels].sort(),
            message: menu.querySelector(".test-autocomplete-no-items-message")?.innerText.trim() ?? ""};
          const expected = arguments[1];
          if (expected) {
            // Observe the *live* native editor's already-computed autocomplete items,
            // not a re-evaluation of the predicate or an inference from display labels.
            // These private client members are test evidence, not a supported API.
            const model = window.gristDocPageModel;
            const active = model?.gristDoc.get()?.fieldEditorHolder.get()?._editorHolder.get();
            if (model?.currentDocId.get() !== arguments[2] ||
              model?.user.get()?.Email !== arguments[3] || model?.isReadonly.get() !== false ||
              !active?.getDom().contains(input) || active.options?.rowId !== expected.rowId ||
              active.options?.field.id() !== expected.fieldId ||
              active.options?.field.column().colId() !== expected.columnId ||
              active._utils?.refTableId !== arguments[4]) return null;
            const autocomplete = active._autocomplete ?? active._tokenField?.getAutocomplete();
            const items = autocomplete?._allItems;
            if (!Array.isArray(items) || items.length !== labels.length ||
              items.some((item, index) => !Number.isSafeInteger(item.rowId) || item.rowId <= 0 ||
                typeof item.text !== "string" || item.text.trim() !== labels[index])) return null;
            const ids = items.map(item => item.rowId);
            if (new Set(ids).size !== ids.length) return null;
            result.rowIds = ids.sort((a, b) => a - b);
          }
          return result;
        `, [legacy, identity ? {fieldId: identity.fieldId, rowId: identity.rowId,
          columnId: identity.columnId} : null, docId, expectedEmail, candidatesId]).catch(() => undefined) as Menu | undefined;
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
    const qualify = async (id: string, column: string, context: string, expected: string[], error = false,
      identity?: NativeIdentity) => {
      const menu = await (async () => { await openEditor(column, context); return observe(identity); })().catch(() => undefined);
      const matches = menu && isDeepStrictEqual(menu.options, [...expected].sort()) &&
        (error ? menu.message === "Error in dropdown condition" : menu.message === "") &&
        (!identity || isDeepStrictEqual(menu.rowIds, [...identity.expectedIds].sort((a, b) => a - b)));
      const status = !menu ? "UNKNOWN" : matches ? "PASS" : "FAIL";
      console.log(JSON.stringify({version, surface: "web", scope, id, status}));
      if (status !== "PASS") process.exitCode = 1;
    };
    try {
      await login(ownerEmail, "Dropdown Owner");

      // The native GridView frozenMap drives its frozen CSS and width.
      // Observe the actual model, not a local count-only implementation.
      {
        const pageId=Number(section.fields.parentId);
        const frozenFieldsBefore=await readMeta("_grist_Views_section_field");
        const frozenRows=()=>gristApi(baseUrl,ownerKey,docPath+"/tables/"+tableId+"/records");
        const frozenRowsBefore=await frozenRows();
        const patchFrozen=(frozenColumnIds:string[],expectedFrozenColumnIds?:string[],preview?:true)=>callTool(bridge.baseUrl,"grist_change_ui",{
          action:"update_widget",documentId:docId,pageId,widgetId:section.id,...(preview?{preview}:{}),
          update:{gridOptions:{frozenColumnIds,...(expectedFrozenColumnIds!==undefined?{expectedFrozenColumnIds}:{})}}
        }) as Promise<{changed:boolean;persistedFrozenColumnsVerified:boolean;widget:{frozenColumns:unknown}}>;
        const inspectFrozen=async()=>{
          const result=await callTool(bridge.baseUrl,"grist_inspect",{action:"page_widgets",documentId:docId,pageId}) as
            {widgets:Array<{id:number;frozenColumns:unknown}>};
          return result.widgets.find(w=>w.id===section.id)?.frozenColumns;
        };
        const observeFrozen=async(expected:string[])=>{
          await navigate(driverBase,sessionId,gridUrl.toString());
          let stable=0,last:unknown;
          for(let attempt=0;attempt<60;attempt++){
            last=await execute(`
              const path=location.pathname.split("/").map(decodeURIComponent),model=window.gristDocPageModel;
              if(location.origin!==arguments[0]||!path.includes(arguments[1])||
                path.at(-2)!=="p"||path.at(-1)!==String(arguments[2])||
                model?.currentDocId.get()!==arguments[3]||model.user.get()?.Email!==arguments[4]||
                model.isReadonly.get())return null;
              const s=model.gristDoc.get()?.docModel.viewSections.getRowModel(arguments[5]),v=s?.viewInstance();
              if(s?.id()!==arguments[5]||s.parentId()!==arguments[2]||s.parentKey()!=="record"||
                s.table().tableId()!==arguments[6]||!v?.viewPane?.isConnected||!v.viewPane.getClientRects().length||
                typeof v.frozenWidth!=="function"||!v.frozenMap)return null;
              const fields=s.viewFields().all();
              const flags=fields.map((f,i)=>v.frozenMap.at(i)?.());
              if(flags.some(flag=>typeof flag!=="boolean"))return null;
              return {all:fields.map(f=>f.colId()),frozen:fields.filter((f,i)=>flags[i]).map(f=>f.colId()),
                count:s.numFrozen(),positiveWidth:v.frozenWidth()>0};
            `,[gridUrl.origin,routeId,pageId,docId,ownerEmail,section.id,tableId]).catch(()=>undefined);
            stable=isDeepStrictEqual(last,{all:["Context","Eligible","Single","Multiple"],frozen:expected,
              count:expected.length,positiveWidth:expected.length>0})?stable+1:0;
            if(stable>=2){
              console.log(JSON.stringify({version,surface:"web",scope:"native_grid_frozen_prefix",count:expected.length,status:"PASS"}));
              return;
            }
            await delay(250);
          }
          console.log(JSON.stringify({version,surface:"web",scope:"native_grid_frozen_prefix",count:expected.length,status:last?"FAIL":"UNKNOWN",observed:last}));
          throw Error("native_grid_frozen_prefix_mismatch");
        };
        const beforeGuard=await readMeta("_grist_Views_section");
        const rejected=await patchFrozen(["Context","Eligible"],["Context"]).then(()=>false,()=>true);
        assertThat(rejected&&isDeepStrictEqual(await readMeta("_grist_Views_section"),beforeGuard),"native_frozen_guard_conflict");
        const preview=await patchFrozen(["Context","Eligible"],[],true) as unknown as {preview:boolean;pendingNativeDispatch:boolean};
        assertThat(preview.preview&&preview.pendingNativeDispatch&&isDeepStrictEqual(await readMeta("_grist_Views_section"),beforeGuard),"native_frozen_guard_preview");
        const initial=await patchFrozen(["Context","Eligible"],[]);
        assertThat(initial.changed&&initial.persistedFrozenColumnsVerified&&
          isDeepStrictEqual(initial.widget.frozenColumns,{status:"observed",columnIds:["Context","Eligible"],clamped:false})&&
          isDeepStrictEqual(await inspectFrozen(),initial.widget.frozenColumns),"native_frozen_persistence_wrong");
        const replay=await patchFrozen(["Context","Eligible"],[]);
        assertThat(!replay.changed&&replay.persistedFrozenColumnsVerified,"native_frozen_replay_wrong");
        await observeFrozen(["Context","Eligible"]);
        const clear=await patchFrozen([],["Context","Eligible"]);
        assertThat(clear.changed&&clear.persistedFrozenColumnsVerified&&
          isDeepStrictEqual(await inspectFrozen(),{status:"observed",columnIds:[],clamped:false}),"native_frozen_clear_wrong");
        await observeFrozen([]);
        // Observe native configuration, class binding and CSS variable on the
        // same grid; no pixel-height approximation or production browser.
        const heights=[{mode:"auto"},{mode:"limited",lines:3},{mode:"uniform",lines:3},{mode:"auto"}] as const;
        for(let i=1;i<heights.length;i++){
          const rowHeight=heights[i]!,expectedRowHeight=heights[i-1]!;
          const request={action:"update_widget",documentId:docId,pageId,widgetId:section.id,
            update:{gridOptions:{rowHeight,expectedRowHeight}}};
          const beforeHeight=await readMeta("_grist_Views_section");
          const rejected=await callTool(bridge.baseUrl,"grist_change_ui",{
            ...request,update:{gridOptions:{rowHeight,expectedRowHeight:{mode:"uniform",lines:99}}}
          }).then(()=>false,()=>true);
          assertThat(rejected&&isDeepStrictEqual(await readMeta("_grist_Views_section"),beforeHeight),"native_row_height_guard_conflict");
          const preview=await callTool(bridge.baseUrl,"grist_change_ui",{...request,preview:true}) as {preview:boolean;pendingNativeDispatch:boolean};
          assertThat(preview.preview&&preview.pendingNativeDispatch&&isDeepStrictEqual(await readMeta("_grist_Views_section"),beforeHeight),"native_row_height_guard_preview");
          const result=await callTool(bridge.baseUrl,"grist_change_ui",request) as {changed:boolean;persistedRowHeightVerified:boolean;widget:{gridRowHeight:unknown}};
          const afterHeight=await readMeta("_grist_Views_section");
          const replay=await callTool(bridge.baseUrl,"grist_change_ui",request) as {changed:boolean;persistedRowHeightVerified:boolean};
          assertThat(!replay.changed&&replay.persistedRowHeightVerified&&isDeepStrictEqual(await readMeta("_grist_Views_section"),afterHeight),"native_row_height_guard_replay");
          const expected={status:"observed",...rowHeight};
          assertThat(result.changed&&result.persistedRowHeightVerified&&
            isDeepStrictEqual(result.widget.gridRowHeight,expected),"native_row_height_persistence_wrong");
          const inspected=await callTool(bridge.baseUrl,"grist_inspect",{action:"page_widgets",documentId:docId,pageId}) as
            {widgets:Array<{id:number;gridRowHeight:unknown}>};
          assertThat(isDeepStrictEqual(inspected.widgets.find(w=>w.id===section.id)?.gridRowHeight,expected),
            "native_row_height_inspection_wrong");
          await navigate(driverBase,sessionId,gridUrl.toString());
          let stable=0,last:unknown;
          for(let attempt=0;attempt<60;attempt++){
            last=await execute(`
              const path=location.pathname.split("/").map(decodeURIComponent),model=window.gristDocPageModel;
              if(location.origin!==arguments[0]||!path.includes(arguments[1])||
                path.at(-2)!=="p"||path.at(-1)!==String(arguments[2])||
                model?.currentDocId.get()!==arguments[3]||model.user.get()?.Email!==arguments[4]||
                model.isReadonly.get())return null;
              const s=model.gristDoc.get()?.docModel.viewSections.getRowModel(arguments[5]),v=s?.viewInstance();
              if(s?.id()!==arguments[5]||s.parentId()!==arguments[2]||s.parentKey()!=="record"||
                s.table().tableId()!==arguments[6]||!v?.viewPane?.isConnected)return null;
              const pane=v.viewPane.matches(".gridview_data_pane")?v.viewPane:v.viewPane.querySelector(".gridview_data_pane");
              if(!pane?.getClientRects().length)return null;
              return {lines:s.rowHeight.get(),uniform:s.rowHeightUniform.get(),
                limitedClass:pane.classList.contains("row_height_set"),
                uniformClass:pane.classList.contains("row_height_uniform"),
                cssLines:pane.style.getPropertyValue("--row-height-lines")};
            `,[gridUrl.origin,routeId,pageId,docId,ownerEmail,section.id,tableId]).catch(()=>undefined);
            const lines=rowHeight.mode==="auto"?0:rowHeight.lines,uniform=rowHeight.mode==="uniform";
            stable=isDeepStrictEqual(last,{lines,uniform,limitedClass:lines>0,uniformClass:uniform,cssLines:String(lines)})?stable+1:0;
            if(stable>=2)break;
            await delay(250);
          }
          console.log(JSON.stringify({version,surface:"web",scope:"native_grid_row_height",mode:rowHeight.mode,
            status:stable>=2?"PASS":last?"FAIL":"UNKNOWN",...(stable<2?{observed:last}:{})}));
          assertThat(stable>=2,"native_grid_row_height_mismatch");
        }
        assertThat(isDeepStrictEqual(await readMeta("_grist_Views_section_field"),frozenFieldsBefore)&&
          isDeepStrictEqual(await frozenRows(),frozenRowsBefore),"native_frozen_changed_fields_or_rows");
      }

      // Reuse the same disposable grid, authenticated browser and bridge for a
      // separate native base-presentation oracle. Only two synthetic cells and
      // their header are observed; no production browser channel is introduced.
      const appearanceTarget={documentId:docId,tableId,columnId:"Context"};
      const fieldTarget={...appearanceTarget,widgetId:section.id};
      const patchAppearance=(target:typeof appearanceTarget,update:Record<string,unknown>)=>
        callTool(bridge.baseUrl,"grist_change_structure",{...target,action:"patch_appearance_options",update});
      const setSource=(change:Record<string,unknown>,preview?:true)=>callTool(bridge.baseUrl,"grist_change_structure",{
        ...fieldTarget,action:"set_field_presentation_source",change,...(preview?{preview}:{})});
      const readOwnershipPreviewState=()=>Promise.all(
        ["_grist_Tables_column","_grist_Views_section","_grist_Views_section_field"].map(readMeta));
      const previewSource=async(change:Record<string,unknown>,pendingChange:boolean)=>{
        const before=await readOwnershipPreviewState();
        const result=await setSource(change,true);
        assertThat(isDeepStrictEqual(result,{...fieldTarget,source:change.source,preview:true,pendingChange})&&
          isDeepStrictEqual(await readOwnershipPreviewState(),before),"native_ownership_preview_changed_state");
      };
      const rule=(patch:Record<string,unknown>)=>callTool(bridge.baseUrl,"grist_change_structure",{
        ...appearanceTarget,action:"patch_style_rules",patch});
      const readAppearanceRows=()=>gristApi(baseUrl,ownerKey,docPath+"/tables/"+tableId+"/records");
      const appearanceRowsBefore=await readAppearanceRows();
      const baseAppearance={textColor:"#123456",fillColor:"#ABCDEF",fontBold:true,headerTextColor:"#102030",
        headerFillColor:"#304050",headerFontItalic:true,alignment:"center",wrap:true};
      const cssExpected={color:"rgb(18, 52, 86)",background:"rgb(171, 205, 239)",bold:true,align:"center",wrap:true};
      const headerExpected={color:"rgb(16, 32, 48)",background:"rgb(48, 64, 80)",italic:true};
      const observeAppearance=async(id:string,expected:unknown)=>{
        await navigate(driverBase,sessionId,gridUrl.toString());
        let last:unknown;
        for(let attempt=0;attempt<50;attempt++){
          last=await execute(`
            const path=location.pathname.split("/").map(decodeURIComponent);
            const model=window.gristDocPageModel;
            if(location.origin!==arguments[0]||!path.includes(arguments[1])||
              path.at(-2)!=="p"||path.at(-1)!==arguments[2]||
              model?.currentDocId.get()!==arguments[3]||model.user.get()?.Email!==arguments[4]||
              model.isReadonly.get())return null;
            const root=document.querySelector(".active_section");
            if(!root)return null;
            const header=[...root.querySelectorAll(".column_name")].find(el=>
              el.querySelector(".test-column-title-text")?.textContent?.trim()==="Context"||el.innerText.trim()==="Context");
            if(!header||!header.getClientRects().length)return null;
            const index=[...header.parentElement.children].indexOf(header);
            const headerCss=getComputedStyle(header);
            const rows=arguments[5].map(marker=>{
              const cells=row=>[...row.querySelectorAll(".record:not(.column_names) .field")];
              const row=[...root.querySelectorAll(".gridview_row")].find(row=>cells(row)[index]?.innerText.trim()===marker);
              const cell=row&&cells(row)[index],clip=cell?.querySelector(".field_clip");
              if(!clip||!clip.getClientRects().length)return null;
              const css=getComputedStyle(clip),cellCss=getComputedStyle(cell);
              return {color:css.color,background:cellCss.backgroundColor,bold:Number(css.fontWeight)>=600,
                align:css.textAlign,wrap:css.whiteSpace==="pre-wrap"};
            });
            if(rows.some(row=>!row))return null;
            return {header:{color:headerCss.color,background:headerCss.backgroundColor,italic:headerCss.fontStyle==="italic"},rows};
          `,[gridUrl.origin,routeId,String(section.fields.parentId),docId,ownerEmail,contexts]).catch(()=>undefined);
          if(isDeepStrictEqual(last,expected)){
            console.log(JSON.stringify({version,surface:"web",scope:"native_base_appearance",id,status:"PASS"}));
            return;
          }
          await delay(250);
        }
        console.log(JSON.stringify({version,surface:"web",scope:"native_base_appearance",id,
          status:last?"FAIL":"UNKNOWN",observed:last}));
        throw new Error("native_base_appearance_css_mismatch");
      };
      await patchAppearance(appearanceTarget,baseAppearance);
      await observeAppearance("common",{header:headerExpected,rows:[cssExpected,cssExpected]});
      const conditionFormula='$Context == "CONTEXT_ONE"';
      await rule({kind:"append",conditionFormula,style:{textColor:"#654321",fillColor:"#FEDCBA",fontBold:false}});
      // Native FieldBuilder.buildFontOptions uses logical OR with the base
      // flag: a false conditional flag does not cancel an already-bold base.
      const conditionalCss={...cssExpected,color:"rgb(101, 67, 33)",background:"rgb(254, 220, 186)"};
      await observeAppearance("conditional_precedence",{header:headerExpected,rows:[conditionalCss,cssExpected]});
      await previewSource({source:"field",confirmExcludeInheritedRules:true},true);
      await setSource({source:"field",confirmExcludeInheritedRules:true});
      await previewSource({source:"field",confirmExcludeInheritedRules:true},false);
      await patchAppearance(fieldTarget,{textColor:"#203040",fillColor:"#DDEEFF",fontBold:false,alignment:"right",wrap:false});
      const localCss={color:"rgb(32, 48, 64)",background:"rgb(221, 238, 255)",bold:false,align:"right",wrap:false};
      await observeAppearance("independent_local",{header:headerExpected,rows:[localCss,localCss]});
      await previewSource({source:"column",confirmDiscardLocal:true},true);
      await setSource({source:"column",confirmDiscardLocal:true});
      await previewSource({source:"column",confirmDiscardLocal:true},false);
      await observeAppearance("restored_common",{header:headerExpected,rows:[conditionalCss,cssExpected]});
      await rule({kind:"remove",conditionFormula,confirmRemoveRule:true});
      await patchAppearance(appearanceTarget,Object.fromEntries(Object.keys(baseAppearance).map(key=>[key,null])));
      assertThat(isDeepStrictEqual(await readAppearanceRows(),appearanceRowsBefore),"native_appearance_changed_records");

      // Actual Plotly traces in the native disposable Grist chart view.
      // No reconstruction of grouping, row filtering or plotted values in Gia.
      const chartTable="NativeChartRows";
      await applyActions(baseUrl,ownerKey,docId,[
        ["AddTable",chartTable,[{id:"Label",type:"Text"},{id:"Group",type:"Text"},
          {id:"Value",type:"Numeric"},{id:"Second",type:"Int"}]],
        ["AddRecord",chartTable,1,{Label:"A",Group:"One",Value:10,Second:100}],
        ["AddRecord",chartTable,2,{Label:"B",Group:"Two",Value:20,Second:200}],
        ["AddRecord",chartTable,3,{Label:"C",Group:"One",Value:30,Second:300}]
      ]);
      const chartPage=await callTool(bridge.baseUrl,"grist_add_ui",{action:"create_page",documentId:docId,
        tableId:chartTable,name:"Native chart qualification"}) as {page:{id:number}};
      const chartPageId=chartPage.page.id;
      const chartWidget=await callTool(bridge.baseUrl,"grist_add_ui",{action:"add_widget",documentId:docId,
        tableId:chartTable,pageId:chartPageId,type:"chart"}) as {widget:{id:number}};
      const chartWidgetId=chartWidget.widget.id;
      assertThat(Number.isSafeInteger(chartPageId)&&Number.isSafeInteger(chartWidgetId),"native_chart_fixture_identity_missing");
      const chartUrl=new URL("/o/"+encodeURIComponent(org.domain||"docs")+"/doc/"+encodeURIComponent(docId)+"/p/"+chartPageId,baseUrl);
      const chartPatch=(update:Record<string,unknown>)=>callTool(bridge.baseUrl,"grist_change_ui",{
        action:"update_widget",documentId:docId,pageId:chartPageId,widgetId:chartWidgetId,update});
      const chartRows=()=>gristApi(baseUrl,ownerKey,docPath+"/tables/"+chartTable+"/records");
      const chartBefore=await chartRows();
      const observeChart=async(id:string,chartType:string,expected:unknown,appearance=false)=>{
        await navigate(driverBase,sessionId,chartUrl.toString());
        let last:unknown;
        for(let attempt=0;attempt<80;attempt++){
          last=await execute(`
            const path=location.pathname.split("/").map(decodeURIComponent),model=window.gristDocPageModel;
            if(location.origin!==arguments[0]||!path.includes(arguments[1])||
              path.at(-2)!=="p"||path.at(-1)!==String(arguments[2])||
              model?.currentDocId.get()!==arguments[3]||model.user.get()?.Email!==arguments[4]||
              model.isReadonly.get())return null;
            const section=model.gristDoc.get()?.docModel.viewSections.getRowModel(arguments[5]);
            if(section?.id()!==arguments[5]||section.parentId()!==arguments[2]||
              section.table().tableId()!==arguments[6]||section.parentKey()!=="chart"||
              section.chartTypeDef()!==arguments[7])return null;
            const plot=section.viewInstance()?.viewPane;
            if(!plot?.isConnected||!plot.getClientRects().length||
              !plot.classList.contains("js-plotly-plot")||!plot.querySelector(".main-svg")||
              !Array.isArray(plot.data)||!Array.isArray(plot._fullData)||
              plot.data.length!==plot._fullData.length||
              plot._fullData.some(trace=>trace.visible===false||trace.visible==="legendonly"))return null;
            if(arguments[8]){
              const traces=plot.data.map(trace=>({name:trace.name,type:trace.type,
                ...(arguments[7]==="donut"?{hole:trace.hole}:arguments[7]==="line"?
                  {mode:trace.mode,connectgaps:trace.connectgaps,stackgroup:trace.stackgroup}:
                  {orientation:trace.orientation,x:Array.from(trace.x??[]),y:Array.from(trace.y??[])})}));
              const layout=plot._fullLayout;
              if(!layout)return null;
              if(arguments[7]==="donut")return {traces,annotations:(layout.annotations??[]).map(a=>({text:a.text,size:a.font?.size}))};
              if(arguments[7]==="line")return {traces};
              return {traces,barmode:layout.barmode,yType:layout.yaxis?.type,
                reversed:layout.yaxis?.range?.[0]>layout.yaxis?.range?.[1]};
            }
            return plot.data.map(trace=>{
              if(arguments[7]==="pie"||arguments[7]==="donut"){
                return {name:trace.name,type:trace.type,points:Array.from(trace.labels??[]).map((x,i)=>[x,trace.values?.[i]])
                  .sort((a,b)=>String(a[0]).localeCompare(String(b[0]))),
                  ...(arguments[7]==="donut"?{hole:trace.hole}:{})};
              }
              return {name:trace.name,type:trace.type,
                points:Array.from(trace.x??[]).map((x,i)=>arguments[7]==="scatter"?[x,trace.y?.[i],trace.text?.[i]]:[x,trace.y?.[i]])
                  .sort((a,b)=>String(a[0]).localeCompare(String(b[0]))),
                ...(arguments[7]==="area"?{fill:trace.fill,shape:trace.line?.shape}:{}),
                ...(arguments[7]==="scatter"?{mode:trace.mode}:{})};
            });
          `,[chartUrl.origin,routeId,chartPageId,docId,ownerEmail,chartWidgetId,chartTable,chartType,appearance]).catch(()=>undefined);
          if(isDeepStrictEqual(last,expected)){
            console.log(JSON.stringify({version,surface:"web",scope:appearance?"native_chart_appearance":"native_chart_roles",id,status:"PASS"}));
            return;
          }
          await delay(250);
        }
        console.log(JSON.stringify({version,surface:"web",scope:appearance?"native_chart_appearance":"native_chart_roles",id,status:last?"FAIL":"UNKNOWN",observed:last}));
        throw new Error("native_chart_trace_mismatch");
      };
      await chartPatch({chartType:"bar"});
      await chartPatch({chartConfig:{xColumnId:"Label",seriesColumnIds:["Value"],splitColumnId:"Group"}});
      await observeChart("split_bar","bar",[
        {name:"One",type:"bar",points:[["A",10],["C",30]]},
        {name:"Two",type:"bar",points:[["B",20]]}
      ]);
      const chartConfig={xColumnId:"Label",seriesColumnIds:["Second","Value"]};
      await chartPatch({chartConfig});
      const traces=(type:string)=>[
        {name:"Second",type,points:[["A",100],["B",200],["C",300]]},
        {name:"Value",type,points:[["A",10],["B",20],["C",30]]}
      ];
      await observeChart("ordered_bar_series","bar",traces("bar"));
      await chartPatch({chartType:"line"});
      await chartPatch({chartConfig});
      await observeChart("ordered_line_series","line",traces("scatter"));
      await chartPatch({chartType:"area"});
      await chartPatch({chartConfig});
      await observeChart("ordered_area_series","area",traces("scatter").map(trace=>({...trace,fill:"tozeroy",shape:"spline"})));
      await chartPatch({chartType:"scatter"});
      await chartPatch({chartConfig:{labelColumnId:"Label",xColumnId:"Value",seriesColumnIds:["Second"]}});
      await observeChart("labelled_scatter","scatter",[{name:"Second",type:"scatter",mode:"text+markers",points:[[10,100,"A"],[20,200,"B"],[30,300,"C"]]}]);
      await chartPatch({chartType:"pie"});
      await chartPatch({chartConfig:{xColumnId:"Label",seriesColumnIds:["Value"]}});
      await observeChart("weighted_pie","pie",[{name:"Value",type:"pie",points:[["A",10],["B",20],["C",30]]}]);
      await chartPatch({chartType:"donut"});
      await chartPatch({chartConfig:{xColumnId:"Group",seriesColumnIds:[]}});
      await observeChart("count_donut","donut",[{name:"Count",type:"pie",hole:0.75,points:[["One",1],["One",1],["Two",1]]}]);
      await chartPatch({chartAppearance:{donutHoleSize:0.4,showTotal:true,textSize:24}});
      await observeChart("donut_total","donut",{traces:[{name:"Count",type:"pie",hole:0.4}],annotations:[{text:"3",size:24}]},true);
      await chartPatch({chartAppearance:{showTotal:false,donutHoleSize:null,textSize:null}});
      await observeChart("donut_clear","donut",{traces:[{name:"Count",type:"pie",hole:0.75}],annotations:[]},true);
      await chartPatch({chartType:"bar"});
      await chartPatch({chartConfig});
      await chartPatch({chartAppearance:{orientation:"h",stacked:true}});
      await observeChart("horizontal_stacked_bar","bar",{traces:[
        {name:"Second",type:"bar",orientation:"h",x:[100,200,300],y:["A","B","C"]},
        {name:"Value",type:"bar",orientation:"h",x:[10,20,30],y:["A","B","C"]}
      ],barmode:"relative",yType:"category",reversed:false},true);
      await chartPatch({chartAppearance:{orientation:"v",stacked:false,logYAxis:true,invertYAxis:true}});
      await observeChart("log_reversed_bar","bar",{traces:[
        {name:"Second",type:"bar",orientation:"v",x:["A","B","C"],y:[100,200,300]},
        {name:"Value",type:"bar",orientation:"v",x:["A","B","C"],y:[10,20,30]}
      ],barmode:"group",yType:"log",reversed:true},true);
      await chartPatch({chartAppearance:{logYAxis:null,invertYAxis:null,orientation:null}});
      await chartPatch({chartType:"line"});
      await chartPatch({chartAppearance:{stacked:true,lineMarkers:true,lineConnectGaps:true}});
      await observeChart("line_display","line",{traces:[
        {name:"Second",type:"scatter",mode:"lines+markers",connectgaps:true,stackgroup:"A"},
        {name:"Value",type:"scatter",mode:"lines+markers",connectgaps:true,stackgroup:"A"}
      ]},true);
      assertThat(isDeepStrictEqual(await chartRows(),chartBefore),"native_chart_roles_changed_records");

      // Exercise the real native cursor and detail grid's rendered-row model.
      // No DOM hit-testing dependency and no local grouping predicate.
      const drillTable="NativeDrillRows";
      const drillPeople="NativeDrillPeople";
      await applyActions(baseUrl,ownerKey,docId,[
        ["AddTable",drillPeople,[{id:"Name",type:"Text"}]],
        ["AddRecord",drillPeople,1,{Name:"Alice"}],
        ["AddRecord",drillPeople,2,{Name:"Bob"}],
        ["AddTable",drillTable,[{id:"Region",type:"Text"},{id:"State",type:"Text"},{id:"Label",type:"Text"},
          {id:"Tags",type:"ChoiceList"},{id:"Assignees",type:"RefList:"+drillPeople},{id:"Owner",type:"Ref:"+drillPeople}]],
        ["AddRecord",drillTable,1,{Region:"West",State:"Open",Label:"A",Tags:["L","A","B"],Assignees:["L",1,2],Owner:1}],
        ["AddRecord",drillTable,2,{Region:"West",State:"Open",Label:"B",Tags:["L","A"],Assignees:["L",1],Owner:1}],
        ["AddRecord",drillTable,3,{Region:"West",State:"Closed",Label:"C",Tags:["L","B"],Assignees:["L",2],Owner:2}],
        ["AddRecord",drillTable,4,{Region:"East",State:"Open",Label:"D",Tags:null,Assignees:null,Owner:0}]
      ]);
      for(const fixture of [
        {key:"State",groups:[["West","Open",[1,2]],["West","Closed",[3]],["East","Open",[4]]]},
        {key:"Tags",groups:[["West","A",[1,2]],["West","B",[1,3]],["East","",[4]]]},
        {key:"Assignees",groups:[["West",1,[1,2]],["West",2,[1,3]],["East",0,[4]]]},
        {key:"Owner",groups:[["West",1,[1,2]],["West",2,[3]],["East",0,[4]]]}
      ] as const){
      const drillPage=(await callTool(bridge.baseUrl,"grist_add_ui",{
        action:"ensure_page",documentId:docId,tableId:drillTable,name:"Native drill-down "+fixture.key
      }) as {page:{id:number}}).page.id;
      const addDrillWidget=async(groupByColumnIds?:string[])=>await callTool(bridge.baseUrl,"grist_add_ui",{
        action:"ensure_widget",documentId:docId,pageId:drillPage,tableId:drillTable,type:"record",
        ...(groupByColumnIds===undefined?{}:{groupByColumnIds})
      }) as {widget:{id:number};summary?:{summaryTableId:string}};
      const drillDetail=(await addDrillWidget()).widget.id,drillSummary=await addDrillWidget(["Region",fixture.key]);
      const drillSource=drillSummary.widget.id,summaryTable=drillSummary.summary?.summaryTableId;
      assertThat(Number.isSafeInteger(drillPage)&&Number.isSafeInteger(drillDetail)&&
        Number.isSafeInteger(drillSource)&&drillDetail!==drillSource&&typeof summaryTable==="string",
        "native_drill_identity_missing");
      const options=await callTool(bridge.baseUrl,"grist_inspect",{
        action:"page_widgets",documentId:docId,pageId:drillPage
      }) as {widgets:Array<{id:number;directSelectByOptions:Array<{sourceWidgetId:number}>}>};
      assertThat(options.widgets.find(w=>w.id===drillDetail)?.directSelectByOptions.some(w=>w.sourceWidgetId===drillSource),
        "native_drill_option_missing_"+fixture.key);
      const drillRows=()=>gristApi(baseUrl,ownerKey,docPath+"/tables/"+drillTable+"/records");
      const drillBefore=await drillRows();
      const groups=(await gristApi(baseUrl,ownerKey,docPath+"/tables/"+encodeURIComponent(summaryTable)+"/records") as MetaRecords).records;
      const selectGroupId=(region:string,value:string|number)=>{
        const matches=groups.filter(row=>row.fields.Region===region&&row.fields[fixture.key]===value);
        assertThat(matches.length===1&&Number.isSafeInteger(matches[0]?.id),"native_drill_group_missing");
        return matches[0]!.id;
      };
      const linkDrill=(selectBy:{sourceWidgetId:number}|null,widgetId=drillDetail)=>callTool(bridge.baseUrl,"grist_change_ui",{
        action:"update_widget",documentId:docId,pageId:drillPage,widgetId,update:{selectBy}
      });
      const drillUrl=new URL("/o/"+encodeURIComponent(org.domain||"docs")+"/doc/"+encodeURIComponent(docId)+"/p/"+drillPage,baseUrl);
      // Leave the previous GristDoc before clearing its one saved cursor key.
      // The inert same-origin API response cannot write a cursor on unload.
      // Do not change any document, section, filter or native application code.
      const ownerProfile=await gristApi(baseUrl,ownerKey,"/api/profile/user") as {id?:number;email?:string};
      assertThat(Number.isSafeInteger(ownerProfile.id)&&ownerProfile.email===ownerEmail,
        "native_drill_cursor_profile_unconfirmed");
      const cursorKey="grist-last-position-"+docId+ownerProfile.id;
      const neutralUrl=new URL("/api/profile/user",baseUrl);
      const navigateDrill=async()=>{
        await navigate(driverBase,sessionId,neutralUrl.toString());
        const isolated=await execute(`
          if(location.origin!==arguments[0]||location.pathname!=="/api/profile/user"||
            window.gristDocPageModel)return null;
          const profile=JSON.parse(document.querySelector("pre")?.textContent??document.body.innerText);
          if(profile.id!==arguments[1]||profile.email!==arguments[2])return null;
          // These are the two supported persistent storage backends. No other keys
          // are touched, and the previous document is already gone.
          const stores=[localStorage,sessionStorage];
          const saved=stores.map(store=>store.getItem(arguments[3]));
          const hadSavedPosition=saved.some(value=>value!==null);
          // CursorMonitor ignores another page's position. Distinguish the
          // input which could actually restore on this navigation.
          const hadSamePagePosition=saved.some(value=>{
            if(value===null)return false;
            try{return JSON.parse(value)?.position?.viewId===arguments[4];}
            catch{return false;}
          });
          for(const store of stores)store.removeItem(arguments[3]);
          return {hadSavedPosition,hadSamePagePosition,cleared:stores.every(store=>store.getItem(arguments[3])===null)};
        `,[neutralUrl.origin,ownerProfile.id,ownerEmail,cursorKey,drillPage]) as
          {hadSavedPosition:boolean;hadSamePagePosition:boolean;cleared:boolean}|null;
        assertThat(isolated?.cleared===true,"native_drill_saved_cursor_isolation_unconfirmed");
        console.log(JSON.stringify({version,surface:"web",scope:"native_drill_cursor_isolation",
          groupKey:fixture.key,hadSavedPosition:isolated.hadSavedPosition,
          hadSamePagePosition:isolated.hadSamePagePosition,status:"PASS"}));
        await navigate(driverBase,sessionId,drillUrl.toString());
      };
      const ordinaryDrillArgs=[drillUrl.origin,routeId,drillPage,docId,ownerEmail,drillSource,drillDetail,summaryTable,drillTable];
      let drillArgs=ordinaryDrillArgs;
      let drillTarget="ordinary";
      const nativeDrillViews=`
        const path=location.pathname.split("/").map(decodeURIComponent),model=window.gristDocPageModel;
        if(location.origin!==arguments[0]||!path.includes(arguments[1])||
          path.at(-2)!=="p"||path.at(-1)!==String(arguments[2])||
          model?.currentDocId.get()!==arguments[3]||model.user.get()?.Email!==arguments[4]||
          model.isReadonly.get())return null;
        const sections=model.gristDoc.get()?.docModel.viewSections;
        const grid=(id,table)=>{
          const s=sections?.getRowModel(id),v=s?.viewInstance();
          return s?.id()===id&&s.parentId()===arguments[2]&&s.parentKey()==="record"&&
            s.table().tableId()===table&&v?.viewPane?.isConnected&&v.viewPane.getClientRects().length&&
            Number.isSafeInteger(v.viewData?.peekLength)?v:null;
        };
        const src=grid(arguments[5],arguments[7]),dst=grid(arguments[6],arguments[8]);
        if(!src||!dst)return null;
        // BaseView.onTableLoaded applies its pending cursor before clearing
        // _isLoading, then makes the native cursor live. These source-backed
        // readiness fields exist on all five supported versions.
        if(typeof src._isLoading!=="function"||typeof dst._isLoading!=="function"||
          src._isLoading()||dst._isLoading()||
          src._pendingCursorPos!==null||dst._pendingCursorPos!==null)return null;
      `;
      const observeDrill=async(selected:number|null,expected:number[])=>{
        let stable=0,last:unknown;
        for(let attempt=0;attempt<80;attempt++){
          last=await execute(nativeDrillViews+`
            const ids=Array.from({length:dst.viewData.peekLength},(_,i)=>dst.viewData.getRowId(i)).filter(id=>id!=="new");
            if(ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length)return null;
            return {selected:arguments[9]===null?null:src.cursor.getCursorPos().rowId,active:arguments[9]===null?null:src.viewSection.activeRowId(),ids:ids.sort((a,b)=>a-b)};
          `,[...drillArgs,selected]).catch(()=>undefined);
          stable=isDeepStrictEqual(last,{selected,active:selected,ids:expected})?stable+1:0;
          if(stable>=2){
            console.log(JSON.stringify({version,surface:"web",scope:"native_summary_drill_down",groupKey:fixture.key,target:drillTarget,selected,status:"PASS"}));
            return;
          }
          await delay(250);
        }
        console.log(JSON.stringify({version,surface:"web",scope:"native_summary_drill_down",groupKey:fixture.key,target:drillTarget,selected,status:last?"FAIL":"UNKNOWN",observed:last}));
        throw Error("native_drill_rows_mismatch");
      };
      const selectDrill=async(id:number,expected:number[])=>{
        let last:unknown;
        for(let attempt=0;attempt<60;attempt++){
          last=await execute(nativeDrillViews+`
            const index=src.viewData.getRowIndex(arguments[9]);
            if(!Number.isSafeInteger(index)||index<0||src.viewData.getRowId(index)!==arguments[9])
              return {ready:false,reason:"source_row_missing"};
            // Cursor.setCursorPos is Grist's actual selection mechanism.
            // It updates activeRowId and its native linking observers.
            const accepted=src.cursor.setCursorPos({rowId:arguments[9],fieldIndex:0});
            return {accepted,selected:src.cursor.getCursorPos().rowId,active:src.viewSection.activeRowId()};
          `,[...drillArgs,id]); // A lost response may follow a real cursor mutation: never retry it.
          if(isDeepStrictEqual(last,{accepted:true,selected:id,active:id})){
            await observeDrill(id,expected);
            return;
          }
          // Only explicit pre-dispatch non-readiness permits polling again.
          // Cursor.setCursorPos may update row/field state and edit sequence
          // even when it returns false; never reselect after any invocation.
          if(last!==null&&!isDeepStrictEqual(last,{ready:false,reason:"source_row_missing"})){
            console.log(JSON.stringify({version,surface:"web",scope:"native_summary_drill_down",
              groupKey:fixture.key,target:drillTarget,selected:id,status:"FAIL",
              stage:"native_cursor_dispatch_mismatch",observed:last}));
            throw Error("native_drill_cursor_dispatch_mismatch");
          }
          await delay(250);
        }
        console.log(JSON.stringify({version,surface:"web",scope:"native_summary_drill_down",
          selected:id,status:"UNKNOWN",stage:"native_cursor_unconfirmed",observed:last}));
        throw Error("native_drill_selection_unconfirmed");
      };
      await linkDrill({sourceWidgetId:drillSource});
      await navigateDrill();
      for(const [region,value,expected] of fixture.groups)
        await selectDrill(selectGroupId(region,value),[...expected]);
      await linkDrill(null);
      await navigateDrill();
      await observeDrill(null,[1,2,3,4]);
      assertThat(isDeepStrictEqual(await drillRows(),drillBefore),"native_drill_changed_source_records");

      // Same native cursor/row oracle for a strictly finer summary.
      const coarse=await addDrillWidget([fixture.key]),coarseTable=coarse.summary?.summaryTableId;
      assertThat(typeof coarseTable==="string"&&coarse.widget.id!==drillSource,"native_drill_coarse_identity_missing");
      const levels=await callTool(bridge.baseUrl,"grist_inspect",{
        action:"page_widgets",documentId:docId,pageId:drillPage
      }) as typeof options;
      assertThat(levels.widgets.find(w=>w.id===drillSource)?.directSelectByOptions.some(w=>w.sourceWidgetId===coarse.widget.id)&&
        !levels.widgets.find(w=>w.id===coarse.widget.id)?.directSelectByOptions.some(w=>w.sourceWidgetId===drillSource),
        "native_drill_level_options_mismatch");
      const coarseRows=(await gristApi(baseUrl,ownerKey,docPath+"/tables/"+encodeURIComponent(coarseTable)+"/records") as MetaRecords).records;
      const allFineIds=fixture.groups.map(([region,value])=>selectGroupId(region,value)).sort((a,b)=>a-b);
      // Expected groups come only from the explicit synthetic fixture, not from a filtering implementation.
      const expectedByKey=new Map<string|number,number[]>();
      for(const [region,value] of fixture.groups){
        const ids=expectedByKey.get(value)??[];
        ids.push(selectGroupId(region,value));
        expectedByKey.set(value,ids);
      }
      drillArgs=[drillUrl.origin,routeId,drillPage,docId,ownerEmail,coarse.widget.id,drillSource,coarseTable,summaryTable];
      drillTarget="summary";
      await linkDrill({sourceWidgetId:coarse.widget.id},drillSource);
      await navigateDrill();
      for(const [value,expected] of expectedByKey){
        const matches=coarseRows.filter(row=>row.fields[fixture.key]===value);
        assertThat(matches.length===1,"native_drill_coarse_group_missing");
        await selectDrill(matches[0]!.id,expected.sort((a,b)=>a-b));
      }
      if(fixture.key==="State"){
        // Compose both native links, retaining the upper selection while moving
        // the cursor in the finer summary. No reconstruction of a filter.
        const levelArgs=drillArgs;
        await linkDrill({sourceWidgetId:drillSource});
        await navigateDrill();
        const open=coarseRows.find(row=>row.fields.State==="Open");
        assertThat(open&&expectedByKey.has("Open"),"native_drill_chain_group_missing");
        await selectDrill(open.id,expectedByKey.get("Open")!);
        drillArgs=ordinaryDrillArgs;
        drillTarget="chained_ordinary";
        await selectDrill(selectGroupId("West","Open"),[1,2]);
        await selectDrill(selectGroupId("East","Open"),[4]);
        drillArgs=levelArgs;
        drillTarget="summary";
        await observeDrill(open.id,expectedByKey.get("Open")!);
        await linkDrill(null);
      }
      await linkDrill(null,drillSource);
      await navigateDrill();
      await observeDrill(null,allFineIds);
      const fineAfter=(await gristApi(baseUrl,ownerKey,docPath+"/tables/"+encodeURIComponent(summaryTable)+"/records") as MetaRecords).records;
      assertThat(isDeepStrictEqual(fineAfter,groups)&&isDeepStrictEqual(await drillRows(),drillBefore),
        "native_drill_level_changed_records");
      }

      for (const column of ["Single", "Multiple"]) {
        await qualify(column + "-first-context", column, contexts[0]!, [markers[0]!, markers[2]!]);
        await qualify(column + "-second-context", column, contexts[1]!, [markers[1]!, markers[2]!]);
      }
      // A nonempty field override replaces column options in the grid, even without a predicate.
      await applyActions(baseUrl, ownerKey, docId, [
        ["UpdateRecord", "_grist_Views_section_field", field.id, {widgetOptions: '{"alignment":"left"}', visibleCol: labels}],
        ["SetDisplayFormula", tableId, field.id, null, "$Single.Label"]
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
        method: "PATCH", body: JSON.stringify({delta: {users: {[viewerEmail]: "viewers", [editorEmail]: "editors"}}})
      });
      const viewerRows = await gristApi(baseUrl, viewerKey, docPath + "/tables/" + tableId + "/records") as MetaRecords;
      assertThat(viewerRows.records.length === 2, "dropdown_readonly_fixture_unconfirmed");
      // Use a fresh browser session, not a second account on the owner session.
      await closeBrowser();
      ({driver, driverBase, sessionId} = await startBrowser());
      session = "/session/" + sessionId;
      await login(viewerEmail, "Dropdown Viewer");
      const qualifyReadonly = async (id: string) => {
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
        console.log(JSON.stringify({version, surface: "web", scope, id,
          status: unsupported ? "UNSUPPORTED" : readOnlyMenu ? "FAIL" : "UNKNOWN"}));
        if (!unsupported) process.exitCode = 1;
      };
      await qualifyReadonly("readonly-context");

      // Restore the valid Single condition before the credential-only tests.
      const restored = await callTool(bridge.baseUrl, "grist_change_structure", {
        action: "update_dropdown_condition", documentId: docId, tableId, columnId: "Single",
        condition: {kind: "choice_id_in_record_reflist", recordColumnId: "Eligible"}
      }) as {persistedOptionsVerified?: boolean};
      assertThat(restored.persistedOptionsVerified, "dropdown_bearer_restore_unconfirmed");

      // Fresh browser, no test-login or cookie transfer. The same synthetic key
      // identifies an actual non-owner editor via both native REST and web.
      const editorRows = await gristApi(baseUrl, editorKey, docPath + "/tables/" + tableId + "/records") as MetaRecords;
      assertThat(editorRows.records.length === 2, "dropdown_bearer_editor_fixture_unconfirmed");
      await closeBrowser();
      ({driver, driverBase, sessionId, closeNetwork} = await startBearerBrowser(baseUrl, editorKey));
      session = "/session/" + sessionId;
      expectedEmail = editorEmail;
      for (const column of ["Single", "Multiple"]) {
        await qualify("bearer-" + column + "-first-context", column, contexts[0]!, [markers[0]!, markers[2]!]);
        await qualify("bearer-" + column + "-second-context", column, contexts[1]!, [markers[1]!, markers[2]!]);
      }
      // Distinct row IDs with identical visible labels: neither display text nor
      // its ordering establishes candidate identity. Read the actual native
      // editor items, and independently compare native persisted state before/after.
      const duplicate = "OPTION_DUPLICATE";
      await applyActions(baseUrl, ownerKey, docId, [
        ["UpdateRecord", candidatesId, 1, {Label: duplicate}],
        ["UpdateRecord", candidatesId, 2, {Label: duplicate}]
      ]);
      const snapshot = async () => {
        const states = await gristApi(baseUrl, ownerKey, docPath + "/states") as
          {states?: Array<{n: number; h: string}>};
        const latest = states.states?.[0];
        assertThat(latest && Number.isSafeInteger(latest.n) && typeof latest.h === "string" && latest.h.length > 0,
          "dropdown_identity_state_unconfirmed");
        const rows = await gristApi(baseUrl, ownerKey, docPath + "/tables/" + tableId + "/records") as MetaRecords;
        const candidates = await gristApi(baseUrl, ownerKey, docPath + "/tables/" + candidatesId + "/records") as MetaRecords;
        assertThat(rows.records.length === 2 && candidates.records.length === 3,
          "dropdown_identity_fixture_unconfirmed");
        return {latest, rows, candidates};
      };
      const before = await snapshot();
      assertThat(before.candidates.records.filter(row => row.fields.Label === duplicate).map(row => row.id)
        .sort((a, b) => a - b).join(",") === "1,2", "dropdown_identity_duplicate_unconfirmed");
      const gridFields = await readMeta("_grist_Views_section_field");
      for (const columnId of ["Single", "Multiple"]) {
        const matches = gridFields.filter(row => row.fields.parentId === section.id &&
          row.fields.colRef === colRef(source, columnId));
        assertThat(matches.length === 1, "dropdown_identity_field_ambiguous");
        const fieldId = matches[0]!.id;
        for (const rowId of [1, 2]) {
          await qualify("bearer-duplicate-" + columnId + "-" + rowId, columnId, contexts[rowId - 1]!,
            [duplicate, markers[2]!], false, {fieldId, rowId, columnId, expectedIds: [rowId, 3]});
        }
      }
      await closeBrowser();
      const after = await snapshot();
      const unchanged = isDeepStrictEqual(before, after);
      console.log(JSON.stringify({version, surface: "api", scope, id: "bearer-duplicate-native-state",
        status: unchanged ? "PASS" : "FAIL"}));
      if (!unchanged) process.exitCode = 1;
      // Native search results are not the complete set of predicate matches.
      // Keep blank-label omission separate from truncation: two eligible rows
      // in the first case, 51 eligible nonblank rows in the second.
      const capped = Array.from({length: 51}, (_, index) => ({
        id: index + 5, label: "OPTION_CAP_" + String(index + 1).padStart(2, "0")
      }));
      await applyActions(baseUrl, ownerKey, docId, [
        ["AddRecord", candidatesId, 4, {Label: ""}],
        ...capped.map(({id, label}) => ["AddRecord", candidatesId, id, {Label: label}]),
        ["UpdateRecord", tableId, 1, {Eligible: ["L", 1, 4]}]
      ]);
      ({driver, driverBase, sessionId, closeNetwork} = await startBearerBrowser(baseUrl, editorKey));
      session = "/session/" + sessionId;
      expectedEmail = editorEmail;
      const verifyEligible = async (ids: number[]) => {
        const rows = await gristApi(baseUrl, editorKey, docPath + "/tables/" + tableId + "/records") as MetaRecords;
        const eligible = rows.records.find(row => row.id === 1)?.fields.Eligible;
        const visible = await gristApi(baseUrl, editorKey, docPath + "/tables/" + candidatesId + "/records") as MetaRecords;
        assertThat(isDeepStrictEqual(eligible, ["L", ...ids]) &&
          ids.every(id => visible.records.some(row => row.id === id)), "dropdown_omission_fixture_unconfirmed");
        assertThat(visible.records.find(row => row.id === 4)?.fields.Label === "" &&
          capped.every(({id, label}) => visible.records.find(row => row.id === id)?.fields.Label === label),
          "dropdown_omission_labels_unconfirmed");
      };
      const verifyOmission = async (id: string, expected: string[], expectedIds: number[]) => {
        for (const columnId of ["Single", "Multiple"]) {
          const matches = gridFields.filter(row => row.fields.parentId === section.id &&
            row.fields.colRef === colRef(source, columnId));
          assertThat(matches.length === 1, "dropdown_omission_field_ambiguous");
          await qualify(id + "-" + columnId, columnId, contexts[0]!, expected, false,
            {fieldId: matches[0]!.id, rowId: 1, columnId, expectedIds});
        }
      };
      await verifyEligible([1, 4]);
      await verifyOmission("bearer-eligible-blank-omitted", [duplicate], [1]);
      await applyActions(baseUrl, ownerKey, docId, [
        ["UpdateRecord", tableId, 1, {Eligible: ["L", ...capped.map(row => row.id)]}]
      ]);
      await verifyEligible(capped.map(row => row.id));
      await verifyOmission("bearer-eligible-search-cap", capped.slice(0, 50).map(row => row.label),
        capped.slice(0, 50).map(row => row.id));
      await closeBrowser();
      ({driver, driverBase, sessionId, closeNetwork} = await startBearerBrowser(baseUrl, viewerKey));
      session = "/session/" + sessionId;
      expectedEmail = viewerEmail;
      await qualifyReadonly("bearer-readonly-context");
    } finally {
      await closeBrowser();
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
