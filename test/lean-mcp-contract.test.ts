import assert from "node:assert/strict";
import test from "node:test";

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { LEAN_TOOL_REGISTRY } from "../src/mcp/leanRegistry.js";
import { registerLeanTools } from "../src/mcp/leanTools.js";

interface Registration {
  name: string;
  options: {
    inputSchema?: { parse(input: unknown): any };
    title?: string;
    description?: string;
    annotations?: {
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
      openWorldHint?: boolean;
    };
  };
  callback: (...args: any[]) => any;
}

test("registered mutation schemas reject unsupported wrapper keys before dispatch", async () => {
  const writes: unknown[] = [];
  const grist = new Proxy({}, { get: () => async (...args: unknown[]) => {
    writes.push(args);
    return {};
  } });
  const registrations = capture(grist);
  const cases = [
    ["grist_add_records", { documentId: "doc-1", tableId: "Tasks", records: [{ id: 12345, fields: { Name: "test" } }] }],
    ["grist_change_records", { action: "update", documentId: "doc-1", tableId: "Tasks", records: [{ id: 1, fields: {}, extra: true }] }],
    ["grist_add_structure", { action: "create_tables", documentId: "doc-1", tables: [{ id: "Tasks", columns: [{ id: "Name" }], extra: true }] }],
    ["grist_add_structure", { action: "create_tables", documentId: "doc-1", tables: [{ id: "Tasks", columns: [{ id: "Name", extra: true }] }] }],
    ["grist_add_structure", { action: "create_columns", documentId: "doc-1", tableId: "Tasks", columns: [{ id: "Name", extra: true }] }],
    ["grist_change_structure", { action: "update_columns", documentId: "doc-1", tableId: "Tasks", columns: [{ id: "Name", fields: { label: "Name" }, extra: true }] }],
    ["grist_change_structure", { action: "update_tables", documentId: "doc-1", tables: [{ id: "Tasks", fields: { onDemand: false }, extra: true }] }]
  ] as const;
  for (const [name, input] of cases) {
    const registration = registrations.find((entry) => entry.name === name)!;
    await assert.rejects(async () => registration.callback(registration.options.inputSchema!.parse(input)), /Unrecognized key/);
  }
  assert.deepEqual(writes, []);
  const add = registrations.find((entry) => entry.name === "grist_add_records")!;
  const input = { documentId: "doc-1", tableId: "Tasks", records: [{ fields: { arbitraryCell: { nested: true } } }] };
  await add.callback(add.options.inputSchema!.parse(input));
  assert.equal(writes.length, 1);
});

function capture(grist: any = {}, limits = {
  maxReadRecords: 200, maxWriteRecords: 50, maxSchemaItems: 100
}, deployment={writeBatchRecords:25,nativeLookupQualified:false}): Registration[] {
  const registrations: Registration[] = [];
  const server = {
    registerTool: (
      name: string,
      options: Registration["options"],
      callback: Registration["callback"]
    ) => {
      registrations.push({ name, options, callback });
      return {};
    }
  } as unknown as McpServer;

  registerLeanTools(server, grist, {...limits,...deployment});
  return registrations;
}

test("Style inspection dispatches only a closed stable-target request", async () => {
  const calls: unknown[] = [];
  const registration = capture({
    inspectStyleRules: async (...args: unknown[]) => { calls.push(args); return {}; }
  }).find(entry => entry.name === "grist_inspect")!;
  const schema = registration.options.inputSchema!;
  const input = {action:"style_rules",documentId:"doc-1",tableId:"Items"};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,columnId:"Name"}));
  await registration.callback(schema.parse({...input,columnId:"Name",widgetId:8,includeDependencies:true,recordIds:[2,3]}));
  assert.deepEqual(calls,[["doc-1","Items",undefined,undefined,undefined,undefined],
    ["doc-1","Items","Name",undefined,undefined,undefined],["doc-1","Items","Name",8,true,[2,3]]]);
  assert.throws(()=>schema.parse({...input,recordIds:[1,1]}));
  assert.throws(() => schema.parse({...input,widgetId:0}));
  assert.throws(() => schema.parse({...input,helperRef:7}));
  assert.throws(() => schema.parse({...input,columnId:7}));
});

test("ACL inspection dispatches only an explicit closed policy-coverage request", async () => {
  const calls: unknown[] = [];
  const registration = capture({
    inspectAccessRules: async (...args: unknown[]) => { calls.push(args); return {}; }
  }).find((entry) => entry.name === "grist_inspect")!;
  const schema = registration.options.inputSchema!;
  const input = { action: "access_rules", documentId: "doc-1" };
  const policyCoverage = {
    target: { kind: "column", tableId: "Items", columnId: "Name" }, operation: "read"
  };
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({ ...input, policyCoverage }));
  assert.deepEqual(calls, [
    ["doc-1", undefined, undefined],
    ["doc-1", undefined, policyCoverage]
  ]);
  assert.throws(() => schema.parse({ ...input, policyCoverage: { ...policyCoverage, operation: "schema" } }));
  assert.throws(() => schema.parse({ ...input, policyCoverage: { ...policyCoverage, formula: "opaque" } }));
  assert.throws(() => schema.parse({ ...input, policyCoverage: {
    ...policyCoverage, context: { role: "editor" }
  } }));
  assert.throws(() => schema.parse({ ...input, simulation: { target: { tableId: "Items" }, context: {} } }));
  assert.equal(calls.length, 2);
});

test("registered dictionary schemas reject raw own __proto__ keys without dispatch or silent loss", async () => {
  const calls: unknown[] = [];
  const registrations = capture(new Proxy({}, { get: () => async (...args: unknown[]) => { calls.push(args); return {}; } }));
  const values = JSON.parse('{"__proto__":"must-not-disappear","constructor":"preserved","Name":{"__proto__":"nested-cell-data"}}');
  const filter = JSON.parse('{"__proto__":["must-not-disappear"],"constructor":["preserved"]}');
  const mapping = JSON.parse('{"__proto__":"Name","constructor":"Name"}');
  const cases = [
    ["grist_add_records", { documentId: "doc-1", tableId: "Tasks", records: [{ fields: values }] }],
    ["grist_change_records", { action: "update", documentId: "doc-1", tableId: "Tasks", records: [{ id: 1, fields: values }] }],
    ["grist_query", { documentId: "doc-1", tableId: "Tasks", filter }],
    ["grist_change_ui", { action: "update_widget", documentId: "doc-1", pageId: 7, widgetId: 11, update: { customWidgetSettings: { columnsMapping: mapping } } }]
  ] as const;
  for (const [name, input] of cases) {
    const registration = registrations.find((entry) => entry.name === name)!;
    await assert.rejects(async () => registration.callback(registration.options.inputSchema!.parse(input)), /Dictionary key __proto__ is unsupported/);
    // The preprocess guard retains an object-shaped advertised dictionary schema.
    const jsonSchema = z.toJSONSchema(registration.options.inputSchema as z.ZodType, { io: "input" });
    assert.equal(JSON.stringify(jsonSchema).includes('"propertyNames"'), true);
  }
  assert.deepEqual(calls, []);
  delete values.__proto__;
  const add = registrations.find((entry) => entry.name === "grist_add_records")!;
  const valid = { documentId: "doc-1", tableId: "Tasks", records: [{ fields: values }] };
  assert.deepEqual(add.options.inputSchema!.parse(valid).records[0].fields, values);
  assert.equal(Object.hasOwn(values.Name, "__proto__"), true);
  delete mapping.__proto__;
  const ui = registrations.find((entry) => entry.name === "grist_change_ui")!;
  assert.deepEqual(ui.options.inputSchema!.parse({ ...cases[3][1], update: { customWidgetSettings: { columnsMapping: mapping } } }).update.customWidgetSettings.columnsMapping, mapping);
});

test("lean MCP surface is exactly ten prefixed bounded tools with precise risk classes", () => {
  const registrations = capture();
  const names = registrations.map((entry) => entry.name);
  const registryNames = LEAN_TOOL_REGISTRY.map((entry) => entry.name);

  assert.equal(names.length, 10);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...names].sort(), [...registryNames].sort());
  assert.ok(names.every((name) => name.startsWith("grist_")));

  const byName = new Map(registrations.map((entry) => [entry.name, entry]));
  for (const definition of LEAN_TOOL_REGISTRY) {
    const registration = byName.get(definition.name);
    assert.ok(registration, `missing ${definition.name}`);
    assert.equal(registration.options.title, definition.title);
    assert.equal(registration.options.description, definition.description);
    assert.deepEqual(registration.options.annotations, {
      readOnlyHint: definition.readOnly,
      destructiveHint: definition.destructive,
      openWorldHint: false
    });
  }

  assert.deepEqual(
    LEAN_TOOL_REGISTRY.filter((entry) => entry.readOnly)
      .map((entry) => entry.name)
      .sort(),
    ["grist_discover", "grist_help", "grist_inspect", "grist_query"]
  );
  assert.deepEqual(
    LEAN_TOOL_REGISTRY.filter((entry) => entry.destructive)
      .map((entry) => entry.name)
      .sort(),
    ["grist_change_records", "grist_change_structure", "grist_change_ui"]
  );
});

test("record manager dispatches one explicit bounded action", async () => {
  const observed: unknown[] = [];
  const registrations = capture({
    updateRecords: async (documentId: string, tableId: string, records: unknown[]) => {
      observed.push({ action: "update", documentId, tableId, records });
      return { updated: records.length };
    },
    deleteRecords: async (documentId: string, tableId: string, recordIds: number[]) => {
      observed.push({ action: "delete", documentId, tableId, recordIds });
      return { deleted: recordIds.length };
    }
  });
  const tool = registrations.find((entry) => entry.name === "grist_change_records");
  assert.ok(tool);

  const result = await tool.callback({
    action: "update",
    documentId: "doc-1",
    tableId: "Tasks",
    records: [{ id: 7, fields: { Status: "Done" } }]
  });

  assert.equal(result.isError, undefined);
  assert.deepEqual(observed, [
    {
      action: "update",
      documentId: "doc-1",
      tableId: "Tasks",
      records: [{ id: 7, fields: { Status: "Done" } }]
    }
  ]);
});

test("structure and UI managers preserve stable semantic identifiers at their boundary", async () => {
  const observed: unknown[] = [];
  const registrations = capture({
    renameColumn: async (
      documentId: string,
      tableId: string,
      oldColumnId: string,
      newColumnId: string
    ) => {
      observed.push({
        action: "rename_column",
        documentId,
        tableId,
        oldColumnId,
        newColumnId
      });
      return { ok: true };
    },
    updatePageWidget: async (
      documentId: string,
      pageId: number,
      widgetId: number,
      update: unknown
    ) => {
      observed.push({
        action: "update_widget",
        documentId,
        pageId,
        widgetId,
        update
      });
      return { ok: true };
    }
  });

  const structure = registrations.find(
    (entry) => entry.name === "grist_change_structure"
  );
  const ui = registrations.find((entry) => entry.name === "grist_change_ui");
  assert.ok(structure);
  assert.ok(ui);

  await structure.callback({
    action: "rename_column",
    documentId: "doc-1",
    tableId: "Tasks",
    oldColumnId: "Owner",
    newColumnId: "Assignee"
  });
  await ui.callback({
    action: "update_widget",
    documentId: "doc-1",
    pageId: 3,
    widgetId: 9,
    update: {
      title: "Open tasks",
      filters: [
        {
          columnId: "Status",
          mode: "include",
          values: ["Open"],
          pinned: true
        }
      ]
    }
  });

  assert.deepEqual(observed, [
    {
      action: "rename_column",
      documentId: "doc-1",
      tableId: "Tasks",
      oldColumnId: "Owner",
      newColumnId: "Assignee"
    },
    {
      action: "update_widget",
      documentId: "doc-1",
      pageId: 3,
      widgetId: 9,
      update: {
        title: "Open tasks",
        filters: [
          {
            columnId: "Status",
            mode: "include",
            values: ["Open"],
            pinned: true
          }
        ]
      }
    }
  ]);
});

test("UI add manager carries only stable summary source-column IDs across the MCP boundary", async () => {
  const observed: unknown[] = [];
  const registrations = capture({
    addPageWidget: async (
      documentId: string,
      pageId: number,
      tableId: string,
      type: string,
      groupByColumnIds?: readonly string[]
    ) => {
      observed.push({
        action: "add_widget",
        documentId,
        pageId,
        tableId,
        type,
        groupByColumnIds
      });
      return { ok: true };
    }
  });
  const ui = registrations.find((entry) => entry.name === "grist_add_ui");
  assert.ok(ui);

  const result = await ui.callback({
    action: "add_widget",
    documentId: "doc-1",
    pageId: 3,
    tableId: "Orders",
    type: "record",
    groupByColumnIds: ["Region", "Status"]
  });

  assert.equal(result.isError, undefined);
  assert.deepEqual(observed, [{
    action: "add_widget",
    documentId: "doc-1",
    pageId: 3,
    tableId: "Orders",
    type: "record",
    groupByColumnIds: ["Region", "Status"]
  }]);
  assert.equal(registrations.length, 10);
});

test("UI manager routes page order and deletion without exposing a new tool", async () => {
  const observed: unknown[] = [];
  const registrations = capture({
    reorderPages: async (documentId: string, pageIds: number[]) => {
      observed.push({ action: "reorder_pages", documentId, pageIds });
      return { ok: true };
    },
    deletePage: async (documentId: string, pageId: number) => {
      observed.push({ action: "delete_page", documentId, pageId });
      return { ok: true };
    },
    deletePageWidget: async (
      documentId: string,
      pageId: number,
      widgetId: number
    ) => {
      observed.push({ action: "delete_widget", documentId, pageId, widgetId });
      return { ok: true };
    }
  });
  const ui = registrations.find((entry) => entry.name === "grist_change_ui");
  assert.ok(ui);

  await ui.callback({
    action: "reorder_pages",
    documentId: "doc-1",
    pageIds: [4, 1, 2, 3]
  });
  await ui.callback({
    action: "delete_widget",
    documentId: "doc-1",
    pageId: 3,
    widgetId: 9
  });
  await ui.callback({
    action: "delete_page",
    documentId: "doc-1",
    pageId: 3
  });

  assert.equal(registrations.length, 10);
  assert.deepEqual(observed, [
    {
      action: "reorder_pages",
      documentId: "doc-1",
      pageIds: [4, 1, 2, 3]
    },
    { action: "delete_widget", documentId: "doc-1", pageId: 3, widgetId: 9 },
    { action: "delete_page", documentId: "doc-1", pageId: 3 }
  ]);
});

