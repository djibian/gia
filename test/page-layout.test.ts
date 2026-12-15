import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_NORMALIZED_LAYOUT_DEPTH,
  MAX_NORMALIZED_LAYOUT_NODES,
  normalizePageLayout,
  resolvePageLayoutUpdate, guardPageLayout
} from "../src/grist/pageLayout.js";

test("normalizes BoxSpec leaves to stable widget IDs", () => {
  const result = normalizePageLayout(
    {
      children: [
        { leaf: 201, size: 60 },
        {
          children: [{ leaf: 202 }, { leaf: 203 }],
          size: 40
        }
      ],
      collapsed: [{ leaf: 204, size: 25 }]
    },
    [201, 202, 203, 204, 205]
  );

  assert.deepEqual(result, {
    layoutNormalized: {
      root: {
        kind: "group",
        children: [
          { kind: "widget", widgetId: 201, size: 60 },
          {
            kind: "group",
            children: [
              { kind: "widget", widgetId: 202 },
              { kind: "widget", widgetId: 203 }
            ],
            size: 40
          }
        ]
      },
      collapsedWidgetIds: [204],
      unplacedWidgetIds: [205]
    }
  });
});

test("unknown, duplicate and malformed leaves are never exposed", () => {
  const result = normalizePageLayout(
    {
      children: [
        { leaf: 201 },
        { leaf: 999 },
        { leaf: 201 },
        { leaf: "202" },
        { children: [] }
      ],
      collapsed: [
        { leaf: 202 },
        { leaf: 999 },
        { leaf: 202 },
        { leaf: 203, children: [{ leaf: 201 }] }
      ]
    },
    [201, 202, 203]
  );

  assert.deepEqual(result, {
    layoutNormalized: {
      root: {
        kind: "group",
        children: [{ kind: "widget", widgetId: 201 }]
      },
      collapsedWidgetIds: [202],
      unplacedWidgetIds: [203]
    },
    layoutNormalizationIncomplete: true
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("999"), false);
  assert.equal(serialized.includes('"202"'), false);
});

test("unknown native BoxSpec keys mark normalization incomplete instead of being silently accepted", () => {
  const rootUnknown = normalizePageLayout(
    { children: [{ leaf: 1 }], mystery: true },
    [1]
  );
  assert.equal(rootUnknown.layoutNormalizationIncomplete, true);
  assert.equal(rootUnknown.layoutNormalized?.root?.kind, "group");

  const nestedUnknown = normalizePageLayout(
    { children: [{ leaf: 1, mystery: true }] },
    [1]
  );
  assert.equal(nestedUnknown.layoutNormalizationIncomplete, true);

  const collapsedUnknown = normalizePageLayout(
    { leaf: 1, collapsed: [{ leaf: 2, mystery: true }] },
    [1, 2]
  );
  assert.equal(collapsedUnknown.layoutNormalizationIncomplete, true);
});

test("invalid layout shape is explicit and still reports known unplaced widgets", () => {
  assert.deepEqual(normalizePageLayout("not-json", [3, 1, 2]), {
    layoutNormalized: {
      collapsedWidgetIds: [],
      unplacedWidgetIds: [1, 2, 3]
    },
    layoutNormalizationIncomplete: true
  });

  assert.deepEqual(normalizePageLayout(undefined, [1, 2]), {});
});

test("normalization is bounded by depth", () => {
  let spec: unknown = { leaf: 1 };
  for (let index = 0; index <= MAX_NORMALIZED_LAYOUT_DEPTH; index += 1) {
    spec = { children: [spec] };
  }

  const result = normalizePageLayout(spec, [1]);
  assert.equal(result.layoutNormalizationIncomplete, true);
  assert.deepEqual(result.layoutNormalized?.unplacedWidgetIds, [1]);
});

test("normalization is bounded by node count", () => {
  const spec = {
    children: Array.from(
      { length: MAX_NORMALIZED_LAYOUT_NODES + 25 },
      (_, index) => ({ leaf: index + 1 })
    )
  };
  const widgetIds = Array.from(
    { length: MAX_NORMALIZED_LAYOUT_NODES + 25 },
    (_, index) => index + 1
  );

  const result = normalizePageLayout(spec, widgetIds);
  assert.equal(result.layoutNormalizationIncomplete, true);
  assert.ok(result.layoutNormalized?.root);
  const root = result.layoutNormalized?.root;
  assert.equal(root?.kind, "group");
  if (root?.kind === "group") {
    // One node slot is consumed by the root itself.
    assert.equal(root.children.length, MAX_NORMALIZED_LAYOUT_NODES - 1);
  }
  assert.equal(result.layoutNormalized?.unplacedWidgetIds.length, 26);
});

test("resolves stable-ID layout input to the exact Grist BoxSpec", () => {
  const resolved = resolvePageLayoutUpdate(
    {
      root: {
        kind: "group",
        children: [
          { kind: "widget", widgetId: 201, size: 60 },
          {
            kind: "group",
            children: [
              { kind: "widget", widgetId: 202 },
              { kind: "widget", widgetId: 203 }
            ],
            size: 40
          }
        ]
      },
      collapsedWidgetIds: [204]
    },
    [201, 202, 203, 204]
  );

  assert.deepEqual(resolved.layoutSpec, {
    children: [
      { leaf: 201, size: 60 },
      {
        children: [{ leaf: 202 }, { leaf: 203 }],
        size: 40
      }
    ],
    collapsed: [{ leaf: 204 }]
  });
  assert.equal(resolved.layoutSpecJson, JSON.stringify(resolved.layoutSpec));
  assert.deepEqual(resolved.expectedLayout, {
    root: {
      kind: "group",
      children: [
        { kind: "widget", widgetId: 201, size: 60 },
        {
          kind: "group",
          children: [
            { kind: "widget", widgetId: 202 },
            { kind: "widget", widgetId: 203 }
          ],
          size: 40
        }
      ]
    },
    collapsedWidgetIds: [204],
    unplacedWidgetIds: []
  });
});

test("layout mutation requires an exact partition of current widget IDs", () => {
  assert.throws(
    () =>
      resolvePageLayoutUpdate(
        { root: { kind: "widget", widgetId: 1 } },
        [1, 2]
      ),
    /missing widget 2/
  );
  assert.throws(
    () =>
      resolvePageLayoutUpdate(
        {
          root: {
            kind: "group",
            children: [
              { kind: "widget", widgetId: 1 },
              { kind: "widget", widgetId: 1 }
            ]
          },
          collapsedWidgetIds: [2]
        },
        [1, 2]
      ),
    /appears more than once/
  );
  assert.throws(
    () =>
      resolvePageLayoutUpdate(
        {
          root: { kind: "widget", widgetId: 1 },
          collapsedWidgetIds: [1]
        },
        [1]
      ),
    /both placed and collapsed/
  );
  assert.throws(
    () =>
      resolvePageLayoutUpdate(
        {
          root: { kind: "widget", widgetId: 999 }
        },
        [1]
      ),
    /does not exist/
  );
});

test("layout mutation enforces the same depth bound as normalization", () => {
  let root: any = { kind: "widget", widgetId: 1 };
  for (let index = 0; index <= MAX_NORMALIZED_LAYOUT_DEPTH; index += 1) {
    root = { kind: "group", children: [root] };
  }

  assert.throws(
    () => resolvePageLayoutUpdate({ root }, [1]),
    /maximum depth/
  );
});

test("guarded page layout compares complete native trees, including unprojected collapsed sizes",()=>{
  const ids=[1,2,3];
  const prior={root:{kind:"group" as const,children:[{kind:"widget" as const,widgetId:1},{kind:"widget" as const,widgetId:2}]},collapsedWidgetIds:[3]};
  const desired={root:{kind:"group" as const,children:[...prior.root.children].reverse()},collapsedWidgetIds:[3]};
  const before=resolvePageLayoutUpdate(prior,ids),plan=resolvePageLayoutUpdate(desired,ids);
  assert.equal(guardPageLayout(before.layoutSpec,ids,plan,prior),true);
  assert.equal(guardPageLayout(plan.layoutSpec,ids,plan,prior),false);
  assert.throws(()=>guardPageLayout(before.layoutSpec,ids,plan,desired),/conflicts/);
  assert.throws(()=>guardPageLayout(plan.layoutSpec,ids,plan,{root:prior.root.children[0]!}),/missing widget/);
  assert.throws(()=>guardPageLayout(undefined,ids,plan,prior),/conflicts/);
  const hiddenSize={...before.layoutSpec,collapsed:[{leaf:3,size:25}]};
  assert.deepEqual(normalizePageLayout(hiddenSize,ids).layoutNormalized,before.expectedLayout);
  assert.throws(()=>guardPageLayout(hiddenSize,ids,plan,prior),/conflicts/);
  assert.throws(()=>guardPageLayout({...before.layoutSpec,collapsed:[]},ids,plan,prior),/conflicts/);
});
