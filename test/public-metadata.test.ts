import assert from "node:assert/strict";
import test from "node:test";

test("public discovery rejects ambiguous table identities and column IDs", () => {
  const table = { id: "Items", fields: { tableRef: 1 } };
  assert.throws(() => projectPublicTables({ tables: [table, { ...table, id: "Other" }] }), /Ambiguous/);
  assert.throws(() => projectPublicTables({ tables: [table, { ...table, fields: { tableRef: 2 } }] }), /Ambiguous/);
  assert.throws(() => projectPublicColumns({ columns: [{ id: "Name", fields: {} }, { id: "Name", fields: {} }] }), /Ambiguous/);
});

import {
  projectPublicColumns,
  projectPublicPage,
  projectPublicWidget,
  projectPublicTables
} from "../src/grist/publicMetadata.js";
import type { GristPage, GristPageWidget } from "../src/grist/documentUi.js";

test("table projection resolves summary source IDs without exposing numeric refs", () => {
  const projected = projectPublicTables({
    tables: [
      {
        id: "Source",
        fields: { tableRef: 7, onDemand: false, primaryViewId: 42 }
      },
      {
        id: "Source_summary_State",
        fields: { tableRef: 8, summarySourceTable: 7, rawViewSectionRef: 99 }
      }
    ]
  });

  assert.deepEqual(projected, {
    tables: [
      { id: "Source", fields: { onDemand: false, isSummary: false } },
      {
        id: "Source_summary_State",
        fields: { isSummary: true, summarySourceTableId: "Source" }
      }
    ]
  });
  assert.equal(JSON.stringify(projected).includes("tableRef"), false);
  assert.equal(JSON.stringify(projected).includes("primaryViewId"), false);
  assert.equal(JSON.stringify(projected).includes("rawViewSectionRef"), false);
});

test("column projection keeps functional schema metadata and drops engine metadata", () => {
  const projected = projectPublicColumns({
    columns: [
      {
        id: "Computed",
        fields: {
          colRef: 17,
          parentId: 2,
          parentPos: 3,
          label: "Computed",
          type: "Numeric",
          isFormula: true,
          formula: "$Amount * 2",
          description: "Derived amount",
          widgetOptions: "{\"numMode\":\"decimal\"}",
          displayCol: 18,
          visibleCol: 19,
          rules: ["L", 20],
          recalcWhen: 2,
          recalcDeps: ["L", 11]
        }
      }
    ]
  });

  assert.deepEqual(projected, {
    columns: [
      {
        id: "Computed",
        fields: {
          label: "Computed",
          type: "Numeric",
          isFormula: true,
          formula: "$Amount * 2",
          description: "Derived amount",
          widgetOptions: "{\"numMode\":\"decimal\"}",
          conditionalStyleRules: { status: "protected" }
        }
      }
    ]
  });
});

test("custom widget inspection distinguishes supported, opaque and incomplete native configuration", () => {
  const base: GristPageWidget = {
    id: 9, pageId: 3, tableRef: 1, tableId: "Items", type: "custom",
    title: "Widget", customWidgetSettings: {
      access: "read table", widgetId: "@example/widget", columnsMapping: { title: "Name" }
    }
  };
  const settings = {
    access: "read table", widgetId: "@example/widget", columnsMapping: { title: 11 }
  };
  const supported = projectPublicWidget({
    ...base, options: { customView: settings }
  });
  assert.deepEqual(supported.customWidgetConfiguration, { status: "supported" });

  const secret = "synthetic-private-custom-widget-option";
  for (const options of [
    { customView: { ...settings, widgetOptions: { private: secret } } },
    { customView: { ...settings, url: "https://example.invalid/" + secret } },
    { customView: settings, futureNativeOption: secret }
  ]) {
    const projected = projectPublicWidget({ ...base, options });
    assert.deepEqual(projected.customWidgetConfiguration, { status: "protected" });
    assert.equal(projected.compatibilityMetadataOmitted, true);
    assert.doesNotMatch(JSON.stringify(projected), new RegExp(secret));
    assert.deepEqual(projected.customWidgetSettings, base.customWidgetSettings);
  }

  for (const widget of [
    { ...base, options: { customView: "not-json" }, customWidgetSettingsNormalizationIncomplete: true as const },
    { ...base, options: { customView: settings }, customWidgetSettingsNormalizationIncomplete: true as const },
    { ...base, options: undefined }
  ]) {
    assert.deepEqual(projectPublicWidget(widget).customWidgetConfiguration, {
      status: "incomplete"
    });
  }
  assert.equal(projectPublicWidget({ ...base, type: "record" }).customWidgetConfiguration, undefined);
});