test("lean help discloses only the lean public contract", async () => {
  const registrations = capture();
  const help = registrations.find((entry) => entry.name === "grist_help");
  assert.ok(help);

  const result = await help.callback({ tools: ["grist_query", "grist_add_records"] });
  assert.equal(result.isError, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.deepEqual(
    payload.tools.map((entry: { name: string }) => entry.name),
    ["grist_query", "grist_add_records"]
  );
  assert.ok(payload.concepts.includes("change_ui"));
});


test("selected help exposes usable current guides and real-schema-valid synthetic examples", async () => {
  const registrations = capture();
  const help = registrations.find((entry) => entry.name === "grist_help")!;
  const index = JSON.parse((await help.callback({})).content[0].text);
  assert.equal(index.contractVersion, "3");
  assert.equal(index.tools.length, 10);
  assert(index.tools.every((entry: any) => entry.guide === undefined));
  assert.equal(index.configuredLimits, undefined);
  assert.equal(index.deploymentQualification, undefined);

  const payload = JSON.parse((await help.callback({ tools: registrations.map((entry) => entry.name) }))
    .content[0].text);
  assert.deepEqual(payload.configuredLimits, {
    maxReadRecords: 200, maxWriteRecords: 50, maxSchemaItems: 100, writeBatchRecords:25
  });
  assert.equal(payload.deploymentQualification.nativeLookupWrites,"disabled");
  assert.equal(payload.tools.length, 10);
  const minimumLimits = capture({}, { maxReadRecords: 1, maxWriteRecords: 1, maxSchemaItems: 1 });
  for (const entry of payload.tools) {
    assert(entry.guide?.request?.length > 0, `missing request for ${entry.name}`);
    assert(entry.guide?.constraints?.length > 0, `missing constraints for ${entry.name}`);
    assert(entry.guide?.examples?.length > 0, `missing examples for ${entry.name}`);
    const registered = registrations.find((tool) => tool.name === entry.name)!;
    for (const example of entry.guide.examples) {
      assert.equal(typeof example.purpose, "string");
      assert.deepEqual(registered.options.inputSchema!.parse(example.arguments), example.arguments,
        `stale advertised example in ${entry.name}: ${example.purpose}`);
      const minimumRegistration = minimumLimits.find((tool) => tool.name === entry.name)!;
      assert.deepEqual(minimumRegistration.options.inputSchema!.parse(example.arguments), example.arguments,
        `advertised example exceeds minimum deployment limits in ${entry.name}: ${example.purpose}`);
    }
  }
  const inspect = payload.tools.find((entry: any) => entry.name === "grist_inspect");
  assert(inspect.guide.request.some((value: string) => value.includes("schemaImpact")));
  assert(inspect.guide.request.some((value: string) => value.startsWith("reference_relation:") && value.includes("pairs?") && value.includes("current-credential")));
  assert(inspect.guide.examples.some((example: any) => example.arguments.action === "reference_relation" && example.arguments.pairs?.length === 1));
  assert(inspect.guide.examples.some((example: any) => example.arguments.action === "summary_group" && example.arguments.pairs?.length === 1));
  assert(inspect.guide.examples.some((example: any) => example.arguments.policyCoverage));
  const change = payload.tools.find((entry: any) => entry.name === "grist_change_structure");
  assert(change.guide.actions.includes("access_rule_group"));
  assert(change.guide.request.some((value: string) => value.includes("match_link_key")));
  assert(change.guide.examples.some((example: any) => example.arguments.target?.userAttributeName));
  const add = payload.tools.find((entry: any) => entry.name === "grist_add_structure");
  assert(add.guide.request.some((value: string) => value.includes("create_columns")));
  assert(add.guide.examples.some((example: any) => example.arguments.action === "copy_document_as_template"));
  assert(add.guide.actions.includes("copy_document"));
  assert(add.guide.examples.some((example: any) => example.arguments.action === "copy_document"));
  const ui = payload.tools.find((entry: any) => entry.name === "grist_change_ui");
  assert(ui.guide.constraints.some((value: string) =>
    /Omitting endDateColumnId, allDayColumnId or typeColumnId clears/.test(value)));
  const calendar = ui.guide.examples.find((example: any) => example.arguments.update?.calendarConfig);
  assert.deepEqual(calendar.arguments.update.calendarConfig, {
    titleColumnId: "Name", startDateColumnId: "Start", endDateColumnId: "End",
    allDayColumnId: "AllDay", typeColumnId: "Category"
  });
  const unknown = await help.callback({ tools: ["nonexistent_mcp_tool"] });
  assert.equal(unknown.isError, true);
  assert.doesNotMatch(JSON.stringify(payload), /private-token|example\\.com|sk-proj/i);
});

test("action-scoped help uses exact registered branches, including actionless requests", async () => {
  const registrations = capture(new Proxy({}, { get: () => { throw new Error("Help must not access Grist"); } }));
  const help = registrations.find(entry => entry.name === "grist_help")!;
  const schema = help.options.inputSchema!;
  const call = async (input: unknown) => {
    const result = await help.callback(schema.parse(input));
    if (result.isError) assert.fail(`Action help failed for ${JSON.stringify(input)}: ${result.content[0].text}`);
    return JSON.parse(result.content[0].text);
  };
  const full = await call({ tools: registrations.map(entry => entry.name) });
  const actionless = new Set(["grist_query", "grist_add_records", "grist_help"]);
  for (const entry of full.tools) {
    const registered = registrations.find(tool => tool.name === entry.name)!;
    const actions = [...(entry.guide.actions ?? []), ...(actionless.has(entry.name) ? [null] : [])];
    for (const action of actions) {
      const result = await call({ tools: [entry.name], action });
      assert.equal(result.contractVersion, "3");
      assert.equal(result.tool, entry.name);
      assert.equal(result.action, action);
      assert.deepEqual(result.semanticGuide, { tools: [entry.name] });
      assert.equal(result.inputSchema.additionalProperties, false);
      if (action === null) {
        if (entry.name !== "grist_help") assert.equal(result.inputSchema.properties.action, undefined);
      } else {
        assert.equal(result.inputSchema.properties.action.const, action);
      }
      for (const example of result.examples) {
        assert.equal(example.arguments.action ?? null, action);
        assert.deepEqual(registered.options.inputSchema!.parse(example.arguments), example.arguments);
      }
    }
  }
  const deleteColumns = await call({tools: ["grist_change_structure"], action: "delete_columns"});
  const whole = z.toJSONSchema(registrations.find(entry => entry.name === "grist_change_structure")!
    .options.inputSchema as z.ZodType, {io: "input"});
  assert(JSON.stringify(deleteColumns.inputSchema).length < JSON.stringify(whole).length / 4);
  const minimum = capture({}, {maxReadRecords: 1, maxWriteRecords: 1, maxSchemaItems: 1});
  const minimumHelp = minimum.find(entry => entry.name === "grist_help")!;
  const one = JSON.parse((await minimumHelp.callback({tools:["grist_add_records"],action:null})).content[0].text);
  assert.equal(one.inputSchema.properties.records.maxItems, 1);
  assert.throws(() => schema.parse({action:"delete_columns"}));
  assert.throws(() => schema.parse({tools:["grist_query","grist_inspect"],action:null}));
  assert.throws(() => schema.parse({tools:["grist_query"],action:7}));
  for (const input of [
    {tools:["grist_query"],action:"delete_columns"},
    {tools:["grist_inspect"],action:null},
    {tools:["not_a_tool"],action:"document"}
  ]) assert.equal((await help.callback(schema.parse(input))).isError, true);
});

test("ACL MCP schema exposes only bounded LinkKey names", async () => {
  const observed: unknown[] = [];
  const registrations = capture({
    changeAccessRuleGroup: async (
      documentId: string,
      target: unknown,
      mode: string,
      rules: unknown
    ) => {
      observed.push({ documentId, target, mode, rules });
      return { ok: true };
    }
  });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const valid = {
    action: "access_rule_group",
    documentId: "doc-1",
    mode: "create",
    target: { tableId: "Projects" },
    rules: [
      {
        condition: {
          kind: "match_link_key",
          operator: "equals",
          columnId: "ShareToken",
          linkKeyName: "StageToken"
        },
        permissions: { read: "allow", update: "unspecified" }
      }
    ]
  };
  await tool.callback(tool.options.inputSchema!.parse(valid));
  assert.equal(observed.length, 1);

  for (const linkKeyName of ["bad-name", "x".repeat(101)]) {
    assert.throws(
      () =>
        tool.options.inputSchema!.parse({
          ...valid,
          rules: [
            {
              ...valid.rules[0],
              condition: { ...valid.rules[0]!.condition, linkKeyName }
            }
          ]
        }),
      /LinkKey|Too big|100/i
    );
  }

  assert.throws(
    () =>
      tool.options.inputSchema!.parse({
        ...valid,
        rules: [
          {
            ...valid.rules[0],
            condition: {
              ...valid.rules[0]!.condition,
              linkKeyValue: "must-never-enter-the-contract"
            }
          }
        ]
      }),
    /Unrecognized key/i
  );
});


test("ACL MCP schema bounds finite composite conditions without free-form formulas", async () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const leaf = { kind: "user_access", operator: "equals", role: "owner" };
  const base = {
    action: "access_rule_group",
    documentId: "doc-1",
    mode: "create",
    target: { tableId: "Projects" }
  };
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    ...base,
    rules: [{
      condition,
      permissions: { read: "allow", update: "unspecified" }
    }]
  });
  assert.ok(parse({ kind: "all", conditions: [
    leaf,
    { kind: "not", condition: { kind: "match_link_key",
      operator: "equals", columnId: "ShareToken", linkKeyName: "StageToken" } }
  ] }));
  assert.throws(() => parse({
    kind: "any", conditions: [leaf]
  }), /Too small|2/i);
  assert.throws(() => parse({
    kind: "not", condition: { kind: "literal", value: "secret" }
  }), /Invalid|discriminator|kind/i);
  assert.throws(() => parse({
    kind: "all", aclFormula: "True", conditions: [leaf, leaf]
  }), /Unrecognized key/i);
  let tooDeep: unknown = leaf;
  for (let i = 0; i < 5; i++) {
    tooDeep = { kind: "not", condition: tooDeep };
  }
  assert.throws(() => parse(tooDeep));
});


test("ACL MCP schema accepts only explicit newRec on existing typed record matches", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const base = {
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" }
  };
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    ...base,
    rules: [{ condition, permissions: { read: "unspecified", update: "allow" } }]
  });
  assert.ok(parse({
    kind: "match_user", operator: "equals",
    record: "newRec", columnId: "OwnerEmail", userProperty: "Email"
  }));
  assert.ok(parse({
    kind: "match_link_key", operator: "equals",
    record: "newRec", columnId: "ShareToken", linkKeyName: "StageToken"
  }));
  assert.throws(() => parse({
    kind: "match_user", operator: "equals",
    record: "rec", columnId: "OwnerEmail", userProperty: "Email"
  }), /Invalid|literal|record/i);
  assert.throws(() => parse({
    kind: "match_link_key", operator: "equals",
    record: "other", columnId: "ShareToken", linkKeyName: "StageToken"
  }), /Invalid|literal|record/i);
  assert.throws(() => parse({
    kind: "match_link_key", operator: "equals",
    record: "newRec", columnId: "ShareToken", linkKeyName: "StageToken",
    value: "secret"
  }), /Unrecognized key/i);
});


test("ACL MCP schema exposes a strict, finite column_change leaf without raw record operands", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const base = {
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" }
  };
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    ...base,
    rules: [{
      condition, permissions: { read: "unspecified", update: "allow" }
    }]
  });
  const changed = { kind: "column_change", operator: "not_equals", columnId: "Status" };
  assert.ok(parse(changed));
  assert.ok(parse({ kind: "not", condition: changed }));
  for (const rejected of [
    { ...changed, record: "newRec" },
    { ...changed, columnId: "Status", value: "secret" },
    { ...changed, nativeFormula: "rec.Status != newRec.Status" },
    { ...changed, operator: "greater_than" },
    { ...changed, columnId: "" }
  ]) assert.throws(() => parse(rejected));
});

test("ACL MCP schema accepts only Bool values in bounded literal predicates", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const base = { action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" } };
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    ...base, rules: [{ condition, permissions: { read: "unspecified", update: "allow" } }]
  });
  const bool = { kind: "match_boolean", operator: "equals", columnId: "Enabled", value: true };
  assert.ok(parse(bool));
  assert.ok(parse({ ...bool, value: false, record: "newRec" }));
  assert.ok(parse({ kind: "not", condition: bool }));
  for (const invalid of [
    { ...bool, value: "True" },
    { ...bool, value: 1 },
    { ...bool, value: "private-token" },
    { ...bool, record: "rec" },
    { ...bool, record: "other" },
    { ...bool, aclFormula: "rec.Enabled == True" },
    { ...bool, columnId: "" },
    { ...bool, operator: "in" }
  ]) assert.throws(() => parse(invalid));
});


test("ACL MCP role membership is an exact finite built-in role set", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" },
    rules: [{ condition, permissions: { read: "deny", update: "unspecified" } }]
  });
  const roles = { kind: "user_access_membership", operator: "in",
    roles: ["viewer", "editor"] };
  assert.ok(parse(roles));
  assert.ok(parse({ ...roles, operator: "not_in", roles: ["owner", "editor", "viewer"] }));
  assert.ok(parse({ kind: "not", condition: roles }));
  for (const rejected of [
    { ...roles, roles: ["owner"] },
    { ...roles, roles: [] },
    { ...roles, roles: ["viewer", "viewer"] },
    { ...roles, roles: ["owner", "admin"] },
    { ...roles, roles: ["owner", "editor", "viewer", "editor"] },
    { ...roles, roles: "viewer, editor" },
    { ...roles, operator: "contains" },
    { ...roles, aclFormula: "user.Access in [OWNER, EDITOR]" },
    { ...roles, value: "secret" }
  ]) assert.throws(() => parse(rejected));
});


test("ACL MCP user login status accepts only closed boolean login predicates", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" },
    rules: [{ condition, permissions: { read: "deny", update: "unspecified" } }]
  });
  const login = { kind: "user_login_status", operator: "equals", value: true };
  assert.ok(parse(login));
  assert.ok(parse({ ...login, operator: "not_equals", value: false }));
  assert.ok(parse({ kind: "not", condition: login }));
  for (const bad of [
    { ...login, value: "True" },
    { ...login, value: "private-token" },
    { ...login, value: 1 },
    { ...login, operator: "in" },
    { ...login, userProperty: "SessionID" },
    { ...login, linkKeyName: "Secret" },
    { ...login, aclFormula: "user.IsLoggedIn == True" },
    { ...login, record: "newRec" }
  ]) assert.throws(() => parse(bad));
});

