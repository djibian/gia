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

type TrafficTrace = { drain: () => Promise<void>; report: (version: string, context: string) => Promise<void> };

// Disposable evidence only. CDP performance logs may be incomplete and are not
// a request interceptor. Never emit raw events, headers, URLs, payloads, IDs,
// arguments or unknown method names; only counters over fixed categories.
async function startTrafficTrace(
  browser: Awaited<ReturnType<typeof startBrowser>>, target: URL, gridUrl: URL
): Promise<TrafficTrace> {
  const read = async () => {
    const entries = await driverRequest(browser.driverBase, "POST",
      "/session/" + browser.sessionId + "/se/log", {type: "performance"});
    assertThat(Array.isArray(entries) && entries.length <= 20_000, "dropdown_traffic_log_unusable");
    return entries as Array<{message?: unknown}>;
  };
  await read(); // discard the rejecting-proxy probe, before enabling the bearer
  const counts = new Map<string, number>();
  const increment = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  // Fixed native method names from Comm/DocComm/ActiveDocAPI; membership is
  // a diagnostic label, not a declaration that the method is safe or read-only.
  const methods = new Set([
    "openDoc", "closeDoc", "fetchTable", "fetchPythonCode", "useQuerySet", "disposeQuerySet",
    "getDocList", "getDocUsage", "getFormulaError", "getActionSummaries", "getUsers",
    "getUser", "getDoc", "getDocInfo", "getDocName", "autocomplete", "getAccessToken",
    "applyUserActions", "applyUserActionsById", "startBundleUserActions", "stopBundleUserActions",
    "updateUserPrefs", "setCursorPos", "updateViewSettings", "forwardPluginRpc",
    "importFiles", "finishImportFiles", "cancelImportFiles", "addAttachments", "fetchURL",
    "reloadPlugins", "fork", "getHomeUrl", "waitForInitialization", "listActiveUserProfiles",
    "getAssistantState", "getUsersForViewAs", "getShare", "getAclResources", "checkAclFormula",
    "generateImportDiff", "findColFromValues", "reloadDoc", "startTiming", "stopTiming",
    "applyProposal", "getAssistance", "getConfig", "updateConfig", "showItemInFolder"
  ]);
  const httpMethods = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);
  const drain = async () => {
    for (const entry of await read()) {
      if (typeof entry.message !== "string" || entry.message.length > 1_000_000) {
        increment("unusable_event"); continue;
      }
      try {
        const {message: event} = JSON.parse(entry.message);
        const params = event?.params;
        if (event?.method === "Network.requestWillBeSent") {
          const request = params?.request;
          const url = new URL(request.url);
          const method = httpMethods.has(request.method) ? request.method : "OTHER";
          // CDP includes non-network schemes and attempted (possibly proxy-rejected) requests.
          const path = url.protocol === "data:" ? "data_scheme" : url.protocol === "blob:" ? "blob_scheme" :
            !["http:", "https:"].includes(url.protocol) ? "other_scheme" :
            url.origin !== target.origin ? "other_http_origin" :
            url.pathname === gridUrl.pathname ? "target_grid" :
            /^(?:\/o\/[^/]+)?\/api\//.test(url.pathname) ? "api_path" :
            url.pathname.startsWith("/v/") ? "versioned_path" : "other_path";
          increment("http:" + method + ":" + path);
        } else if (event?.method === "Network.webSocketCreated") {
          const url = new URL(params.url);
          increment(url.protocol === "ws:" && url.host === target.host ?
            "websocket:target_origin" : "websocket:other_origin");
        } else if (event?.method === "Network.webSocketFrameSent") {
          const response = params?.response;
          increment("websocket:sent");
          if (response?.opcode !== 1 || typeof response.payloadData !== "string") {
            increment("rpc:other_frame"); continue;
          }
          const frame = JSON.parse(response.payloadData);
          if (frame?.beat === "alive") increment("rpc:heartbeat");
          else if (Number.isSafeInteger(frame?.reqId) && Array.isArray(frame?.args) &&
            typeof frame.method === "string") {
            increment("rpc:" + (methods.has(frame.method) ? frame.method : "unknown_method"));
          } else increment("rpc:unknown_frame");
        }
      } catch {
        increment("unusable_event");
      }
    }
  };
  return {drain, report: async (version, context) => {
    await drain();
    const observed = (counts.get("http:GET:target_grid") ?? 0) > 0 &&
      (counts.get("websocket:target_origin") ?? 0) > 0 &&
      (counts.get("rpc:openDoc") ?? 0) > 0 && (counts.get("unusable_event") ?? 0) === 0;
    console.log(JSON.stringify({version, surface: "web", scope, id: "bearer-traffic-" + context,
      status: observed ? "PASS" : "UNKNOWN", counters: Object.fromEntries([...counts].sort())}));
    if (!observed) process.exitCode = 1;
  }};
}


// Synthetic keys only: disposable Grist provenance is checked before run().
// Chrome's explicit rejecting proxy blocks all other HTTP(S)/WS(S) origins,
// including the usual implicit loopback bypass. Verify the non-target path
// before enabling the native Authorization header. This is not a production
// browser/authentication implementation.
async function startBearerBrowser(baseUrl: string, key: string, gridUrl: URL): Promise<
  Awaited<ReturnType<typeof startBrowser>> & { closeNetwork: () => void; traffic: TrafficTrace }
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
    ], true);
    await navigate(browser.driverBase, browser.sessionId, isolationUrl).catch(() => undefined);
    assertThat(rejected, "dropdown_bearer_non_target_proxy_unconfirmed");
    const cdp = "/session/" + browser.sessionId + "/goog/cdp/execute";
    await driverRequest(browser.driverBase, "POST", cdp, {cmd: "Network.enable", params: {}});
    const traffic = await startTrafficTrace(browser, target, gridUrl);
    await driverRequest(browser.driverBase, "POST", cdp, {
      cmd: "Network.setExtraHTTPHeaders", params: {headers: {Authorization: "Bearer " + key}}
    });
    return {...browser, closeNetwork, traffic};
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
    let traffic: TrafficTrace | undefined;
    const closeBrowser = async () => {
      await driverRequest(driverBase, "DELETE", session).catch(() => {});
      driver.kill("SIGTERM");
      closeNetwork();
      closeNetwork = () => {};
      traffic = undefined;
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
      await traffic?.drain();
    };
    try {
      await login(ownerEmail, "Dropdown Owner");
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
      ({driver, driverBase, sessionId, closeNetwork, traffic} = await startBearerBrowser(baseUrl, editorKey, gridUrl));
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
      await traffic.report(version, "editor");
      await closeBrowser();
      const after = await snapshot();
      const unchanged = isDeepStrictEqual(before, after);
      console.log(JSON.stringify({version, surface: "api", scope, id: "bearer-duplicate-native-state",
        status: unchanged ? "PASS" : "FAIL"}));
      if (!unchanged) process.exitCode = 1;
      ({driver, driverBase, sessionId, closeNetwork, traffic} = await startBearerBrowser(baseUrl, viewerKey, gridUrl));
      session = "/session/" + sessionId;
      expectedEmail = viewerEmail;
      await qualifyReadonly("bearer-readonly-context");
      await traffic.report(version, "viewer");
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