test("conditional styles are signaled without exporting private helper references", () => {
  const project = (rules: unknown) => projectPublicColumns({
    columns: [{ id: "Name", fields: { type: "Text", rules } }]
  });
  assert.deepEqual(project(["L"]), {
    columns: [{ id: "Name", fields: { type: "Text" } }]
  });
  assert.deepEqual(project(["L", 20, 21]), {
    columns: [{ id: "Name", fields: { type: "Text",
      conditionalStyleRules: { status: "protected" } } }]
  });
  for (const malformed of [
    null, false, "synthetic-private-rule", [], ["L", 0],
    ["L", -2], ["L", "synthetic-private-rule"], ["L", 7, 7],
    ["L", ...Array.from({ length: 33 }, (_, i) => i + 1)]
  ]) {
    const result = project(malformed);
    assert.deepEqual(result, {
      columns: [{ id: "Name", fields: { type: "Text",
        conditionalStyleRules: { status: "incomplete" } } }]
    });
    assert.doesNotMatch(JSON.stringify(result), /synthetic-private-rule/);
  }
  const expanded = projectPublicTables({ tables: [{
    id: "Data", fields: { tableRef: 1 }, columns: [
      { id: "Name", fields: { colRef: 2, rules: ["L", 19] } }
    ]
  }] });
  assert.deepEqual(expanded, { tables: [{
    id: "Data", fields: { isSummary: false }, columns: [
      { id: "Name", fields: { conditionalStyleRules: { status: "protected" } } }
    ]
  }] });
});

test("conditional style options are independently detected without projecting styles", () => {
  const fields = (widgetOptions: unknown, rules?: unknown) =>
    (projectPublicColumns({ columns: [
      { id: "Name", fields: { type: "Text", widgetOptions, ...(rules !== undefined ? { rules } : {}) } }
    ] }) as { columns: Array<{ fields: Record<string, unknown> }> }).columns[0]!.fields;
  const secret = "synthetic-private-style";
  const protectedFields = fields(JSON.stringify({ rulesOptions: [{ fillColor: secret }] }));
  assert.deepEqual(protectedFields.conditionalStyleOptions, { status: "protected" });
  assert.equal(protectedFields.conditionalStyleRules, undefined);
  // Legacy raw widgetOptions remains for MCP compatibility; only the new
  // projection is normalized and has no style values or helper IDs.
  assert.doesNotMatch(JSON.stringify(protectedFields.conditionalStyleOptions), /synthetic-private-style/);
  const together = fields(JSON.stringify({ rulesOptions: [{ textColor: secret }] }), ["L", 19]);
  assert.deepEqual(together.conditionalStyleRules, { status: "protected" });
  assert.deepEqual(together.conditionalStyleOptions, { status: "protected" });
  for (const malformed of [
    "{", "null", "x".repeat(16_385),
    JSON.stringify({ rulesOptions: null }),
    JSON.stringify({ rulesOptions: { fillColor: secret } }),
    JSON.stringify({ rulesOptions: [null] }),
    JSON.stringify({ rulesOptions: [secret] }),
    JSON.stringify({ rulesOptions: Array.from({ length: 33 }, () => ({})) })
  ]) {
    assert.deepEqual(fields(malformed).conditionalStyleOptions, { status: "incomplete" });
  }
  for (const empty of [
    undefined, "", JSON.stringify({ numMode: "decimal" }),
    JSON.stringify({ rulesOptions: [] })
  ]) {
    assert.equal(fields(empty).conditionalStyleOptions, undefined);
  }
  const expanded = projectPublicTables({ tables: [{
    id: "Data", fields: { tableRef: 1 }, columns: [
      { id: "Name", fields: { colRef: 3, widgetOptions: JSON.stringify({
        rulesOptions: [{ fillColor: secret }]
      }) } }
    ]
  }] }) as { tables: Array<{ columns: Array<{ fields: Record<string, unknown> }> }> };
  assert.deepEqual(expanded.tables[0]!.columns[0]!.fields.conditionalStyleOptions,
    { status: "protected" });
});