test("ACL MCP typed integer flags admit only zero/one on stable columns", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" },
    rules: [{ condition, permissions: { read: "unspecified", update: "deny" } }]
  });
  const flag = { kind: "match_integer_flag", operator: "equals", columnId: "UserId", value: 0 };
  assert.ok(parse(flag));
  assert.ok(parse({ ...flag, operator: "not_equals", value: 1, record: "newRec" }));
  assert.ok(parse({ kind: "not", condition: flag }));
  for (const invalid of [
    { ...flag, value: -1 }, { ...flag, value: 2 },
    { ...flag, value: 0.5 }, { ...flag, value: "0" },
    { ...flag, value: "private-token" }, { ...flag, value: true },
    { ...flag, operator: "in" }, { ...flag, columnId: "" },
    { ...flag, record: "rec" }, { ...flag, record: "other" },
    { ...flag, aclFormula: "rec.UserId == 0" }, { ...flag, linkKeyName: "Secret" }
  ]) assert.throws(() => parse(invalid));
});

test("ACL MCP empty-text check accepts no model-facing literal content", () => {
  const registrations = capture({ changeAccessRuleGroup: async () => ({ ok: true }) });
  const tool = registrations.find((entry) => entry.name === "grist_change_structure")!;
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" },
    rules: [{ condition, permissions: { read: "unspecified", update: "deny" } }]
  });
  const empty = { kind: "match_empty_text", operator: "equals", columnId: "OwnerEmail" };
  assert.ok(parse(empty));
  assert.ok(parse({ ...empty, operator: "not_equals", record: "newRec" }));
  assert.ok(parse({ kind: "not", condition: empty }));
  for (const invalid of [
    { ...empty, value: "" }, { ...empty, value: "private-token" },
    { ...empty, literal: "" }, { ...empty, aclFormula: "rec.OwnerEmail == ''" },
    { ...empty, operator: "in" }, { ...empty, columnId: "" },
    { ...empty, record: "rec" }, { ...empty, record: "other" },
    { ...empty, linkKeyName: "Secret" }
  ]) assert.throws(() => parse(invalid));
});

test("user-attribute mutations reuse the typed access_rule_group entry point", async () => {
  const observed: unknown[] = [];
  const registrations = capture({
    changeAccessRuleGroup: async (...args: unknown[]) => {
      observed.push(args);
      return { persistedDefinitionVerified: true };
    }
  });
  const tool = registrations.find(entry => entry.name === "grist_change_structure")!;
  const base = { action: "access_rule_group", documentId: "doc-1",
    mode: "create", target: { userAttributeName: "StageAccess" },
    definition: { tableId: "Projects", lookupColId: "ShareToken",
      source: { kind: "link_key", name: "StageToken" } } };
  const input = tool.options.inputSchema!.parse(base);
  await tool.callback(input);
  assert.equal(observed.length, 1);
  assert.deepEqual((observed[0] as unknown[])[4], base.definition);
  for (const forbidden of [
    { ...base, definition: { ...base.definition,
      source: { kind: "link_key", name: "bad-name" } } },
    { ...base, definition: { ...base.definition, charId: "PRIVATE" } },
    { ...base, definition: { ...base.definition,
      source: { kind: "literal", value: "PRIVATE" } } },
    { ...base, target: { ...base.target, linkKeyValue: "PRIVATE" } },
    { ...base, aclFormula: "True" },
    { ...base, target: { userAttributeName: "bad-name" } }
  ]) assert.throws(() => tool.options.inputSchema!.parse(forbidden));
  assert.ok(tool.options.inputSchema!.parse({
    ...base, mode: "delete", definition: undefined
  }));
});


test("typed ACL user-attribute references carry identifiers only, never row values or formulas", async () => {
  const recorded: unknown[] = [];
  const registrations = capture({
    changeAccessRuleGroup: async (...args: unknown[]) => {
      recorded.push(args);
      return { persistedDefinitionVerified: true, effectiveEnforcementVerified: false };
    }
  });
  const tool = registrations.find(item => item.name === "grist_change_structure")!;
  const condition = { kind: "match_user_attribute", operator: "equals",
    columnId: "OwnerEmail", attributeName: "Mentor", attributeColumnId: "OwnerEmail" };
  const base = {
    action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" },
    rules: [{ condition, permissions: { read: "allow", update: "unspecified" } }]
  };
  const parsed = tool.options.inputSchema!.parse(base);
  await tool.callback(parsed);
  assert.equal(recorded.length, 1);
  assert.deepEqual((recorded[0] as any[])[3], base.rules);
  for (const forbidden of [
    { ...condition, attributeName: "Mentor.Name/Secret" },
    { ...condition, attributeColumnId: "Role.Email" },
    { ...condition, linkKeyValue: "PRIVATE" },
    { ...condition, attributeValue: "PRIVATE" },
    { ...condition, rawFormula: "user.Mentor.Role == 'PRIVATE'" },
    { ...condition, record: "oldRec" },
    { ...condition, operator: "contains" },
    { ...condition, attributeName: "x".repeat(101) }
  ]) {
    assert.throws(() => tool.options.inputSchema!.parse({
      ...base, rules: [{ ...base.rules[0], condition: forbidden }]
    }));
  }
  assert.ok(tool.options.inputSchema!.parse({
    ...base, rules: [{ ...base.rules[0],
      condition: { ...condition, record: "newRec" } }]
  }));
});

test("create_tables schema refuses missing or empty column arrays", () => {
  const registration = capture().find((entry) => entry.name === "grist_add_structure")!;
  const input = { action: "create_tables", documentId: "doc-1" };
  assert.throws(() => registration.options.inputSchema!.parse({ ...input, tables: [{ id: "Missing" }] }));
  assert.throws(() => registration.options.inputSchema!.parse({ ...input, tables: [{ id: "Empty", columns: [] }] }));
  assert.deepEqual(registration.options.inputSchema!.parse({
    ...input, tables: [{ id: "Valid", columns: [{ id: "Name" }] }]
  }).tables, [{ id: "Valid", columns: [{ id: "Name" }] }]);
});

test("create_tables and create_columns reject ignored metadata before dispatch", () => {
  const add = capture().find((entry) => entry.name === "grist_add_structure")!;
  const change = capture().find((entry) => entry.name === "grist_change_structure")!;
  const effective = { type: "Text", label: "Short name", isFormula: false, formula: "", widgetOptions: "{}" };
  const valid = { id: "Name", fields: effective };
  const common = { documentId: "doc-1" };
  const table = (column: unknown) => ({ ...common, action: "create_tables", tables: [{ id: "People", columns: [column] }] });
  const column = (item: unknown) => ({ ...common, action: "create_columns", tableId: "People", columns: [item] });
  assert.deepEqual(add.options.inputSchema!.parse(table(valid)).tables[0].columns[0], valid);
  assert.deepEqual(add.options.inputSchema!.parse(column(valid)).columns[0], valid);
  for (const metadata of [{ description: "Ignored" }, { visibleColumnId: "Display" }]) {
    for (const request of [table({ ...valid, fields: { ...effective, ...metadata } }),
      column({ ...valid, fields: { ...effective, ...metadata } })]) {
      assert.throws(() => add.options.inputSchema!.parse(request));
    }
  }
  const update = {
    ...common, action: "update_columns", tableId: "People",
    columns: [{ id: "Name", fields: { description: "Updated", visibleColumnId: "Display" } }]
  };
  assert.deepEqual(change.options.inputSchema!.parse(update).columns, update.columns);
});

test("ACL schema advertises compact shared finite definitions and retains depth/strictness", () => {
  const tool = capture().find((entry) => entry.name === "grist_change_structure")!;
  const json = z.toJSONSchema(tool.options.inputSchema as z.ZodType, { io: "input" });
  const bytes = Buffer.byteLength(JSON.stringify(json), "utf8");
  // Was ~471 KB at this tool alone. Budget retains headroom for other actions.
  assert(bytes < 60_000, `ACL tool schema expanded to ${bytes} bytes`);
  const refs = new Set<string>();
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item !== null && typeof item === "object") {
      for (const [key, value] of Object.entries(item)) {
        if (key === "$ref") {
          assert.equal(typeof value, "string");
          refs.add(value as string);
        } else {
          visit(value);
        }
      }
    }
  };
  visit(json);
  assert(refs.size > 0, "shared ACL condition depths must have local refs");
  for (const ref of refs) {
    assert(ref.startsWith("#/$defs/"), `external or nonlocal schema reference: ${ref}`);
    const id = ref.slice("#/$defs/".length).replace(/~1/g, "/").replace(/~0/g, "~");
    assert(Object.hasOwn((json as { $defs?: Record<string, unknown> }).$defs ?? {}, id),
      `unresolved MCP reference ${ref}`);
  }

  const base = { action: "access_rule_group", documentId: "doc-1", mode: "create",
    target: { tableId: "Projects" } };
  const leaf = { kind: "match_link_key", operator: "equals", columnId: "Token",
    linkKeyName: "StageToken" };
  let deepest: unknown = leaf;
  for (let depth = 0; depth < 4; depth++) deepest = { kind: "not", condition: deepest };
  const parse = (condition: unknown) => tool.options.inputSchema!.parse({
    ...base, rules: [{ condition, permissions: { read: "unspecified", update: "allow" } }]
  });
  assert.ok(parse(deepest));
  assert.throws(() => parse({ kind: "not", condition: deepest }));
  assert.throws(() => parse({ kind: "any", conditions: [leaf] }));
  assert.throws(() => parse({ kind: "not", condition: { ...leaf, linkKeyValue: "SECRET" } }));
});

test("local ACL patch accepts a typed expected rule and permissions, not native selectors", async () => {
  const observed: unknown[][] = [];
  const tool = capture({patchAccessRule: async (...args: unknown[]) => {
    observed.push(args);
    return {changed: true};
  }}).find(entry => entry.name === "grist_change_structure")!;
  const input = {action: "patch_access_rule_permissions", documentId: "doc-1",
    target: {tableId: "Projects"},
    expected: {condition: {kind: "user_access", operator: "equals", role: "viewer"},
      permissions: {read: "allow", update: "unspecified"}},
    permissions: {read: "deny", update: "unspecified"}};
  await tool.callback(tool.options.inputSchema!.parse(input));
  assert.deepEqual(observed, [[input.documentId, input.target, input.expected, {permissions: input.permissions}]]);
  assert.throws(() => tool.options.inputSchema!.parse({...input, ruleId: 1}));
  assert.throws(() => tool.options.inputSchema!.parse({...input, target: {userAttributeName: "Mentor"}}));
  assert.throws(() => tool.options.inputSchema!.parse({...input, permissions: {...input.permissions, schema: "allow"}}));
  const {permissions, ...rest} = input;
  const conditionInput = {...rest, action: "patch_access_rule_condition",
    condition: {kind: "user_access", operator: "equals", role: "editor"}};
  await tool.callback(tool.options.inputSchema!.parse(conditionInput));
  assert.deepEqual(observed[1], [input.documentId, input.target, input.expected, {condition: conditionInput.condition}]);
  assert.throws(() => tool.options.inputSchema!.parse({...conditionInput, permissions}));
  assert.throws(() => tool.options.inputSchema!.parse({...conditionInput, condition: "user.Access == EDITOR"}));
  const swapInput = {...rest, action: "swap_access_rule_order",
    swapWith: {...input.expected, condition: conditionInput.condition}};
  await tool.callback(tool.options.inputSchema!.parse(swapInput));
  assert.deepEqual(observed[2], [input.documentId, input.target, input.expected, {swapWith: swapInput.swapWith}]);
  assert.throws(() => tool.options.inputSchema!.parse({...swapInput, rulePos: 3}));
  assert.throws(() => tool.options.inputSchema!.parse({...swapInput, swapWith: {ruleId: 3}}));
  const removal = {...rest, action: "remove_access_rule"};
  await tool.callback(tool.options.inputSchema!.parse(removal));
  assert.deepEqual(observed[3], [input.documentId, input.target, input.expected, {remove: true}]);
  assert.throws(() => tool.options.inputSchema!.parse({...removal, ruleId: 3}));
  assert.throws(() => tool.options.inputSchema!.parse({...removal, expected: undefined}));
  const insertion = {...rest, action: "insert_access_rule_before", rule: {...input.expected, permissions}};
  await tool.callback(tool.options.inputSchema!.parse(insertion));
  assert.deepEqual(observed[4], [input.documentId, input.target, input.expected, {insertBefore: insertion.rule}]);
  assert.throws(() => tool.options.inputSchema!.parse({...insertion, rulePos: 3}));
  assert.throws(() => tool.options.inputSchema!.parse({...insertion, rule: {aclFormula: "True"}}));
});

test("native record observation is a closed read-only query action", async () => {
  const calls: unknown[] = [];
  const tool = capture({observeRecordAccess: async (...args: unknown[]) => { calls.push(args); return {}; }})
    .find(entry => entry.name === "grist_query")!;
  const schema = tool.options.inputSchema!;
  const request = {action: "observe_record_access", documentId: "doc-1", tableId: "Items", recordId: 7};
  await tool.callback(schema.parse(request));
  await tool.callback(schema.parse({...request, columnId: "Secret"}));
  await tool.callback(schema.parse({...request, columnId: "Secret", controlRecordId: 8}));
  assert.deepEqual(calls, [["doc-1", "Items", 7, undefined, undefined],
    ["doc-1", "Items", 7, "Secret", undefined], ["doc-1", "Items", 7, "Secret", 8]]);
  for (const invalid of [
    {...request, columnId: "id"}, {...request, columnId: "_grist_Secret"},
    {...request, columnId: "gristHelper_Display"}, {...request, columnId: "secret=value"},
    {...request, controlRecordId: 0}, {...request, controlRecordId: "8"},
    {...request, role: "owner"}, {...request, linkKeys: {}}, {...request, filter: {id: [8]}},
    {...request, documentId: "https://example.invalid/doc/doc-1?secret_=private"}, {...request, recordId: 0}
  ]) assert.throws(() => schema.parse(invalid));
  assert.equal(tool.options.annotations?.readOnlyHint, true);
});

