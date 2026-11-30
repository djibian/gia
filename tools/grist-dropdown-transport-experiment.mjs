// Temporary disposable experiment; not a runtime transport. No browser-held API key.
// The ws package is installed in the CI runner's temporary directory only.
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => Number.isSafeInteger(value) && value >= 0;
const sameKeys = (value, names) => object(value) && Object.keys(value).every(key => names.includes(key));

export async function startDisposableDropdownGate({baseUrl, gridUrl, docId, routeId, workerPrefix,
  editorEmail, editorKey, sourceTable, candidateTable}) {
  const target = new URL(baseUrl);
  const grid = new URL(gridUrl);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || !target.port ||
      grid.origin !== target.origin || !/^\/dw\/self\/v\/[A-Za-z0-9_.-]{1,80}$/.test(workerPrefix) ||
      !/^[A-Za-z0-9_-]+$/.test(docId) || !/^[A-Za-z0-9_-]+$/.test(routeId)) {
    throw new Error("transport_disposable_target_unconfirmed");
  }
  const org = grid.pathname.match(/^\/o\/[A-Za-z0-9_-]+(?=\/doc\/)/)?.[0];
  if (!org || !process.env.GIA_DROPDOWN_WS_MODULE) throw new Error("transport_fixture_missing");
  const {WebSocket, WebSocketServer} = createRequire(import.meta.url)(process.env.GIA_DROPDOWN_WS_MODULE);
  const sockets = new Set(), peers = new Set();
  const counts = {httpAllowed:0, httpDenied:0, assetAllowed:0, assetDenied:0, handshakeDenied:0,
    connections:0, openDoc:0, fetchTable:0, optionalUsersDenied:0, optionalPresenceDenied:0,
    otherRpcDenied:0, badReply:0, badReplyMalformed:0, badReplyOpenDoc:0,
    badReplyUsage:0, badReplyPresence:0, badReplyAction:0, badReplyChatter:0,
    badReplyShutdown:0, badReplyDocError:0, badReplyOther:0, badReplySameDoc:0, duplicateConnect:0,
    fetchTableError:0, upstreamFailure:0, gridRedirectAllowed:0,
    gridRedirectDenied:0, httpUnclassified:0, gridHttpStatus:0,
    connectDenied:0, connectAccepted:0, upgradeDenied:0, upgradeHostOrUrl:0,
    upgradeHost:0, upgradeEncodedQuerySeparator:0, upgradePath:0, upgradeOrigin:0, upgradeDoc:0, upgradeFresh:0,
    upgradeUser:0, upgradeQuery:0, upgradeLimit:0, upgradeMethod:0, upgradeLegacyDocless:0};
  // The caller has already checked the exact job-owned container against this
  // version. Grist 1.7.16 omits doc from the native handshake; 1.7.17 adds it.
  const legacyDocless = process.env.GRIST_COMPAT_VERSION === "1.7.16";
  const workerPaths = new Set([workerPrefix + org, workerPrefix + org + "/"]);
  // Native AppEndpoint canonicalizes the URL of this fixed synthetic document.
  // Permit only the exact same document and page, including its known fixture slug.
  const page = grid.pathname.match(/\/p\/([1-9][0-9]*)$/)?.[0];
  if (!page || grid.pathname !== org + "/doc/" + docId + page) throw new Error("transport_grid_binding_unconfirmed");
  const gridPaths = new Set([grid.pathname, org + "/doc/" + routeId + page,
    org + "/" + routeId + "/Native-Dropdown-Qualification" + page]);
  const allowedApi = new Set(["/api/session/access/active", "/api/docs/" + docId,
    "/api/docs/" + routeId, "/api/worker/" + docId]);
  let requests = 0;
  let closed = false;

  function parse(req) {
    if (req.headers.host !== target.host || typeof req.url !== "string" ||
        req.url.startsWith("//") || req.url.includes("\\") ||
        /%2f|%5c/i.test(req.url.split("?", 1)[0])) return;
    try {
      const url = new URL(req.url, target);
      if (url.origin === target.origin && !url.username && !url.password && !url.hash) return url;
    } catch {}
  }

  // GristWSConnection encodes browserSettings.timezone in the query.
  // Encoded separators in the request path are still prohibited; the
  // handshake validates query keys/identity separately and reconstructs
  // the upstream URL, never forwarding the browser's settings.
  const workerPath = workerPrefix + org;
  const parseFixture = (url, host = target.host) => parse({url, headers:{host}});
  const fixture = new URL(workerPath, target);
  fixture.searchParams.set("browserSettings", JSON.stringify({timezone:"Europe/Paris"}));
  if (!parseFixture(fixture.href) ||
      parseFixture(fixture.href, "wrong.invalid") ||
      parseFixture("http://wrong.invalid" + workerPath) ||
      parseFixture("http://user@" + target.host + workerPath) ||
      parseFixture(workerPath + "%2fother") ||
      parseFixture(workerPath + "%5cother") ||
      parseFixture("ws://" + target.host + workerPath)) {
    throw new Error("transport_request_target_binding_failed");
  }

  function httpClass(url) {
    if (!url || url.search) return null;
    const path = url.pathname;
    const api = path.startsWith(org + "/") ? path.slice(org.length) : path;
    if (gridPaths.has(path) || allowedApi.has(api)) return "auth";
    // Public build assets only, with no upstream credential. Never allow
    // arbitrary API/document paths under the versioned static prefix.
    if (/^\/v\/[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|css|json|svg|png|jpg|gif|webp|ico|woff2?|ttf|map)$/.test(path) &&
        !/(?:^|\/)(?:api|doc|docs|test|plugin|plugins|widgets)(?:\/|$)/i.test(path)) return "asset";
    if (/^\/locales\/[A-Za-z0-9_.-]+\.json$/.test(path) || path === "/favicon.ico") return "asset";
    return null;
  }

  function denyHttp(res) {
    counts.httpDenied++;
    res.writeHead(403, {"content-type":"text/plain"}).end("Disposable transport: denied");
  }

  async function handleHttp(req, res) {
    const url = parse(req);
    const kind = httpClass(url);
    if (!kind) counts.httpUnclassified++;
    if (closed || ++requests > 512 || req.method !== "GET" || !kind ||
        req.headers["transfer-encoding"] || (req.headers["content-length"] && req.headers["content-length"] !== "0")) {
      return denyHttp(res);
    }
    try {
      const headers = {accept: kind === "auth" && url.pathname.includes("/api/") ?
        "application/json" : "*/*"};
      if (kind === "auth") headers.authorization = "Bearer " + editorKey;
      const upstream = await fetch(url, {headers, redirect:"manual", signal:AbortSignal.timeout(15_000)});
      if (gridPaths.has(url.pathname)) counts.gridHttpStatus = upstream.status;
      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get("location");
        let destination;
        try { if (location) destination = new URL(location, url); } catch {}
        await upstream.body?.cancel();
        if ([301,302,303,307,308].includes(upstream.status) && gridPaths.has(url.pathname) &&
            destination?.origin === target.origin && !destination.username && !destination.password &&
            !destination.search && !destination.hash && gridPaths.has(destination.pathname) &&
            destination.pathname !== url.pathname && counts.gridRedirectAllowed === 0) {
          counts.gridRedirectAllowed++;
          return res.writeHead(upstream.status, {location:destination.pathname}).end();
        }
        if (gridPaths.has(url.pathname)) counts.gridRedirectDenied++;
        counts.upstreamFailure++;
        return denyHttp(res);
      }
      const chunks = [];
      let size = 0;
      if (upstream.body) {
        const reader = upstream.body.getReader();
        try {
          while (true) {
            const item = await reader.read();
            if (item.done) break;
            size += item.value.byteLength;
            if (size > 32 * 1024 * 1024) throw new Error("transport_asset_bound");
            chunks.push(Buffer.from(item.value));
          }
        } finally { await reader.cancel().catch(() => {}); }
      }
      const headersOut = {};
      for (const name of ["content-type", "content-security-policy", "x-content-type-options", "cross-origin-resource-policy"]) {
        const value = upstream.headers.get(name);
        if (value) headersOut[name] = value;
      }
      if (kind === "auth") counts.httpAllowed++;
      else if (upstream.ok) counts.assetAllowed++;
      else counts.assetDenied++;
      res.writeHead(upstream.status, headersOut).end(Buffer.concat(chunks));
    } catch {
      counts.upstreamFailure++;
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    }
  }

  const server = createServer(handleHttp);
  const tunnel = createServer(handleHttp);
  const wss = new WebSocketServer({noServer:true, maxPayload:64 * 1024, perMessageDeflate:false});
  const rejectHandshake = socket => {
    counts.handshakeDenied++;
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  };

  function handleUpgrade(req, socket, head) {
    const url = parse(req);
    if (url && /%2f|%5c/i.test(url.search)) counts.upgradeEncodedQuerySeparator++;
    const q = url?.searchParams;
    // Fixed-category diagnostics only: never record a raw URL, header, selector or ID.
    // Distinguish invalid authority from an invalid request target.
    const reason = closed || counts.connections >= 2 ? "upgradeLimit" :
      req.headers.host !== target.host ? "upgradeHost" :
      !url ? "upgradeHostOrUrl" :
      !workerPaths.has(url.pathname) ? "upgradePath" :
      req.method !== "GET" ? "upgradeMethod" :
      req.headers.origin !== target.origin ? "upgradeOrigin" :
      q.get("doc") !== docId && !(legacyDocless && !q.has("doc")) ? "upgradeDoc" :
      q.get("newClient") !== "1" || q.get("clientId") !== "0" ? "upgradeFresh" :
      !["", editorEmail, null].includes(q.get("user")) ? "upgradeUser" :
      [...q.keys()].some(key => !["doc","newClient","clientId","counter","browserSettings","user"].includes(key) ||
        q.getAll(key).length !== 1) ? "upgradeQuery" : null;
    if (reason) {
      counts.upgradeDenied++;
      counts[reason]++;
      return rejectHandshake(socket);
    }
    if (!q.has("doc")) counts.upgradeLegacyDocless++;
    // Construct a fresh native connection from fixed values. Do not forward any
    // browser cookie, credential, user selector, counter, resume ID or options.
    const dest = new URL(url.pathname, target);
    dest.protocol = "ws:";
    dest.searchParams.set("doc", docId);
    dest.searchParams.set("newClient", "1");
    dest.searchParams.set("clientId", "0");
    wss.handleUpgrade(req, socket, head, client => {
      counts.connections++;
      const native = new WebSocket(dest, {headers:{Authorization:"Bearer " + editorKey, Origin:target.origin},
        maxPayload:16 * 1024 * 1024, perMessageDeflate:false, followRedirects:false, handshakeTimeout:10_000});
      peers.add(client); peers.add(native);
      let connected = false, opening = false, fd, num = 0;
      let initialConnect, duplicateSeen = false;
      const pending = new Map(), seen = new Set();
      const terminate = () => {
        client.terminate(); native.terminate();
        peers.delete(client); peers.delete(native);
      };
      const respondDenied = reqId => {
        if (id(reqId) && client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({reqId, error:"Disposable transport: denied"}));
        } else terminate();
      };
      client.on("error", terminate); native.on("error", terminate);
      client.on("close", terminate); native.on("close", terminate);
      native.on("message", (data, binary) => {
        let reason = "badReplyMalformed";
        try {
          if (binary) throw new Error();
          const msg = JSON.parse(data.toString());
          if (!object(msg)) throw new Error();
          reason = "badReplyOther";
          if (!connected && msg.type === "clientConnect") {
            if (msg.dup === true) throw new Error();
            initialConnect = msg;
            connected = true;
          } else if (connected && msg.type === "clientConnect") {
            // Grist Client.ts sends one identical clientConnect again after 250 ms.
            // Admit only that exact duplicate, never a new identity or resume payload.
            const {dup, ...original} = msg;
            if (duplicateSeen || dup !== true || !isDeepStrictEqual(original, initialConnect)) throw new Error();
            duplicateSeen = true;
            counts.duplicateConnect++;
          } else if (id(msg.reqId) && pending.has(msg.reqId)) {
            const method = pending.get(msg.reqId);
            pending.delete(msg.reqId);
            if (method === "openDoc") {
              reason = "badReplyOpenDoc";
              if (msg.error || !id(msg.data?.docFD) || msg.data?.user?.Email !== editorEmail ||
                  msg.data?.userOverride) throw new Error();
              fd = msg.data.docFD;
            } else if (msg.error) counts.fetchTableError++;
          } else {
            // Fixed native CommTypes.ts event categories only. No payloads,
            // IDs or user profiles logged or forwarded. Still fail closed.
            switch (msg.type) {
              case "docUsage": reason = "badReplyUsage"; break;
              case "docUserPresenceUpdate": reason = "badReplyPresence"; break;
              case "docUserAction": reason = "badReplyAction"; break;
              case "docChatter": reason = "badReplyChatter"; break;
              case "docShutdown": reason = "badReplyShutdown"; break;
              case "docError": reason = "badReplyDocError"; break;
            }
            if (fd !== undefined && msg.docFD === fd) counts.badReplySameDoc++;
            throw new Error();
          }
          if (client.readyState === WebSocket.OPEN) client.send(data.toString());
        } catch { counts.badReply++; counts[reason]++; terminate(); }
      });
      client.on("message", (data, binary) => {
        try {
          const msg = JSON.parse(data.toString());
          if (binary || !object(msg) || ++num > 32) throw new Error();
          // Heartbeats are discarded locally. Native logs need no browser URL.
          if (msg.beat === "alive") return;
          const {reqId, method, args} = msg;
          if (!sameKeys(msg, ["reqId","method","args"]) || !id(reqId) || seen.has(reqId) ||
              !Array.isArray(args)) throw new Error();
          seen.add(reqId);
          if (!connected || native.readyState !== WebSocket.OPEN) throw new Error();
          if (method === "openDoc" && !opening && args.length === 2 && args[0] === docId &&
              sameKeys(args[1], ["originalUrlId","openMode","linkParameters"]) &&
              [undefined, routeId, docId].includes(args[1].originalUrlId) &&
              [undefined,"default"].includes(args[1].openMode) &&
              (args[1].linkParameters === undefined ||
                (object(args[1].linkParameters) && Object.keys(args[1].linkParameters).length === 0))) {
            opening = true; pending.set(reqId, method); counts.openDoc++;
            native.send(JSON.stringify({reqId, method:"openDoc", args:[docId,{openMode:"default",originalUrlId:docId}]}));
          } else if (method === "fetchTable" && fd !== undefined && args.length === 2 && args[0] === fd &&
                     [sourceTable,candidateTable].includes(args[1])) {
            pending.set(reqId, method); counts.fetchTable++;
            native.send(JSON.stringify({reqId, method:"fetchTable", args:[fd,args[1]]}));
          } else {
            if (method === "getUsersForViewAs") counts.optionalUsersDenied++;
            else if (method === "listActiveUserProfiles") counts.optionalPresenceDenied++;
            else counts.otherRpcDenied++;
            respondDenied(reqId);
          }
        } catch { counts.otherRpcDenied++; terminate(); }
      });
    });
  }

  server.on("upgrade", handleUpgrade);
  tunnel.on("upgrade", handleUpgrade);
  server.on("connect", (req,socket,head) => {
    if (closed || req.url !== target.host || req.headers.host !== target.host) {
      counts.connectDenied++;
      return rejectHandshake(socket);
    }
    counts.connectAccepted++;
    // Do not open a TCP tunnel to upstream. Parse the subsequent plaintext
    // HTTP WebSocket upgrade locally and apply the same bound checks.
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    tunnel.emit("connection", socket);
    if (head.length) socket.unshift(head);
    socket.resume();
  });
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  for (const instance of [server,tunnel]) instance.on("clientError", (_err,socket) => socket.destroy());
  await new Promise((resolve,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  const port = server.address().port;
  const local = "http://127.0.0.1:" + port;

  const status = (method,path) => new Promise((resolve,reject) => {
    const req = request(local,{method,path,headers:{Host:target.host}},res => {
      res.resume(); res.once("end",() => resolve(res.statusCode));
    });
    req.once("error",reject); req.setTimeout(5000,() => req.destroy()); req.end();
  });
  const probeHttp = async () => {
    const forbidden = [
      ["POST",target.origin + "/api/docs/" + docId + "/apply"],
      ["GET",target.origin + "/api/docs/not-the-selected-doc"],
      ["GET",target.origin + "/test/login"],
      ["GET",target.origin + "/api/docs/" + docId + "?aclAsUser=other"],
      ["GET","http://127.0.0.1:1/"]
    ];
    for (const [method,path] of forbidden) if (await status(method,path) !== 403) throw new Error("transport_http_negative_failed");
  };
  // Exercise actual denied RPCs through the gate, not just a predicate unit test.
  const probeRpc = async () => {
    const url = new URL(workerPrefix + org,local);
    url.protocol = "ws:";
    url.searchParams.set("doc",docId);
    url.searchParams.set("clientId","0");
    url.searchParams.set("newClient","1");
    for (const [parameter,value] of [["doc","not-the-selected-doc"],["newClient","0"],["clientId","other"],["user","other@example.invalid"]]) {
      const bad = new URL(url);
      bad.searchParams.set(parameter,value);
      const rejected = await new Promise(resolve => {
        const peer = new WebSocket(bad,{headers:{Host:target.host,Origin:target.origin},handshakeTimeout:5000});
        peer.on("error",() => resolve(false));
        peer.on("open",() => { peer.terminate(); resolve(false); });
        peer.on("unexpected-response",(_req,res) => {
          res.resume(); resolve(res.statusCode === 403); peer.terminate();
        });
      });
      if (!rejected) throw new Error("transport_handshake_negative_failed");
    }
    // Native-format query on the real positive control, not just a parser test.
    // The gate must ignore these browser settings rather than forwarding them.
    url.searchParams.set("browserSettings", JSON.stringify({timezone:"Europe/Paris"}));
    if (legacyDocless) url.searchParams.delete("doc");
    const client = new WebSocket(url,{headers:{Host:target.host,Origin:target.origin},handshakeTimeout:5000});
    const messages = [];
    let wake;
    client.on("message", raw => { messages.push(JSON.parse(raw.toString())); wake?.(); });
    client.on("error", () => { wake?.(); });
    const read = async predicate => {
      for (let i=0;i<100;i++) {
        const index = messages.findIndex(predicate);
        if (index >= 0) return messages.splice(index,1)[0];
        await new Promise(resolve => {
          const timer = setTimeout(resolve,100);
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      throw new Error("transport_rpc_probe_unconfirmed");
    };
    try {
      await once(client,"open");
      await read(msg => msg.type === "clientConnect" && msg.dup !== true);
      await read(msg => msg.type === "clientConnect" && msg.dup === true);
      const rpc = async (reqId,method,args) => {
        client.send(JSON.stringify({reqId,method,args}));
        return read(msg => msg.reqId === reqId);
      };
      if (!(await rpc(1,"openDoc",["not-the-selected-doc",{}])).error ||
          !(await rpc(2,"openDoc",[docId,{openMode:"fork"}])).error ||
          !(await rpc(3,"openDoc",[docId,{linkParameters:{aclAsUser:"other"}}])).error) {
        throw new Error("transport_document_binding_failed");
      }
      const opened = await rpc(4,"openDoc",[docId,{}]);
      const fd = opened.data?.docFD;
      if (opened.error || !id(fd)) throw new Error("transport_native_open_failed");
      for (const [reqId,method,args] of [[5,"applyUserActions",[fd,[["UpdateRecord",sourceTable,1,{Context:"SHOULD_NOT_WRITE"}]]]],
        [6,"fetchTable",[fd,"_grist_ACLRules"]],[7,"fetchTable",[fd+1,sourceTable]],
        [8,"getUsersForViewAs",[fd]],[9,"listActiveUserProfiles",[fd]],[10,"unknownMethod",[fd]]]) {
        if (!(await rpc(reqId,method,args)).error) throw new Error("transport_rpc_negative_failed");
      }
      if ((await rpc(11,"fetchTable",[fd,sourceTable])).error) throw new Error("transport_native_read_failed");
    } finally { client.terminate(); }
  };
  return {local, probeHttp, probeRpc, report:() => ({...counts}), close:() => {
    if (closed) return;
    closed = true;
    for (const peer of peers) peer.terminate();
    for (const socket of sockets) socket.destroy();
    wss.close(); tunnel.close(); server.close();
  }};
}