test("column discovery classifies native dropdown condition presence without promising Form enforcement", () => {
  const project = (widgetOptions: unknown) => projectPublicColumns({
    columns: [{ id: "Stage", fields: { type: "Ref:Structures", widgetOptions } }]
  }) as { columns: Array<{ fields: Record<string, unknown> }> };
  const valid = JSON.stringify({
    widget: "native", dropdownCondition: { text: 'choice.Statut == "validé"' }
  });
  assert.deepEqual(project(valid).columns[0]?.fields.dropdownCondition, {
    status: "protected"
  });
  for (const malformed of [
    "{", "null", JSON.stringify({ dropdownCondition: null }),
    JSON.stringify({ dropdownCondition: { text: " " } }),
    JSON.stringify({ dropdownCondition: { text: "x", parsed: 5 } }),
    "x".repeat(16_385)
  ]) {
    assert.deepEqual(project(malformed).columns[0]?.fields.dropdownCondition, {
      status: "incomplete"
    });
  }
  assert.equal(project('{"formRequired":true}').columns[0]?.fields.dropdownCondition, undefined);
  assert.equal(project("").columns[0]?.fields.dropdownCondition, undefined);
  assert.equal(project(undefined).columns[0]?.fields.dropdownCondition, undefined);
  const expanded = projectPublicTables({ tables: [{
    id: "Stages", fields: { tableRef: 8 }, columns: [
      { id: "Stage", fields: { colRef: 9, widgetOptions: valid } }
    ]
  }] }) as { tables: Array<{ columns: Array<{ fields: Record<string, unknown> }> }> };
  assert.deepEqual(expanded.tables[0]?.columns[0]?.fields.dropdownCondition, { status: "protected" });
});

test("column discovery projects native Form flags and redacts link-bearing questions", () => {
  const fields = (widgetOptions: unknown) => (projectPublicColumns({
    columns: [{ id: "Name", fields: { type: "Text", widgetOptions } }]
  }) as { columns: Array<{ fields: Record<string, unknown> }> }).columns[0]!.fields;
  assert.deepEqual(fields(JSON.stringify({
    question: "Votre nom", formRequired: true, formAcceptFromUrl: false
  })).formColumnOptions, {
    status: "supported", question: "Votre nom", required: true, acceptFromUrl: false
  });
  assert.deepEqual(fields(JSON.stringify({
    question: "Nom", formRequired: false, dropdownCondition: { text: "synthetic" }
  })).formColumnOptions, {
    status: "protected", question: "Nom", required: false
  });
  const secret = "synthetic-private-link-key";
  const redacted = fields(JSON.stringify({
    question: "https://example.invalid/?LinkKey=" + secret, formRequired: true
  }));
  assert.deepEqual(redacted.formColumnOptions, {
    status: "protected", question: { protected: true }, required: true
  });
  // Existing raw widgetOptions is still MCP compatibility output. Only the
  // NEW normalized preview promises redaction; removal needs a major decision.
  assert.doesNotMatch(JSON.stringify(redacted.formColumnOptions), /synthetic-private-link-key/);
  for (const bad of [
    "{", "null", JSON.stringify({ question: null }),
    JSON.stringify({ formRequired: 1 }),
    JSON.stringify({ formAcceptFromUrl: "yes" }), "x".repeat(16_385)
  ]) {
    assert.deepEqual(fields(bad).formColumnOptions, { status: "incomplete" });
  }
  for (const absent of [undefined, "", JSON.stringify({ numMode: "decimal" })]) {
    assert.equal(fields(absent).formColumnOptions, undefined);
  }
  const expanded = projectPublicTables({ tables: [{
    id: "Students", fields: { tableRef: 8 }, columns: [
      { id: "Name", fields: { colRef: 9,
        widgetOptions: JSON.stringify({ formRequired: true }) } }
    ]
  }] }) as { tables: Array<{ columns: Array<{ fields: Record<string, unknown> }> }> };
  assert.deepEqual(expanded.tables[0]!.columns[0]!.fields.formColumnOptions, {
    status: "supported", required: true
  });
});