test("ACL resource retarget accepts only an explicit column group and complete typed rules", async () => {
  const calls: unknown[][] = [];
  const tool = capture({retargetAccessRuleColumns: async (...args: unknown[]) => { calls.push(args); return {}; }})
    .find(entry => entry.name === "grist_change_structure")!;
  const request = {action: "retarget_access_rule_columns", documentId: "doc-1",
    target: {tableId: "Projects", columnIds: ["Title"]},
    expectedRules: [{condition: {kind: "everyone"}, permissions: {read: "deny", update: "unspecified"}}],
    newColumnIds: ["OwnerEmail"]};
  await tool.callback(tool.options.inputSchema!.parse(request));
  assert.deepEqual(calls, [[request.documentId, request.target, request.expectedRules, request.newColumnIds]]);
  for (const invalid of [{...request, target: {tableId: "Projects"}},
    {...request, newColumnIds: []}, {...request, newColumnIds: ["Title", "Title"]},
    {...request, expectedRules: []}, {...request, resourceId: 3},
    {...request, expectedRules: [{aclFormula: "True"}]}]) {
    assert.throws(() => tool.options.inputSchema!.parse(invalid));
  }
});

test("ordinary formula inspection dispatch is bounded and excludes private identities", async () => {
  const calls: unknown[] = [];
  const registration = capture({
    inspectColumnFormula: async (...args: unknown[]) => {calls.push(args);return {};}
  }).find(entry=>entry.name==="grist_inspect")!;
  const schema = registration.options.inputSchema!;
  const input = {action:"column_formula",documentId:"doc-1",tableId:"Items",columnId:"Total",
    includeDependencies:true,recordIds:[1,2]};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc-1","Items","Total",true,[1,2]]]);
  for (const columnId of ["gristHelper_Secret","_grist_Foo","manualSort","id"]) {
    assert.throws(()=>schema.parse({...input,columnId}));
  }
  assert.throws(()=>schema.parse({...input,recordIds:[1,1]}));
  assert.throws(()=>schema.parse({...input,recordIds:[1,2,3,4,5,6,7,8,9]}));
  assert.throws(()=>schema.parse({...input,formula:"1"}));
});

test("trigger policy mutation accepts only stable bounded explicit mode and dependency inputs", async () => {
  const calls: unknown[] = [];
  const registration = capture({
    replaceColumnFormula: async (...args: unknown[]) => {calls.push(args);return {};}
  }).find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema!;
  const input={action:"replace_column_formula",documentId:"doc-1",tableId:"Items",columnId:"Trigger",
    formula:"$Code",formulaKind:"trigger",recalculation:{mode:"default",dependencyColumnIds:["Code","Trigger"]}};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc-1","Items","Trigger","$Code","trigger",input.recalculation]]);
  for (const invalid of [
    {...input,formulaKind:"calculated"},
    {...input,columnId:"gristHelper_Private"},
    {...input,recalculation:{mode:"never",dependencyColumnIds:["Code"]}},
    {...input,recalculation:{mode:"default",dependencyColumnIds:["Code","Code"]}},
    {...input,recalculation:{mode:"default",dependencyColumnIds:["id"]}},
    {...input,recalculation:{mode:"default",dependencyColumnIds:["Code"],recalcDeps:["L",1]}}
  ]) assert.throws(()=>schema.parse(invalid));
});

test("trigger creation shares policy validation and preserves legacy input",async()=>{
  const calls:unknown[]=[];
  const registration=capture({ensureColumns:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_add_structure")!;
  const schema=registration.options.inputSchema!;
  const fields={type:"Numeric",isFormula:false,formula:"$A+$B",recalculation:{mode:"default",dependencyColumnIds:["A","B"]}};
  const input={action:"ensure_columns",documentId:"doc-1",tableId:"Items",columns:[{id:"Total",fields}]};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc-1","Items",input.columns,{preview:false}]]);
  for(const policy of [{mode:"default",dependencyColumnIds:["Total"]},
    {mode:"never",dependencyColumnIds:["A"]},{mode:"default",dependencyColumnIds:["A","A"]}]) {
    assert.throws(()=>schema.parse({...input,columns:[{id:"Total",fields:{...fields,recalculation:policy}}]}));
  }
  assert.throws(()=>schema.parse({...input,columns:[{id:"Total",fields:{...fields,recalculateOnColumnId:"A"}}]}));
  const {recalculation:_policy,...legacy}=fields;
  schema.parse({...input,columns:[{id:"Total",fields:{...legacy,type:"Text",recalculateOnColumnId:"A"}}]});
});


test("common choice inspection and confirmed retirement are closed MCP actions",async()=>{
  const calls:unknown[]=[];
  const registrations=capture({
    inspectChoiceOptions:async(...args:unknown[])=>{calls.push(args);return {};},
    removeChoiceOption:async(...args:unknown[])=>{calls.push(args);return {};}
  });
  const inspect=registrations.find(entry=>entry.name==="grist_inspect")!;
  const write=registrations.find(entry=>entry.name==="grist_change_structure")!;
  const readInput={action:"choice_options",documentId:"doc-1",tableId:"Items",columnId:"Status"};
  const writeInput={...readInput,action:"remove_choice_option",label:"Old",confirmRemoveChoice:true};
  await inspect.callback(inspect.options.inputSchema!.parse(readInput));
  await write.callback(write.options.inputSchema!.parse(writeInput));
  assert.deepEqual(calls,[["doc-1","Items","Status"],["doc-1","Items","Status","Old",true]]);
  await inspect.callback(inspect.options.inputSchema!.parse({...readInput,widgetId:7}));
  await write.callback(write.options.inputSchema!.parse({...writeInput,widgetId:7}));
  assert.deepEqual(calls.slice(2),[["doc-1","Items","Status",7],["doc-1","Items","Status","Old",true,7]]);
  assert.throws(()=>inspect.options.inputSchema!.parse({...readInput,widgetId:0}));
  for(const columnId of ["id","gristHelper_Private","_grist_Secret"]) {
    assert.throws(()=>inspect.options.inputSchema!.parse({...readInput,columnId}));
    assert.throws(()=>write.options.inputSchema!.parse({...writeInput,columnId}));
  }
  assert.throws(()=>write.options.inputSchema!.parse({...writeInput,confirmRemoveChoice:false}));
  assert.throws(()=>write.options.inputSchema!.parse({...writeInput,label:" Old"}));
  assert.throws(()=>write.options.inputSchema!.parse({...writeInput,renameTo:"New"}));
});


test("scalar formatting actions accept only closed patterns and stable presentation targets",async()=>{
  const calls:unknown[]=[];
  const registrations=capture({
    inspectFormatOptions:async(...args:unknown[])=>{calls.push(args);return {};},
    patchFormatOptions:async(...args:unknown[])=>{calls.push(args);return {};}
  });
  const inspect=registrations.find(entry=>entry.name==="grist_inspect")!;
  const write=registrations.find(entry=>entry.name==="grist_change_structure")!;
  const readInput={action:"format_options",documentId:"doc-1",tableId:"Items",columnId:"Value",widgetId:7};
  const writeInput={...readInput,action:"patch_format_options",update:{dateFormat:"YYYY"}};
  await inspect.callback(inspect.options.inputSchema!.parse(readInput));
  await write.callback(write.options.inputSchema!.parse(writeInput));
  assert.deepEqual(calls,[["doc-1","Items","Value",7],["doc-1","Items","Value",{dateFormat:"YYYY"},7]]);
  for(const update of [{},{decimals:21},{numMode:"raw"},{dateFormat:"unbounded arbitrary pattern"},{type:"Date"},{widgetOptions:"{}"}]) {
    assert.throws(()=>write.options.inputSchema!.parse({...writeInput,update}));
  }
  assert.throws(()=>inspect.options.inputSchema!.parse({...readInput,columnId:"gristHelper_Private"}));
});


test("field presentation source is explicit and discarding local settings requires confirmation",async()=>{
  const calls:unknown[]=[];
  const registrations=capture({
    inspectFieldPresentationSource:async(...args:unknown[])=>{calls.push(args);return {};},
    setFieldPresentationSource:async(...args:unknown[])=>{calls.push(args);return {};}
  });
  const inspect=registrations.find(entry=>entry.name==="grist_inspect")!;
  const write=registrations.find(entry=>entry.name==="grist_change_structure")!;
  const target={documentId:"doc-1",tableId:"Items",columnId:"Value",widgetId:7};
  await inspect.callback(inspect.options.inputSchema!.parse({...target,action:"field_presentation_source"}));
  const request={...target,action:"set_field_presentation_source",change:{source:"field"}};
  await write.callback(write.options.inputSchema!.parse(request));
  assert.deepEqual(calls,[["doc-1","Items","Value",7],["doc-1","Items","Value",7,{source:"field"}]]);
  await write.callback(write.options.inputSchema!.parse({...request,change:{source:"field",confirmExcludeInheritedRules:true}}));
  assert.deepEqual(calls.at(-1),["doc-1","Items","Value",7,{source:"field",confirmExcludeInheritedRules:true}]);
  await write.callback(write.options.inputSchema!.parse({...request,preview:true}));
  assert.deepEqual(calls.at(-1),["doc-1","Items","Value",7,{source:"field"},{preview:true}]);
  await write.callback(write.options.inputSchema!.parse({...request,change:{source:"column",confirmDiscardLocal:true},preview:true}));
  assert.deepEqual(calls.at(-1),["doc-1","Items","Value",7,{source:"column",confirmDiscardLocal:true},{preview:true}]);
  for(const preview of [false,"true",1])assert.throws(()=>write.options.inputSchema!.parse({...request,preview}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,preview:true,change:{source:"column"}}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,preview:true,columnId:"gristHelper_Private"}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,change:{source:"field",confirmExcludeInheritedRules:false}}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,change:{source:"column"}}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,change:{source:"field",widgetOptions:"{}"}}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,widgetId:0}));
});


test("base appearance actions expose only closed differential fields",async()=>{
  const calls:unknown[]=[];
  const registrations=capture({
    inspectAppearanceOptions:async(...args:unknown[])=>{calls.push(args);return {};},
    patchAppearanceOptions:async(...args:unknown[])=>{calls.push(args);return {};}
  });
  const inspect=registrations.find(entry=>entry.name==="grist_inspect")!;
  const write=registrations.find(entry=>entry.name==="grist_change_structure")!;
  const target={documentId:"doc-1",tableId:"Items",columnId:"Value",widgetId:7};
  await inspect.callback(inspect.options.inputSchema!.parse({...target,action:"appearance_options"}));
  const request={...target,action:"patch_appearance_options",update:{wrap:true,headerFillColor:"#123456",fontBold:null}};
  await write.callback(write.options.inputSchema!.parse(request));
  assert.deepEqual(calls,[["doc-1","Items","Value",7],["doc-1","Items","Value",request.update,7]]);
  for(const update of [{},{fillColor:"red"},{alignment:"justify"},{widgetOptions:"{}"},{rulesOptions:[]},{fontBold:1}]){
    assert.throws(()=>write.options.inputSchema!.parse({...request,update}));
  }
});


test("saved date filters accept bounded native relative periods without accepting arbitrary filters",()=>{
  const registrations=capture({});
  const write=registrations.find(entry=>entry.name==="grist_change_ui")!;
  const request={action:"update_widget",documentId:"doc-1",pageId:1,widgetId:7,
    update:{filters:[{columnId:"Day",mode:"range",min:[{quantity:-7,unit:"day"}],max:[{quantity:0,unit:"day"}]}]}};
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  for(const min of [[],[{quantity:0,unit:"hour"}],[{quantity:3661,unit:"day"}],
    [{quantity:0,unit:"week"},{quantity:1,unit:"week"}],[{quantity:0,unit:"day",raw:"private"}]]) {
    assert.throws(()=>write.options.inputSchema!.parse({...request,update:{filters:[{columnId:"Day",mode:"range",min}]}}));
  }
});


test("chart role configuration is a separate closed stable-ID intention",()=>{
  const write=capture({}).find(entry=>entry.name==="grist_change_ui")!;
  const request={action:"update_widget",documentId:"doc-1",pageId:1,widgetId:7,
    update:{chartConfig:{xColumnId:"Category",seriesColumnIds:["Amount"],splitColumnId:"Group"}}};
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  const count={...request,update:{chartConfig:{xColumnId:"Category",seriesColumnIds:[]}}};
  assert.deepEqual(write.options.inputSchema!.parse(count),count);
  const scatter={...request,update:{chartConfig:{labelColumnId:"Category",xColumnId:"X",seriesColumnIds:["Amount"]}}};
  assert.deepEqual(write.options.inputSchema!.parse(scatter),scatter);
  for(const update of [{...request.update,chartType:"line"},{...request.update,visibleFields:[]},
    {chartConfig:{xColumnId:"Category",seriesColumnIds:["Amount"],labelColumnId:"Category"}},
    {chartConfig:{xColumnId:"Category",seriesColumnIds:["Category"]}},
    {chartConfig:{xColumnId:"gristHelper_Private",seriesColumnIds:["Amount"]}},
    {chartConfig:{...request.update.chartConfig,rawOptions:"{}"}}]) {
    assert.throws(()=>write.options.inputSchema!.parse({...request,update}));
  }
});


test("chart appearance is a separate closed differential intention",()=>{
  const write=capture({}).find(entry=>entry.name==="grist_change_ui")!;
  const request={action:"update_widget",documentId:"doc-1",pageId:1,widgetId:7,
    update:{chartAppearance:{orientation:"h",stacked:false,logYAxis:null}}};
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  for(const update of [{...request.update,chartType:"line"},
    {...request.update,chartConfig:{xColumnId:"A",seriesColumnIds:["B"]}},
    {chartAppearance:{}},{chartAppearance:{donutHoleSize:1}},{chartAppearance:{textSize:97}},
    {chartAppearance:{orientation:"horizontal"}},{chartAppearance:{errorBars:"symmetric"}}])
    assert.throws(()=>write.options.inputSchema!.parse({...request,update}));
});


test("native reciprocal relation intentions are closed and explicit",()=>{
  const registrations=capture({});
  const inspect=registrations.find(entry=>entry.name==="grist_inspect")!;
  const write=registrations.find(entry=>entry.name==="grist_change_structure")!;
  const identity={documentId:"doc-1",tableId:"Children",columnId:"Parent"};
  const request={action:"ensure_reverse_reference",...identity,targetTableId:"Parents",confirmBidirectional:true};
  assert.deepEqual(inspect.options.inputSchema!.parse({action:"reference_relation",...identity}),{action:"reference_relation",...identity});
  const observe={action:"reference_relation",...identity,pairs:[{sourceRecordId:1,targetRecordId:2}]};
  assert.deepEqual(inspect.options.inputSchema!.parse(observe),observe);
  for(const pairs of [[],[{sourceRecordId:0,targetRecordId:2}],
    [{sourceRecordId:1,targetRecordId:2,raw:true}],[observe.pairs[0],observe.pairs[0]]])
    assert.throws(()=>inspect.options.inputSchema!.parse({...observe,pairs}));
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  for(const bad of [{...request,confirmBidirectional:false},{...request,columnId:"gristHelper_Private"},
    {...request,rawAction:["AddReverseColumn"]}])assert.throws(()=>write.options.inputSchema!.parse(bad));
});