test("unexpected upstream metadata shapes fail closed", () => {
  assert.throws(() => projectPublicTables({ tables: [{ fields: {} }] }), /table metadata shape/);
  assert.throws(() => projectPublicColumns({ columns: [{ id: "A" }] }), /column metadata shape/);
  assert.throws(() => projectPublicTables({ nope: [] }), /table metadata response shape/);
  assert.throws(() => projectPublicColumns({ nope: [] }), /column metadata response shape/);
});

test("legacy numeric UI layouts remain available but arbitrary layout metadata is omitted", () => {
  const safeLayout = {
    children: [{ leaf: 21, size: 60 }, { children: [{ leaf: 22 }] }],
    collapsed: [{ leaf: 23 }]
  };
  const widget: GristPageWidget = {
    id: 21, pageId: 7, tableRef: 2, type: "single", title: "Card",
    layoutSpec: safeLayout,
    sortColRefs: [11, "-12:emptyLast;naturalSort"]
  };
  const page: GristPage = {
    id: 7, pageRecordId: 12, name: "Page", type: "empty", indentation: 0,
    layoutSpec: safeLayout, widgets: [widget]
  };
  assert.deepEqual(projectPublicPage(page).layoutSpec, safeLayout);
  assert.deepEqual(projectPublicWidget(widget).layoutSpec, safeLayout);
  assert.deepEqual(projectPublicWidget(widget).sortColRefs, widget.sortColRefs);

  const raw = { ...safeLayout, privateUrl: "https://example.invalid/?LinkKey=synthetic-secret" };
  for (const projected of [
    projectPublicPage({ ...page, layoutSpec: raw }),
    projectPublicWidget({ ...widget, layoutSpec: raw }),
    projectPublicWidget({ ...widget, layoutSpec: { leaf: "synthetic-secret" } }),
    projectPublicWidget({ ...widget, sortColRefs: ["synthetic-secret"] })
  ]) {
    assert.equal(JSON.stringify(projected).includes("synthetic-secret"), false);
    assert.equal(projected.compatibilityMetadataOmitted, true);
  }
  assert.equal(raw.privateUrl.includes("synthetic-secret"), true);
});

test("dropdown structural projection shares bounded redaction and resolves expanded context", () => {
  const secret = "synthetic-private-predicate";
  const parsed = ["And", ["Eq", ["Attr", ["Name", "choice"], "Status"], ["Const", secret]],
    ["In", ["Attr", ["Name", "choice"], "id"], ["Attr", ["Name", "rec"], "Eligible"]],
    ["Eq", ["Attr", ["Name", "choice"], secret], ["Name", secret]]];
  const widgetOptions = JSON.stringify({ dropdownCondition: { text: "synthetic", parsed: JSON.stringify(parsed) } });
  const result = projectPublicTables({ tables: [
    { id: "Stages", fields: { tableRef: 1 }, columns: [
      { id: "Stage", fields: { colRef: 1, type: "Ref:Structures", widgetOptions } },
      { id: "Eligible", fields: { colRef: 2, type: "RefList:Structures" } }
    ] },
    { id: "Structures", fields: { tableRef: 2 }, columns: [
      { id: "Status", fields: { colRef: 3, type: "Choice" } }
    ] }
  ] }) as { tables: Array<{ columns: Array<{ fields: Record<string, unknown> }> }> };
  assert.deepEqual(result.tables[0]?.columns[0]?.fields.dropdownCondition, {
    status: "protected",
    textAstAgreement: "opaque",
    nativePredicate: ["And", ["Eq", ["Attr", ["Name", "choice"], "Status"], ["Const", ["Redacted"]]],
      ["In", ["Attr", ["Name", "choice"], "id"], ["Attr", ["Name", "rec"], "Eligible"]],
      ["Eq", ["Attr", ["Name", "choice"], ["Redacted"]], ["Redacted"]]],
    nativeDependencies: { basis: "persisted_ast", references: [
      { role: "choice", tableId: "Structures", columnId: "Status" },
      { role: "choice", tableId: "Structures", columnId: "id" },
      { role: "rec", tableId: "Stages", columnId: "Eligible" }
    ] }
  });
  const standalone = projectPublicColumns({ columns: [{ id: "Stage", fields: { type: "Ref:Structures",
    widgetOptions } }] }) as { columns: Array<{ fields: Record<string, unknown> }> };
  const diagnostic = JSON.stringify(standalone.columns[0]?.fields.dropdownCondition);
  assert(!diagnostic.includes("nativeDependencies"));
  assert(!diagnostic.includes(secret));
  assert(!diagnostic.includes("Status"));
  assert(!diagnostic.includes("Eligible"));
});

test("dropdown canonical text/AST agreement is bounded and does not expose values", () => {
  const choice = (id: string) => ["Attr", ["Name", "choice"], id];
  const rec = (id: string) => ["Attr", ["Name", "rec"], id];
  const secret = 'private "literal" (and or)';
  const eq = ["Eq", choice("Status"), ["Const", secret]];
  const membership = ["In", choice("id"), rec("Eligible")];
  const comparison = ["Eq", choice("Class"), rec("Class")];
  const literalText = "choice.Status == " + JSON.stringify(secret);
  const observe = (text: string, parsed: string) => {
    const result = projectPublicColumns({columns: [{id: "Stage", fields: {
      type: "Ref:Structures", widgetOptions: JSON.stringify({dropdownCondition: {text, parsed}})
    }}]}) as {columns: Array<{fields: {dropdownCondition: {textAstAgreement: string}}}>};
    const diagnostic = result.columns[0]!.fields.dropdownCondition;
    assert(!JSON.stringify(diagnostic).includes("private"));
    return diagnostic.textAstAgreement;
  };
  for (const [text, ast] of [
    [literalText, eq],
    ["choice.id in $Eligible", membership],
    ["choice.Class == $Class", comparison],
    ["not (" + literalText + ")", ["Not", eq]],
    ["(" + literalText + ") and (not (choice.id in $Eligible))", ["And", eq, ["Not", membership]]],
    ["(choice.id in $Eligible) or (choice.Class == $Class)", ["Or", membership, comparison]]
  ] as const) {
    assert.equal(observe(text, JSON.stringify(ast)), "canonical_match");
    assert.equal(observe(text, JSON.stringify(["Const", false])), "canonical_mismatch");
  }
  assert.equal(observe("choice.Status=='private'", JSON.stringify(eq)), "opaque");
  assert.equal(observe("(choice.id in $Eligible)", JSON.stringify(membership)), "opaque");
  assert.equal(observe("choice.id in $Eligible", "{"), "malformed");
  assert.equal(observe("choice.id in $Eligible", "null"), "malformed");
  assert.equal(observe("choice.id in $Eligible" + " ".repeat(20), JSON.stringify(membership)), "opaque");
  assert.equal(observe(Array(9).fill("(choice.id in $Eligible)").join(" and "), JSON.stringify(membership)), "opaque");
});