test("summary qualification uses closed bounded pairs and public summary identity",()=>{
  const inspect=capture({}).find(entry=>entry.name==="grist_inspect")!;
  const request={action:"summary_group",documentId:"doc-1",tableId:"Orders_summary_Region",
    pairs:[{sourceRecordId:1,targetRecordId:2}]};
  assert.deepEqual(inspect.options.inputSchema!.parse(request),request);
  for(const bad of [{...request,tableId:"_grist_Tables"},{...request,pairs:[]},
    {...request,pairs:[request.pairs[0],request.pairs[0]]},{...request,columnId:"group"},
    {...request,pairs:[{sourceRecordId:1,targetRecordId:2,hidden:true}]}])
    assert.throws(()=>inspect.options.inputSchema!.parse(bad));
});

test("frozen grid prefix is an explicit standalone stable-ID intention",()=>{
  const write=capture({}).find(entry=>entry.name==="grist_change_ui")!;
  const request={action:"update_widget",documentId:"doc-1",pageId:1,widgetId:7,
    update:{gridOptions:{frozenColumnIds:["A","B"]}}};
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  assert.doesNotThrow(()=>write.options.inputSchema!.parse({...request,update:{gridOptions:{frozenColumnIds:[]}}}));
  for(const update of [{gridOptions:{numFrozen:2}},{gridOptions:{frozenColumnIds:["A","A"]}},
    {gridOptions:{frozenColumnIds:["gristHelper_Private"]}},{...request.update,visibleFields:[]},
    {...request.update,sort:[]}])
    assert.throws(()=>write.options.inputSchema!.parse({...request,update}));
});

test("row height uses a closed bounded mode and standalone grid intention",()=>{
  const write=capture({}).find(entry=>entry.name==="grist_change_ui")!;
  const request={action:"update_widget",documentId:"doc-1",pageId:1,widgetId:7,
    update:{gridOptions:{rowHeight:{mode:"uniform",lines:3}}}};
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  assert.doesNotThrow(()=>write.options.inputSchema!.parse({...request,update:{gridOptions:{rowHeight:{mode:"auto"}}}}));
  for(const rowHeight of [{mode:"auto",lines:0},{mode:"limited",lines:0},{mode:"uniform",lines:101},
    {mode:"uniform",lines:2.5},{mode:"pixels",lines:5},{mode:"limited",lines:3,raw:true}])
    assert.throws(()=>write.options.inputSchema!.parse({...request,update:{gridOptions:{rowHeight}}}));
  assert.throws(()=>write.options.inputSchema!.parse({...request,update:{...request.update,visibleFields:[]}}));
});


test("incoming dependency sets accept only distinct bounded public targets",async()=>{
  const calls:unknown[][]=[];
  const inspect=capture({inspectColumnDependencySet:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_inspect")!;
  const schema=inspect.options.inputSchema!;
  const targets=[{tableId:"Items",columnId:"Name"},{tableId:"Other",columnId:"Name"}];
  const request={action:"column_dependency_set",documentId:"doc-1",targets};
  assert.deepEqual(schema.parse(request),request);
  await inspect.callback(schema.parse(request));
  assert.deepEqual(calls,[["doc-1",targets]]);
  for(const bad of [{...request,targets:[]},{...request,targets:[targets[0]]},
    {...request,targets:[targets[0],targets[0]]},{...request,targets:[targets[0],{tableId:"Items",columnId:"gristHelper_Private"}]},
    {...request,targets:[targets[0],{tableId:"_grist_Tables",columnId:"Name"}]},
    {...request,targets:[targets[0],{...targets[1],raw:true}]},{...request,columnId:"Name"},
    {...request,targets:Array.from({length:9},(_,i)=>({tableId:"Items",columnId:"C"+i}))}])
    assert.throws(()=>schema.parse(bad));
});

test("incoming dependencies accept only a closed public column target",()=>{
  const inspect=capture({}).find(entry=>entry.name==="grist_inspect")!;
  const request={action:"column_dependencies",documentId:"doc-1",tableId:"Items",columnId:"Name"};
  assert.deepEqual(inspect.options.inputSchema!.parse(request),request);
  for(const bad of [{...request,columnId:"gristHelper_Private"},{...request,tableId:"_grist_Tables"},
    {...request,raw:true}]) assert.throws(()=>inspect.options.inputSchema!.parse(bad));
});


test("reconciliation request schemas accept bounded native choice, reference and temporal encodings",()=>{
  const schema=capture({}).find(entry=>entry.name==="grist_change_records")!.options.inputSchema!;
  const request={action:"reconcile_record",documentId:"doc",tableId:"Items",recordId:1,
    expected:{Tags:["L","A","B"]},fields:{Tags:["L"]}};
  assert.deepEqual(schema.parse(request),request);
  const batch={action:"reconcile_records",documentId:"doc",tableId:"Items",
    records:[{recordId:1,expected:request.expected,fields:request.fields},
      {recordId:2,expected:{Tags:["L"]},fields:{Tags:["L","B","A"]}}]};
  assert.deepEqual(schema.parse(batch),batch);
  const sparse={...batch,records:[batch.records[0]!,
    {recordId:2,expected:{Qty:1},fields:{Qty:2}}]};
  assert.deepEqual(schema.parse(sparse),sparse);
  const fields=Object.fromEntries(Array.from({length:32},(_,i)=>["Col"+i,i]));
  assert.throws(()=>schema.parse({...batch,records:[
    {recordId:1,expected:fields,fields},sparse.records[1]
  ]}));
  const ref={...request,expected:{Tags:["R","Items",0]},fields:{Tags:["R","Items",1]}};
  assert.deepEqual(schema.parse(ref),ref);
  const refs={...request,expected:{Tags:["r","Items",[1,2]]},fields:{Tags:["r","Items",[]]}};
  assert.deepEqual(schema.parse(refs),refs);
  const date={...request,expected:{Tags:["d",-86400]},fields:{Tags:null}};
  assert.deepEqual(schema.parse(date),date);
  const time={...request,expected:{Tags:null},fields:{Tags:["D",1774747800.25,"Europe/Paris"]}};
  assert.deepEqual(schema.parse(time),time);
  for(const value of [["d",253402300800],["d",-62135596801],["d",0,"UTC"],
    ["D",0,""],["D",0,"Europe/Paris "],["D",0],["D",0,"A".repeat(129)]]){
    assert.throws(()=>schema.parse({...request,fields:{Tags:value}}));
  }
  for(const value of [[],["L","A","A"],["L",5],["L",["L","A"]],["L",""],["C"],["E","error"],
    ["r","Items",[0]],["r","Items",[1,1]],["R","Items",-1],["R","_grist_Tables",1],["L","x".repeat(121)],["L",...Array.from({length:65},(_,i)=>String(i))]]){
    assert.throws(()=>schema.parse({...request,fields:{Tags:value}}));
  }
});

test("verified deletion exposes only bounded exact expected fields and known row IDs",()=>{
  const schema=capture({}).find(entry=>entry.name==="grist_change_records")!.options.inputSchema!;
  const request={action:"delete_verified_records",documentId:"doc",tableId:"Items",records:[
    {recordId:9,expected:{Date:["d",0]}},{recordId:7,expected:{Name:"A"}}]};
  assert.deepEqual(schema.parse(request),request);
  for(const records of [[],[{recordId:1,expected:{}}],[{recordId:1,expected:{Name:["C"]}}],
    [{recordId:1,expected:{Name:"A"},fields:{Name:"B"}}],[request.records[0],request.records[0]],
    Array.from({length:17},(_,i)=>({recordId:i+1,expected:{Name:"A"}})),
    [{recordId:1,expected:Object.fromEntries(Array.from({length:32},(_,i)=>["Col"+i,i]))},{recordId:2,expected:{Extra:1}}]])
    assert.equal(schema.safeParse({...request,records}).success,false);
});

test("explicit query projection is bounded and retains the legacy query shape",()=>{
  const schema=capture({}).find(entry=>entry.name==="grist_query")!.options.inputSchema!;
  const request={documentId:"doc",tableId:"Items",limit:2};
  assert.deepEqual(schema.parse(request),request);
  for(const columnIds of [[],["Name","Qty"]])
    assert.deepEqual(schema.parse({...request,columnIds}),{...request,columnIds});
  for(const columnIds of [["id"],["_grist_Secret"],["gristHelper_Display"],["Name","Name"],Array.from({length:33},(_,i)=>"Col"+i)])
    assert.equal(schema.safeParse({...request,columnIds}).success,false);
  assert.equal(schema.safeParse({...request,columnIds:[],hidden:true}).success,false);
});

test("native conditional matching is explicit and bounded to a typed conjunction",()=>{
  const schema=capture({}).find(entry=>entry.name==="grist_change_records")!.options.inputSchema!;
  const request={action:"reconcile_record",documentId:"doc",tableId:"Items",recordId:7,
    expected:{Name:"A"},fields:{Name:"B"},requireNativeMatch:true};
  assert.deepEqual(schema.parse(request),request);
  const ref={...request,expected:{Target:["R","Targets",1]},fields:{Target:["R","Targets",2]}};
  assert.deepEqual(schema.parse(ref),ref);
  for(const bad of [2,["R","Other",2],["R","Targets",0],["R","Targets",2147483648],["r","Targets",[2]]])
    assert.equal(schema.safeParse({...ref,fields:{Target:bad}}).success,false);
  const conjunction={...request,expected:{Name:"A",Other:"C"},fields:{Name:"B",Other:"D"}};
  assert.deepEqual(schema.parse(conjunction),conjunction);
  const oversized=Object.fromEntries(Array.from({length:9},(_,i)=>["C"+i,"x"]));
  const mixed={...request,expected:{Name:"A",Flag:false,Qty:1},fields:{Name:"B",Flag:true,Qty:2}};
  assert.deepEqual(schema.parse(mixed),mixed);
  for(const invalid of [{...request,requireNativeMatch:false},{...request,expected:{Name:1},fields:{Name:"2"}},
    {...request,expected:oversized,fields:oversized},
    {...request,expected:{Name:"A",Other:"C"},fields:{Name:"B",Other:2}},
    {...request,expected:{sort_by:"A"},fields:{sort_by:"B"}},
    {...request,expected:{order_by:"A"},fields:{order_by:"B"}}])
    assert.equal(schema.safeParse(invalid).success,false);
  const batch={action:"reconcile_records",documentId:"doc",tableId:"Items",requireNativeMatch:true,records:[
    {recordId:7,expected:{Name:"A"},fields:{Name:"B"}},{recordId:8,expected:{Name:"C",Other:"x"},fields:{Name:"D",Other:"x"}}]};
  assert.deepEqual(schema.parse(batch),batch);
  assert.deepEqual(schema.parse({...batch,preview:true}),{...batch,preview:true});
  for(const invalid of [{...batch,requireNativeMatch:false},{...batch,records:[batch.records[0]]},
    {...batch,records:[batch.records[0],{recordId:8,expected:{Qty:1},fields:{Qty:true}}]},
    {...batch,records:[batch.records[0],{recordId:8,expected:{Qty:["d",0]},fields:{Qty:["d",86400]}}]},
    {...batch,records:[batch.records[0],{recordId:8,expected:oversized,fields:oversized}]},
    {...batch,records:[batch.records[0],{recordId:8,expected:{self:"a"},fields:{self:"b"}}]}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("native access matrix is bounded, explicit, read-only and independently discoverable", async () => {
  const calls: unknown[] = [];
  const tool = capture({observeRecordsAccess: async (...args: unknown[]) => {calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_query")!;
  const request = {action:"observe_records_access",documentId:"doc-1",tableId:"Items",
    recordIds:[7,9,8],columnIds:["Secret","Other"]};
  const schema=tool.options.inputSchema!;
  await tool.callback(schema.parse(request));
  assert.deepEqual(calls,[["doc-1","Items",[7,9,8],["Secret","Other"]]]);
  const expectations=[{recordId:7,columnId:"Secret",expected:"known"},
    {recordId:8,columnId:"Other",expected:["r","Items",[1,2]]}];
  await tool.callback(schema.parse({...request,expectations}));
  assert.deepEqual(calls[1],["doc-1","Items",[7,9,8],["Secret","Other"],expectations]);
  for(const invalid of [{...request,expectations:[]},{...request,expectations:[expectations[0],expectations[0]]},
    {...request,expectations:[{recordId:99,columnId:"Secret",expected:0}]},
    {...request,expectations:[{recordId:7,columnId:"Unknown",expected:null}]},
    {...request,columnIds:["manualSort"],expectations:[{recordId:7,columnId:"manualSort",expected:1}]},
    {...request,expectations:[{recordId:7,columnId:"Secret",expected:["C"]}]}])
    assert.throws(()=>schema.parse(invalid));
  for (const invalid of [{...request,recordIds:[]},{...request,recordIds:[7,7]},
    {...request,columnIds:["id"]},{...request,columnIds:["Other","Other"]},
    {...request,recordId:7},{...request,columnIds:undefined},{...request,linkKeys:{}},
    {...request,recordIds:Array.from({length:17},(_,i)=>i+1)}]) {
    assert.throws(()=>schema.parse(invalid));
  }
  assert.equal(tool.options.annotations?.readOnlyHint,true);
});


test("ordinary formula matrix dispatch is explicit and bounded", async()=>{
  const calls: unknown[]=[];
  const registration=capture({inspectColumnFormulas:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_inspect")!;
  const schema=registration.options.inputSchema!;
  const input={action:"column_formulas",documentId:"doc-1",tableId:"Items",columnIds:["Other","Total"],
    includeDependencies:true,recordIds:[1,2]};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc-1","Items",["Other","Total"],true,[1,2]]]);
  const expectations=[{recordId:1,columnId:"Total",expected:42},{recordId:2,columnId:"Other",expected:null}];
  await registration.callback(schema.parse({...input,expectations}));
  assert.deepEqual(calls[1],["doc-1","Items",["Other","Total"],true,[1,2],expectations]);
  const structured=[{recordId:1,columnId:"Total",expected:["d",1735689600]},
    {recordId:2,columnId:"Other",expected:["L","A","B"]},{recordId:2,columnId:"Total",expected:["D",1735686000,"Europe/Paris"]}];
  await registration.callback(schema.parse({...input,expectations:structured}));
  assert.deepEqual(calls[2],["doc-1","Items",["Other","Total"],true,[1,2],structured]);
  const references=[{recordId:1,columnId:"Total",expected:["R","Items",0]},
    {recordId:2,columnId:"Other",expected:["r","Items",[1,3]]}];
  await registration.callback(schema.parse({...input,expectations:references}));
  assert.deepEqual(calls[3],["doc-1","Items",["Other","Total"],true,[1,2],references]);
  for(const expected of [["R","Items",-1],["R","Items",-0],["R","_grist_Tables",1],
    ["r","Items",[0]],["r","Items",[1,1]],["L","x","x"],["D",0,"bad zone"],["d",-0],["L",1]])
    assert.throws(()=>schema.parse({...input,expectations:[{recordId:1,columnId:"Total",expected}]}));
  for (const invalid of [{...input,columnIds:[]},{...input,columnIds:["Total","Total"]},
    {...input,columnIds:["gristHelper_Secret"]},{...input,columnIds:["manualSort"]},
    {...input,columnIds:Array.from({length:9},(_,i)=>"C"+i)},
    {...input,recordIds:[1,1]},{...input,columnId:"Total"},
    {...input,expectations:[]},{...input,expectations,recordIds:undefined},
    {...input,expectations:[expectations[0],expectations[0]]},
    {...input,expectations:[{recordId:3,columnId:"Total",expected:42}]},
    {...input,expectations:[{recordId:1,columnId:"Base",expected:42}]},
    {...input,expectations:[{recordId:1,columnId:"Total",expected:["C"]}]},
    {...input,expectations:[{recordId:1,columnId:"Total",expected:-0}]},
    {...input,expectations:[{recordId:1,columnId:"Total",expected:"x".repeat(4097)}]}])
    assert.throws(()=>schema.parse(invalid));
});


test("formula-set replacement is an explicit bounded schema action",async()=>{
  const calls:unknown[]=[];
  const registration=capture({replaceColumnFormulas:async(...args:unknown[])=>{calls.push(args);return {};},
    replaceColumnFormula:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema!;
  const input={action:"replace_column_formulas",documentId:"doc-1",tableId:"Items",
    replacements:[{columnId:"Total",formula:"1"},{columnId:"Trigger",formula:"$Total",formulaKind:"trigger",
      recalculation:{mode:"default",dependencyColumnIds:["Total"]}}]};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  const single={action:"replace_column_formula",documentId:"doc-1",tableId:"Items",columnId:"Total",formula:"1"};
  await registration.callback(schema.parse(single));
  await registration.callback(schema.parse({...single,preview:true}));
  assert.deepEqual(calls,[["doc-1","Items",input.replacements],["doc-1","Items",input.replacements,{preview:true}],
    ["doc-1","Items","Total","1",undefined,undefined],["doc-1","Items","Total","1",undefined,undefined,{preview:true}]]);
  const expected={formula:"0"};
  await registration.callback(schema.parse({...single,expected}));
  await registration.callback(schema.parse({...single,expected,preview:true}));
  assert.deepEqual(calls.slice(4),[
    ["doc-1","Items","Total","1",undefined,undefined,{expected}],
    ["doc-1","Items","Total","1",undefined,undefined,{preview:true,expected}]
  ]);
  const guarded={...input,replacements:[{...input.replacements[0],expected},
    {...input.replacements[1],expected:{formula:"0",recalculation:{mode:"never",dependencyColumnIds:[]}}}]};
  await registration.callback(schema.parse(guarded));
  assert.deepEqual(calls[6],["doc-1","Items",guarded.replacements]);
  for(const invalid of [{...single,expected:{formula:"x",recalculation:{mode:"never",dependencyColumnIds:[]}}},
    {...single,expected:{formula:"x",extra:true}},{...single,expected:{formula:"\0"}},
    {...single,columnId:"gristHelper_Private",expected},
    {...input,replacements:[input.replacements[0],{...input.replacements[1],expected}]}])
    assert.throws(()=>schema.parse(invalid));
  for(const request of [input,single])for(const preview of [false,"true"])assert.throws(()=>schema.parse({...request,preview}));
  assert.throws(()=>schema.parse({...single,columnId:"gristHelper_Private",preview:true}));
  for(const replacements of [[],[input.replacements[0]],
    [input.replacements[0],input.replacements[0]],
    [input.replacements[0],{columnId:"gristHelper_Private",formula:"1"}],
    [input.replacements[0],{columnId:"Other",formula:"1",recalculation:{mode:"never",dependencyColumnIds:[]}}],
    Array.from({length:9},(_,i)=>({columnId:"C"+i,formula:"1"}))])
    assert.throws(()=>schema.parse({...input,replacements}));
});

test("keyed actions accept exactly one explicit bounded key selector",async()=>{
  const calls:unknown[]=[];
  const tool=capture({ensureRecord:async(...args:unknown[])=>{calls.push(args);return {};},
    ensureRecords:async(...args:unknown[])=>{calls.push(args);return {};}}).find(entry=>entry.name==="grist_add_records")!;
  const schema=tool.options.inputSchema!;
  const request={action:"ensure_record",documentId:"doc",tableId:"Items",record:{fields:{Name:"A",GroupCode:"X"}}};
  await tool.callback(schema.parse({...request,keyColumnId:"Name"}));
  await tool.callback(schema.parse({...request,keyColumnIds:["Name","GroupCode"]}));
  assert.deepEqual(calls,[["doc","Items","Name",request.record,{preview:false}],["doc","Items",["Name","GroupCode"],request.record,{preview:false}]]);
  for(const invalid of [request,{...request,keyColumnId:"Name",keyColumnIds:["Name","GroupCode"]},
    {...request,keyColumnIds:["Name"]},{...request,keyColumnIds:["Name","Name"]},
    {...request,keyColumnIds:["Name","sort_by"]},{...request,keyColumnIds:["A","B","C","D","E"]}])
    assert.throws(()=>schema.parse(invalid));
  const batch={action:"ensure_records",documentId:"doc",tableId:"Items",keyColumnIds:["Name","GroupCode"],
    records:[request.record,{fields:{Name:"A",GroupCode:"Y"}}]};
  await tool.callback(schema.parse(batch));
  assert.deepEqual(calls[2],["doc","Items",batch.keyColumnIds,batch.records,{preview:false}]);
});

test("keyed batch wire schema retains fixed bounds even with no configured write ceiling",()=>{
  for(const maxWriteRecords of [0,1,3,16,50]){
    const registrations=capture({}, {maxReadRecords:0,maxWriteRecords,maxSchemaItems:100});
    const schema=registrations.find(entry=>entry.name==="grist_add_records")!.options.inputSchema!;
    for(const count of [1,2,3,4,16,17]){
      const records=Array.from({length:count},(_,i)=>({fields:{Name:"key-"+i,GroupCode:"X"}}));
      const expected=count>=2&&count<=16&&(maxWriteRecords===0||count<=maxWriteRecords);
      for(const key of [{keyColumnId:"Name"},{keyColumnIds:["Name","GroupCode"]}]){
        const args={action:"ensure_records",documentId:"doc",tableId:"Items",records,...key};
        assert.equal(schema.safeParse(args).success,expected);
      }
    }
  }
});

test("selected help exposes only explicit deployment constraints without reading Grist",async()=>{
  for(const nativeLookupQualified of [false,true]){
    const settings={writeBatchRecords:3,nativeLookupQualified,secret:"private-sentinel"};
    const registrations=capture(new Proxy({}, {get:()=>{throw Error("Help must not access Grist");}}),
      {maxReadRecords:0,maxWriteRecords:0,maxSchemaItems:1},settings);
    const help=registrations.find(entry=>entry.name==="grist_help")!;
    const selected=JSON.parse((await help.callback({tools:["grist_add_records","grist_change_records"]})).content[0].text);
    assert.deepEqual(selected.configuredLimits,{maxReadRecords:0,maxWriteRecords:0,maxSchemaItems:1,writeBatchRecords:3});
    assert.equal(selected.deploymentQualification.nativeLookupWrites,nativeLookupQualified?"operator_attested":"disabled");
    assert.match(selected.deploymentQualification.note,/not remote version proof/);
    assert.doesNotMatch(JSON.stringify(selected),/private-sentinel/);
    const index=JSON.parse((await help.callback({})).content[0].text);
    assert.equal(index.deploymentQualification,undefined);
    assert.equal(index.configuredLimits,undefined);
    const action=JSON.parse((await help.callback({tools:["grist_change_records"],action:"reconcile_record"})).content[0].text);
    assert.equal(action.deploymentQualification,undefined);
    assert.deepEqual(action.semanticGuide,{tools:["grist_change_records"]});
  }
});

test("record lifecycle preview is explicit and dispatched only through reconciled actions",async()=>{
  const calls:unknown[]=[];
  const registrations=capture({
    ensureRecord:async(...args:unknown[])=>{calls.push(args);return {};},
    ensureRecords:async(...args:unknown[])=>{calls.push(args);return {};},
    deleteVerifiedRecords:async(...args:unknown[])=>{calls.push(args);return {};}
  });
  const add=registrations.find(entry=>entry.name==="grist_add_records")!;
  const change=registrations.find(entry=>entry.name==="grist_change_records")!;
  const base={documentId:"doc",tableId:"Items"},record={fields:{Name:"A"}},
    records=[record,{fields:{Name:"B"}}],deletions=[{recordId:7,expected:{Name:"A"}}];
  for(const [tool,input] of [[add,{...base,action:"ensure_record",keyColumnId:"Name",record}],
    [add,{...base,action:"ensure_records",keyColumnId:"Name",records}],
    [change,{...base,action:"delete_verified_records",records:deletions}]] as const){
    const schema=tool.options.inputSchema! as z.ZodType;
    const preview={...input,preview:true};
    assert.deepEqual(schema.parse(preview),preview);
    await tool.callback(schema.parse(preview));
    assert.equal(schema.safeParse({...input,preview:false}).success,false);
    assert.equal(schema.safeParse({...input,preview:"true"}).success,false);
  }
  assert.deepEqual(calls,[["doc","Items","Name",record,{preview:true}],
    ["doc","Items","Name",records,{preview:true}],["doc","Items",deletions,{preview:true}]]);
  assert.throws(()=>add.options.inputSchema!.parse({...base,records,preview:true}));
  assert.throws(()=>change.options.inputSchema!.parse({...base,action:"delete",recordIds:[7],preview:true}));
});

test("construction preview is explicit on reconciled actions only",async()=>{
  const calls:unknown[]=[];
  const registration=capture(Object.fromEntries(["ensureTables","ensureColumns","ensurePage","ensurePageWidget","ensurePageWidgets"]
    .map(name=>[name,async(...args:unknown[])=>{calls.push([name,...args]);return {};} ])));
  const base={documentId:"doc"},column={id:"Name",fields:{type:"Text"}},widget={tableId:"Items",type:"record"};
  const inputs=[
    ["grist_add_structure",{...base,action:"ensure_tables",tables:[{id:"Items",columns:[column]}]}],
    ["grist_add_structure",{...base,action:"ensure_columns",tableId:"Items",columns:[column]}],
    ["grist_add_ui",{...base,action:"ensure_page",tableId:"Items",name:"Items"}],
    ["grist_add_ui",{...base,action:"ensure_widget",pageId:7,...widget}],
    ["grist_add_ui",{...base,action:"ensure_widgets",pageId:7,widgets:[widget,widget]}]
  ] as const;
  for(const [name,input] of inputs){
    const tool=registration.find(entry=>entry.name===name)!,schema=tool.options.inputSchema! as z.ZodType;
    await tool.callback(schema.parse({...input,preview:true}));
    assert.equal(schema.safeParse({...input,preview:false}).success,false);
    assert.equal(schema.safeParse({...input,preview:"true"}).success,false);
  }
  assert.deepEqual(calls,[
    ["ensureTables","doc",inputs[0][1].tables,{preview:true}],
    ["ensureColumns","doc","Items",[column],{preview:true}],
    ["ensurePage","doc","Items","Items",{preview:true}],
    ["ensurePageWidget","doc",7,"Items","record",undefined,{preview:true}],
    ["ensurePageWidgets","doc",7,[widget,widget],{preview:true}]
  ]);
  assert.throws(()=>registration.find(e=>e.name==="grist_add_structure")!.options.inputSchema!.parse(
    {...inputs[0][1],action:"create_tables",preview:true}));
  assert.throws(()=>registration.find(e=>e.name==="grist_add_ui")!.options.inputSchema!.parse(
    {...inputs[2][1],action:"create_page",preview:true}));
});

test("native identity maintenance previews are explicit and preserve legacy dispatch",async()=>{
  const calls:unknown[]=[];
  const registration=capture(Object.fromEntries(["renameColumn","deleteColumns","deleteTable"]
    .map(name=>[name,async(...args:unknown[])=>{calls.push([name,...args]);return {};} ])));
  const tool=registration.find(entry=>entry.name==="grist_change_structure")!;
  const schema=tool.options.inputSchema! as z.ZodType;
  const base={documentId:"doc",tableId:"Items"};
  const inputs=[
    {...base,action:"rename_column",oldColumnId:"A",newColumnId:"B"},
    {...base,action:"delete_columns",columnIds:["B","A"]},
    {...base,action:"delete_table"}
  ];
  for(const input of inputs){
    await tool.callback(schema.parse(input));
    await tool.callback(schema.parse({...input,preview:true}));
    assert.equal(schema.safeParse({...input,preview:false}).success,false);
    assert.equal(schema.safeParse({...input,preview:"true"}).success,false);
  }
  assert.deepEqual(calls,[
    ["renameColumn","doc","Items","A","B"],
    ["renameColumn","doc","Items","A","B",{preview:true}],
    ["deleteColumns","doc","Items",["B","A"]],
    ["deleteColumns","doc","Items",["B","A"],{preview:true}],
    ["deleteTable","doc","Items"],["deleteTable","doc","Items",{preview:true}]
  ]);
  assert.throws(()=>schema.parse({...inputs[0],oldColumnId:"gristHelper_Secret",preview:true}));
  assert.throws(()=>schema.parse({...inputs[1],columnIds:["manualSort"],preview:true}));
});

test("presentation previews use literal true and preserve legacy dispatch",async()=>{
  const calls:unknown[]=[];
  const names=["appendChoiceOptions","reorderChoiceOptions","setChoiceColors","removeChoiceOption","patchFormatOptions","patchAppearanceOptions"];
  const registration=capture(Object.fromEntries(names.map(name=>[name,async(...args:unknown[])=>{calls.push([name,...args]);return {};} ])));
  const tool=registration.find(entry=>entry.name==="grist_change_structure")!;
  const schema=tool.options.inputSchema! as z.ZodType;
  const base={documentId:"doc",tableId:"Items",columnId:"Status"};
  const inputs=[
    {...base,action:"append_choice_options",values:["A"]},
    {...base,action:"reorder_choice_options",orderedLabels:["B","A"]},
    {...base,action:"set_choice_colors",label:"A",colors:{textColor:"#FFFFFF"}},
    {...base,action:"remove_choice_option",label:"B",confirmRemoveChoice:true},
    {...base,action:"patch_format_options",update:{numMode:"decimal"}},
    {...base,action:"patch_appearance_options",update:{fontBold:true}}
  ];
  for(const [i,input] of inputs.entries()){
    await tool.callback(schema.parse(input));
    await tool.callback(schema.parse({...input,preview:true}));
    await tool.callback(schema.parse({...input,widgetId:7,preview:true}));
    assert.equal(schema.safeParse({...input,preview:false}).success,false);
    assert.equal(schema.safeParse({...input,preview:"true"}).success,false);
    const legacy=calls[3*i] as unknown[];
    const prefix=i<4?legacy:[...legacy.slice(0,-1)];
    assert.equal(legacy[0],names[i]);
    assert.deepEqual(calls[3*i+1],[...prefix,undefined,{preview:true}]);
    assert.deepEqual(calls[3*i+2],[...prefix,7,{preview:true}]);
  }
});

test("update_widget preview uses literal true and preserves the legacy call shape",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}});
  const tool=registration.find(entry=>entry.name==="grist_change_ui")!;
  const schema=tool.options.inputSchema! as z.ZodType;
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,update:{title:"New title"}};
  await tool.callback(schema.parse(input));
  await tool.callback(schema.parse({...input,preview:true}));
  assert.equal(schema.safeParse({...input,preview:false}).success,false);
  assert.equal(schema.safeParse({...input,preview:"true"}).success,false);
  assert.deepEqual(calls,[
    ["doc",7,21,{title:"New title"}],
    ["doc",7,21,{title:"New title"},{preview:true}]
  ]);
});

test("differential style previews are explicit and preserve legacy dispatch",async()=>{
  const calls:unknown[]=[];
  const registration=capture({patchStyleRules:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema!;
  const patch={kind:"append",conditionFormula:"$Qty > 0",style:{fontBold:true}};
  const input={action:"patch_style_rules",documentId:"doc",tableId:"Items",columnId:"Name",widgetId:8,patch};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  await registration.callback(schema.parse({...input,columnId:undefined,widgetId:undefined,preview:true}));
  assert.deepEqual(calls,[
    ["doc",{tableId:"Items",columnId:"Name",widgetId:8},patch],
    ["doc",{tableId:"Items",columnId:"Name",widgetId:8},patch,{preview:true}],
    ["doc",{tableId:"Items",columnId:undefined,widgetId:undefined},patch,{preview:true}]
  ]);
  for(const invalid of [{...input,preview:false},{...input,preview:"true"},
    {...input,columnId:"gristHelper_ConditionalRule",preview:true},
    {...input,patch:{kind:"remove",conditionFormula:"$Qty > 0"},preview:true}])
    assert.throws(()=>schema.parse(invalid));
});

test("ACL mutation previews preserve legacy dispatch and accept only literal true",async()=>{
  const calls:unknown[][]=[];
  const registration=capture(Object.fromEntries(["changeAccessRuleGroup","patchAccessRule","retargetAccessRuleColumns"].map(name=>[name,async(...args:unknown[])=>{calls.push([name,...args]);return {};} ])));
  const tool=registration.find(entry=>entry.name==="grist_change_structure")!;
  const schema=tool.options.inputSchema! as z.ZodType;
  const base={documentId:"doc-1",target:{tableId:"Projects"}};
  const expected={condition:{kind:"user_access",operator:"equals",role:"viewer"},permissions:{read:"allow",update:"unspecified"}};
  const permissions={read:"deny",update:"unspecified"};
  const condition={kind:"user_access",operator:"equals",role:"editor"};
  const inputs=[
    {...base,action:"access_rule_group",mode:"ensure",rules:[expected]},
    {...base,action:"access_rule_group",mode:"ensure",target:{userAttributeName:"Mentor"},
      definition:{tableId:"Projects",lookupColId:"OwnerEmail",source:{kind:"user_property",property:"Email"}}},
    {...base,action:"retarget_access_rule_columns",target:{tableId:"Projects",columnIds:["Title"]},expectedRules:[expected],newColumnIds:["OwnerEmail"]},
    {...base,action:"patch_access_rule_permissions",expected,permissions},
    {...base,action:"patch_access_rule_condition",expected,condition},
    {...base,action:"insert_access_rule_before",expected,rule:{condition,permissions}},
    {...base,action:"remove_access_rule",expected},
    {...base,action:"swap_access_rule_order",expected,swapWith:{condition,permissions}}
  ];
  for(const [i,input] of inputs.entries()){
    await tool.callback(schema.parse(input));
    await tool.callback(schema.parse({...input,preview:true}));
    assert.deepEqual(calls[i*2+1],[...calls[i*2]!,{preview:true}]);
    for(const invalid of [false,"true",1])assert.equal(schema.safeParse({...input,preview:invalid}).success,false);
    assert.equal(schema.safeParse({...input,preview:true,aclFormula:"True"}).success,false);
  }
});

test("dropdown condition previews are literal and preserve legacy dispatch",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updateDropdownCondition:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const condition={kind:"choice_field_equals_literal",choiceColumnId:"Status",value:"actif"};
  const input={action:"update_dropdown_condition",documentId:"doc",tableId:"Placements",columnId:"ActiveMentor",condition};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  await registration.callback(schema.parse({...input,condition:null,preview:true}));
  assert.deepEqual(calls,[
    ["doc","Placements","ActiveMentor",condition],
    ["doc","Placements","ActiveMentor",condition,{preview:true}],
    ["doc","Placements","ActiveMentor",null,{preview:true}]
  ]);
  for(const invalid of [{...input,preview:false},{...input,preview:"true"},{...input,preview:1},
    {...input,columnId:"gristHelper_Private",preview:true},{...input,condition:"True",preview:true}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("combined presentation inspection selects only one stable public owner",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({inspectPresentationOptions:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_inspect")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"presentation_options",documentId:"doc",tableId:"Stages",columnId:"Status"};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,widgetId:7}));
  assert.deepEqual(calls,[["doc","Stages","Status",undefined],["doc","Stages","Status",7]]);
  for(const bad of [{...input,widgetId:0},{...input,columnId:"gristHelper_Private"},
    {...input,raw:true},{...input,columnIds:["Status"]}])
    assert.equal(schema.safeParse(bad).success,false);
});

test("focused ACL checks are closed, bounded and semantically distinct",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({inspectAccessRuleChecks:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_inspect")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const target={kind:"column",tableId:"Projects",columnId:"Title"};
  const checks=[{kind:"schema_impact",target},{kind:"policy_coverage",target,operation:"read"}];
  const input={action:"access_rule_checks",documentId:"doc",checks};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc",checks]]);
  for(const invalid of [{...input,checks:[]},{...input,checks:Array(9).fill(checks[0])},
    {...input,checks:[checks[0],{kind:"schema_impact",target:{columnId:"Title",tableId:"Projects",kind:"column"}}]},
    {...input,checks:[{...checks[0],operation:"read"}]},
    {...input,checks:[{...checks[1],operation:"schema"}]},
    {...input,checks:[{...checks[0],target:{...target,columnId:"gristHelper_Private"}}]},
    {...input,checks:[{...checks[0],target:{...target,tableId:"_grist_Tables"}}]},
    {...input,checks:[{...checks[1],identity:"viewer"}]},{...input,raw:true}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("style owner set wire selects distinct public owners and bounded rows",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({inspectStyleRuleSet:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_inspect")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const targets=[{columnId:"Name"},{},{columnId:"Name",widgetId:8}];
  const input={action:"style_rule_set",documentId:"doc-1",tableId:"Items",targets,includeDependencies:true,recordIds:[1,2]};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc-1","Items",targets,true,[1,2]]]);
  for(const invalid of [{...input,targets:[{}]},{...input,targets:[{},{}]},
    {...input,targets:Array(9).fill({})},{...input,targets:[{}, {widgetId:8}]},
    {...input,targets:[{}, {columnId:"gristHelper_Private"}]},
    {...input,targets:[{}, {columnId:"Name",widgetId:0}]},
    {...input,targets:[{}, {columnId:"Name",helperRef:2}]},
    {...input,targets:[targets[2],{widgetId:8,columnId:"Name"}]},
    {...input,recordIds:[1,1]},{...input,recordIds:Array.from({length:9},(_,i)=>i+1)},
    {...input,tableId:"_grist_Tables"},{...input,hidden:true}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("combined presentation patches reuse both closed schemas and explicit preview",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({patchPresentationOptions:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"patch_presentation_options",documentId:"doc",tableId:"Items",columnId:"Rate",
    format:{numMode:"percent",decimals:1},appearance:{fontBold:true}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,widgetId:7,preview:true}));
  assert.deepEqual(calls,[["doc","Items","Rate",input.format,input.appearance,undefined],
    ["doc","Items","Rate",input.format,input.appearance,7,{preview:true}]]);
  for(const invalid of [{...input,format:{}},{...input,appearance:{}},{...input,format:undefined},
    {...input,appearance:undefined},{...input,appearance:{fontBold:true,raw:"private"}},
    {...input,format:{decimals:21}},{...input,columnId:"gristHelper_Private"},
    {...input,widgetId:0},{...input,preview:false}])assert.equal(schema.safeParse(invalid).success,false);
});

test("Form common and field option previews share the closed wire input and preserve legacy dispatch",async()=>{
  const calls:unknown[][]=[];
  const registrations=capture({
    updateFormColumnOptions:async(...args:unknown[])=>{calls.push(args);return {};},
    updateFormFieldOptions:async(...args:unknown[])=>{calls.push(args);return {};}
  });
  const update={question:null,required:true,acceptFromUrl:false};
  for(const [tool,input,expected] of [
    ["grist_change_structure",{action:"update_form_column_options",documentId:"doc",tableId:"People",columnId:"Name",update},["doc","People","Name",update]],
    ["grist_change_ui",{action:"update_form_field_options",documentId:"doc",pageId:7,widgetId:31,columnId:"Name",update},["doc",7,31,"Name",update]]
  ] as const){
    const registration=registrations.find(entry=>entry.name===tool)!;
    const schema=registration.options.inputSchema! as z.ZodType;
    await registration.callback(schema.parse(input));
    await registration.callback(schema.parse({...input,preview:true}));
    for(const invalid of [{...input,preview:false},{...input,update:{}},
      {...input,update:{required:"yes"}},{...input,update:{question:" "}},
      {...input,update:{acceptFromUrl:true,raw:"private"}}])assert.equal(schema.safeParse(invalid).success,false);
    const prior={question:"Old",required:false,acceptFromUrl:true};
    await registration.callback(schema.parse({...input,expected:prior,preview:true}));
    for(const invalid of [{...input,expected:{}},{...input,expected:{required:false}},
      {...input,expected:{...prior,required:null}},{...input,expected:{...prior,raw:true}}])
      assert.equal(schema.safeParse(invalid).success,false);
    assert.deepEqual(calls.splice(0),[expected,[...expected,{preview:true}],[...expected,{preview:true,expected:prior}]]);
  }
});

test("Form layout preview is literal and preserves legacy dispatch",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updateFormLayout:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const layout={children:[{type:"section",children:[{type:"field",columnId:"Name"}]},{type:"submit"}]};
  const input={action:"update_form_layout",documentId:"doc",pageId:7,widgetId:31,layout};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,31,layout],["doc",7,31,layout,{preview:true}]]);
  assert.equal(schema.safeParse({...input,preview:false}).success,false);
  assert.equal(schema.safeParse({...input,layout:{...layout,raw:true}}).success,false);
});

test("schema update preview wire uses literal true and preserves legacy calls",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({
    updateTables:async(...args:unknown[])=>{calls.push(args);return {};},
    updateColumns:async(...args:unknown[])=>{calls.push(args);return {};}
  }).find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const tables=[{id:"Items",fields:{tableId:"New name"}}],columns=[{id:"Customer",fields:{visibleColumnId:"Name"}}];
  const requests=[{action:"update_tables",documentId:"doc",tables},
    {action:"update_columns",documentId:"doc",tableId:"Items",columns}];
  for(const request of requests){
    await registration.callback(schema.parse(request));
    await registration.callback(schema.parse({...request,preview:true}));
    for(const preview of [false,"true",1])assert.equal(schema.safeParse({...request,preview}).success,false);
  }
  assert.deepEqual(calls,[["doc",tables],["doc",tables,{preview:true}],
    ["doc","Items",columns],["doc","Items",columns,{preview:true}]]);
});

test("relation set wire is closed, bounded and dispatches explicit endpoint and ordered pairs",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({inspectReferenceRelationSet:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_inspect")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"reference_relation_set",documentId:"doc",tableId:"Children",targetTableId:"Parents",
    columnIds:["Parent","Backup"],pairs:[{sourceRecordId:1,targetRecordId:2}]};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc","Children","Parents",input.columnIds,input.pairs]]);
  for(const invalid of [{...input,targetTableId:"Children"},{...input,targetTableId:"_grist_Tables"},
    {...input,columnIds:["Parent"]},{...input,columnIds:["Parent","Parent"]},
    {...input,columnIds:["Parent","gristHelper_Private"]},{...input,columnIds:Array(9).fill("Parent")},
    {...input,pairs:[]},{...input,pairs:[input.pairs[0],input.pairs[0]]},{...input,hidden:true}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("page transformation previews accept only literal true and preserve legacy dispatch",async()=>{
  const calls:unknown[][]=[];
  const record=async(...args:unknown[])=>{calls.push(args);return {};};
  const registration=capture({renamePage:record,reorderPages:record,nestPage:record,unnestPage:record,updatePageLayout:record}).find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const layout={root:{kind:"widget",widgetId:11}};
  const cases=[
    [{action:"rename_page",pageId:7,name:"New"},["doc",7,"New"]],
    [{action:"reorder_pages",pageIds:[7,8]},["doc",[7,8]]],
    [{action:"nest_page",pageId:8,parentPageId:7},["doc",8,7]],
    [{action:"unnest_page",pageId:8},["doc",8]],
    [{action:"update_layout",pageId:7,layout},["doc",7,layout]]
  ] as const;
  for(const [request,args] of cases){
    const input={documentId:"doc",...request};
    await registration.callback(schema.parse(input));
    await registration.callback(schema.parse({...input,preview:true}));
    for(const preview of [false,"true",1])assert.equal(schema.safeParse({...input,preview}).success,false);
    assert.deepEqual(calls.splice(0),[args,[...args,{preview:true}]]);
  }
});

test("expected presentation patches use the same closed schemas and exact key sets",async()=>{
  const calls:unknown[][]=[];
  const record=async(...args:unknown[])=>{calls.push(args);return {};};
  const registration=capture({patchAppearanceOptions:record,patchFormatOptions:record,patchPresentationOptions:record})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const base={documentId:"doc",tableId:"Items",columnId:"Rate"};
  const format={decimals:2,maxDecimals:2},appearance={fontBold:true};
  const expected={format:{decimals:1,maxDecimals:1},appearance:{fontBold:null}};
  const cases=[
    [{...base,action:"patch_format_options",update:format,expected:expected.format},["doc","Items","Rate",format,undefined,{expected:expected.format,preview:true}]],
    [{...base,action:"patch_appearance_options",update:appearance,expected:expected.appearance},["doc","Items","Rate",appearance,undefined,{expected:expected.appearance,preview:true}]],
    [{...base,action:"patch_presentation_options",format,appearance,expected},["doc","Items","Rate",format,appearance,undefined,{expected,preview:true}]]
  ] as const;
  for(const [request,args] of cases){
    await registration.callback(schema.parse({...request,preview:true}));
    assert.deepEqual(calls.splice(0),[args]);
    assert.equal(schema.safeParse({...request,expected:{}}).success,false);
    assert.equal(schema.safeParse({...request,expected:null}).success,false);
  }
  for(const invalid of [
    {...cases[0][0],expected:{decimals:1}},
    {...cases[0][0],expected:{decimals:1,maxDecimals:1,raw:true}},
    {...cases[0][0],expected:{decimals:99,maxDecimals:1}},
    {...cases[1][0],expected:{alignment:"center"}},
    {...cases[2][0],expected:{format:expected.format}},
    {...cases[2][0],expected:{...expected,appearance:{fontItalic:true}}}
  ])assert.equal(schema.safeParse(invalid).success,false);
});

test("dropdown expectation is optional, closed and distinguishes explicit null from omission",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updateDropdownCondition:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const condition={kind:"choice_field_equals_literal",choiceColumnId:"Status",value:"actif"};
  const input={action:"update_dropdown_condition",documentId:"doc",tableId:"Placements",columnId:"ActiveMentor",condition};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,expected:null}));
  await registration.callback(schema.parse({...input,condition:null,expected:condition,preview:true}));
  assert.deepEqual(calls,[
    ["doc","Placements","ActiveMentor",condition],
    ["doc","Placements","ActiveMentor",condition,{expected:null}],
    ["doc","Placements","ActiveMentor",null,{preview:true,expected:condition}]
  ]);
  for(const invalid of [{...input,expected:{}},{...input,expected:{...condition,parsed:"[]"}},
    {...input,expected:{kind:"all",conditions:[condition]}},{...input,expected:{...condition,value:"https://example.test"}},
    {...input,expected:null,columnId:"gristHelper_Private"},{...input,expected:null,preview:false}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("guarded choice wire shares closed order and color inputs",async()=>{
  const calls:unknown[][]=[];
  const captureCall=async(...args:unknown[])=>{calls.push(args);return {};};
  const tool=capture({reorderChoiceOptions:captureCall,setChoiceColors:captureCall}).find(entry=>entry.name==="grist_change_structure")!;
  const schema=tool.options.inputSchema! as z.ZodType;
  const base={documentId:"doc",tableId:"Items",columnId:"Status"};
  const order={...base,action:"reorder_choice_options",orderedLabels:["B","A"],expected:["A","B"]};
  const color={...base,action:"set_choice_colors",label:"A",colors:{fillColor:"#FFFFFF"},expected:{fillColor:"#000000"}};
  await tool.callback(schema.parse({...order,preview:true}));
  await tool.callback(schema.parse({...color,widgetId:7}));
  assert.deepEqual(calls,[["doc","Items","Status",order.orderedLabels,undefined,{preview:true,expected:order.expected}],
    ["doc","Items","Status","A",color.colors,7,{expected:color.expected}]]);
  for(const invalid of [{...order,expected:["A"]},{...order,expected:["A","A"]},{...order,expected:null},
    {...color,expected:{fillColor:null}},{...color,expected:{textColor:"#000000"}},{...color,expected:{fillColor:"#000000",raw:true}}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("expected page order shares the closed bounded wire permutation and preserves call arity",async()=>{
  const calls:unknown[][]=[];
  const tool=capture({reorderPages:async(...args:unknown[])=>{calls.push(args);return {};}}).find(entry=>entry.name==="grist_change_ui")!;
  const schema=tool.options.inputSchema! as z.ZodType;
  const input={action:"reorder_pages",documentId:"doc",pageIds:[4,1,2,3]};
  await tool.callback(schema.parse(input));
  await tool.callback(schema.parse({...input,expected:[1,2,3,4],preview:true}));
  assert.deepEqual(calls,[["doc",input.pageIds],["doc",input.pageIds,{preview:true,expected:[1,2,3,4]}]]);
  for(const expected of [[],[1,1],[0,2],[1.5],null,{pageIds:[1,2]}])
    assert.equal(schema.safeParse({...input,expected}).success,false);
});


test("guarded style attributes use the same closed keys and update-only scope",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({patchStyleRules:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const patch={kind:"update",conditionFormula:"$Qty > 0",style:{fontBold:false,textColor:"#FFFFFF"}};
  const expected={fontBold:true,textColor:"#000000"};
  const input={action:"patch_style_rules",documentId:"doc",tableId:"Items",columnId:"Name",widgetId:8,patch};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,expected,preview:true}));
  assert.deepEqual(calls,[
    ["doc",{tableId:"Items",columnId:"Name",widgetId:8},patch],
    ["doc",{tableId:"Items",columnId:"Name",widgetId:8},patch,{preview:true,expected}]
  ]);
  assert.equal(schema.safeParse({...input,columnId:undefined,widgetId:undefined,expected}).success,true);
  for(const invalid of [{...input,expected:null},{...input,expected:{}},
    {...input,expected:{fontBold:true}},{...input,expected:{...expected,raw:true}},
    {...input,expected:{...expected,textColor:null}},
    {...input,expected,patch:{...patch,kind:"append"}},
    {...input,expected,columnId:"gristHelper_Private"},
    {...input,expected,tableId:"_grist_Tables"}])
    assert.equal(schema.safeParse(invalid).success,false);
});

test("expected saved sort is a closed standalone public stable-column intention",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{sort:[{columnId:"Name",direction:"desc"}],expectedSort:null}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedSort:null},{...input.update,title:"Other"},
    {...input.update,expectedSort:[{columnId:"gristHelper_Display",direction:"asc",privateRef:2}]},
    {...input.update,sort:[{columnId:"_grist_Private",direction:"asc"}]},
    {...input.update,expectedSort:[{columnId:12,direction:"asc"}]}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected saved filters use the same closed standalone public filter schema",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const present={columnId:"Name",mode:"include",values:["A"],pinned:false};
  const absent={columnId:"Name",mode:"remove"};
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{filters:[present],expectedFilters:[absent]}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedFilters:[absent]},{...input.update,title:"Other"},
    {...input.update,expectedFilters:[{...absent,columnId:"Other"}]},
    {...input.update,filters:[{...present,pinned:undefined}]},
    {...input.update,filters:[{...present,columnId:"gristHelper_Display"}],expectedFilters:[{...absent,columnId:"gristHelper_Display"}]},
    {...input.update,expectedFilters:[{...absent,privateRef:2}]}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected grid field order has closed standalone permutation input",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{visibleFields:[{columnId:"B"},{columnId:"A"}],expectedVisibleFieldOrder:["A","B"]}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedVisibleFieldOrder:["A"]},{...input.update,title:"Other"},
    {...input.update,expectedVisibleFieldOrder:["A","A"]},{...input.update,expectedVisibleFieldOrder:["A","C"]},
    {...input.update,visibleFields:[{columnId:"B",width:100},{columnId:"A"}]},
    {visibleFields:[{columnId:"gristHelper_Display"}],expectedVisibleFieldOrder:["gristHelper_Display"]}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected chart appearance shares the closed standalone patch shape",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{chartAppearance:{orientation:"h",stacked:true},expectedChartAppearance:{orientation:null,stacked:false}}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedChartAppearance:{stacked:false}},{...input.update,title:"Other"},
    {...input.update,expectedChartAppearance:{orientation:"v"}},{...input.update,expectedChartAppearance:{orientation:"v",stacked:false,raw:true}},
    {...input.update,expectedChartAppearance:{orientation:"bad",stacked:false}}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected chart configuration shares the complete closed standalone role schema",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const desired={xColumnId:"Category",seriesColumnIds:["Second","Amount"]};
  const prior={xColumnId:"Category",seriesColumnIds:["Amount","Second"]};
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{chartConfig:desired,expectedChartConfig:prior}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedChartConfig:prior},{...input.update,title:"Other"},
    {...input.update,expectedChartConfig:{...prior,seriesColumnIds:["Amount","Amount"]}},
    {...input.update,expectedChartConfig:{...prior,splitColumnId:"gristHelper_Display"}},
    {...input.update,expectedChartConfig:{...prior,raw:true}}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected calendar configuration shares closed standalone mapping schema",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const desired={titleColumnId:"Title",startDateColumnId:"Start"};
  const prior={...desired,endDateColumnId:"End"};
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{calendarConfig:desired,expectedCalendarConfig:prior}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedCalendarConfig:prior},{...input.update,title:"Other"},
    {...input.update,expectedCalendarConfig:{startDateColumnId:"Start"}},
    {...input.update,expectedCalendarConfig:{...prior,endDateColumnId:"gristHelper_Display"}},
    {...input.update,expectedCalendarConfig:{...prior,raw:true}}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected Card layout shares the closed standalone recursive tree schema",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const prior={root:{kind:"group",children:[{kind:"field",columnId:"A"},{kind:"field",columnId:"B"}]}};
  const desired={root:{kind:"group",children:[...prior.root.children].reverse()}};
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:21,
    update:{cardLayout:desired,expectedCardLayout:prior}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,21,input.update],["doc",7,21,input.update,{preview:true}]]);
  for(const update of [{expectedCardLayout:prior},{...input.update,title:"Other"},
    {...input.update,expectedCardLayout:{root:{kind:"field",columnId:"A",leaf:1}}},
    {...input.update,expectedCardLayout:{root:{kind:"group",children:[]}}}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("expected frozen prefix is a standalone bounded intention",()=>{
  const write=capture({}).find(entry=>entry.name==="grist_change_ui")!;
  const request={action:"update_widget",documentId:"doc-1",pageId:1,widgetId:7,
    update:{gridOptions:{frozenColumnIds:["A"],expectedFrozenColumnIds:[]}}};
  assert.deepEqual(write.options.inputSchema!.parse(request),request);
  for(const update of [{gridOptions:{expectedFrozenColumnIds:[]}},{gridOptions:{...request.update.gridOptions,zebraStripes:true}},
    {gridOptions:{...request.update.gridOptions,expectedFrozenColumnIds:["A","A"]}},
    {gridOptions:{...request.update.gridOptions,expectedFrozenColumnIds:["_grist_Tables"]}},
    {...request.update,title:"Other"}])
    assert.throws(()=>write.options.inputSchema!.parse({...request,update}));
});

test("expected page layout shares the bounded closed recursive wire shape",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageLayout:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const prior={root:{kind:"group",children:[{kind:"widget",widgetId:11},{kind:"widget",widgetId:12}]}};
  const layout={root:{kind:"widget",widgetId:11},collapsedWidgetIds:[12]};
  const input={action:"update_layout",documentId:"doc",pageId:7,layout,expected:prior};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",7,layout,{expected:prior}],["doc",7,layout,{preview:true,expected:prior}]]);
  for(const expected of [{root:{kind:"widget",widgetId:0}},{root:{kind:"group",children:[]}},
    {root:{kind:"widget",widgetId:11,leaf:11}},null])
    assert.equal(schema.safeParse({...input,expected}).success,false);
});

test("expected row height shares the closed bounded wire mode and standalone scope",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updatePageWidget:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_ui")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const gridOptions={rowHeight:{mode:"uniform",lines:3},expectedRowHeight:{mode:"auto"}};
  const input={action:"update_widget",documentId:"doc",pageId:7,widgetId:11,update:{gridOptions}};
  await registration.callback(schema.parse(input));
  assert.deepEqual(calls,[["doc",7,11,{gridOptions}]]);
  for(const update of [{gridOptions:{expectedRowHeight:{mode:"auto"}}},
    {gridOptions:{...gridOptions,expectedRowHeight:{mode:"limited",lines:0}}},
    {gridOptions:{...gridOptions,expectedRowHeight:{mode:"auto",lines:2}}},
    {gridOptions:{...gridOptions,zebraStripes:true}},{...input.update,title:"Other"}])
    assert.equal(schema.safeParse({...input,update}).success,false);
});

test("document metadata preview forwards only an explicit true flag and retains legacy dispatch",async()=>{
  const calls:unknown[][]=[];
  const registration=capture({updateDocument:async(...args:unknown[])=>{calls.push(args);return {};}})
    .find(entry=>entry.name==="grist_change_structure")!;
  const schema=registration.options.inputSchema! as z.ZodType;
  const input={action:"update_document",documentId:"doc",update:{locale:"fr-FR"}};
  await registration.callback(schema.parse(input));
  await registration.callback(schema.parse({...input,preview:true}));
  assert.deepEqual(calls,[["doc",{locale:"fr-FR"}],["doc",{locale:"fr-FR"},{preview:true}]]);
  for(const request of [{...input,preview:false},{...input,preview:1},{...input,preview:true,update:{locale:"fr-FR",timezone:"UTC"}},{...input,preview:true,update:{}}])
    assert.equal(schema.safeParse(request).success,false);
});
