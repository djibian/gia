import { MAX_RECONCILIATION_COLUMNS, nativeMatchSupported } from "../grist/recordReconcile.js";
import { compositeSeedKeySupported } from "../grist/recordEnsure.js";
import { validCalculationExpectations, MAX_RECONCILIATION_REFERENCE_IDS, MAX_RECONCILIATION_LIST_LABELS, MAX_RECONCILIATION_LIST_LABEL_LENGTH, MIN_RECONCILIATION_SECONDS, MAX_RECONCILIATION_SECONDS, RECONCILIATION_TIMEZONE, MAX_RECONCILIATION_TIMEZONE_LENGTH } from "../grist/nativeCalculation.js";
import { APPEARANCE_ALIGNMENTS } from "../grist/appearanceOptions.js";
import { validStyleInspectionTargets } from "../grist/styleRules.js";
import { samePresentationPatchKeys } from "../grist/presentationOptions.js";
import { NUMBER_MODES, DATE_PATTERNS, TIME_PATTERNS } from "../grist/formatOptions.js";
import { PUBLIC_FORMULA_COLUMN_ID, RECALC_MODES, isTriggerColumnType } from "../grist/columnFormulaReplacement.js";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { configuredColumnSchema, dropdownConditionSchema } from "../grist/configuredColumns.js";

import {
  ACCESS_POLICY_OPERATIONS,
  validAccessRuleChecks,
  ACCESS_RULE_USER_PROPERTIES,
  ACCESS_USER_ATTRIBUTE_PROPERTIES,
  MAX_ACCESS_RULE_COLUMNS,
  MAX_ACCESS_RULE_CONDITION_DEPTH,
  MAX_ACCESS_RULE_CONDITION_WIDTH,
  MAX_ACCESS_RULE_LINK_KEY_NAME_LENGTH,
  MAX_ACCESS_RULES_PER_GROUP
} from "../grist/accessRules.js";
import type { AccessRuleCondition } from "../grist/accessRules.js";
import type {
  AuthorizedGristService,
  PageWidgetUpdateInput
} from "../grist/authorizedService.js";
import {
  MAX_CARD_LAYOUT_NODES,
  type NormalizedCardLayoutNode
} from "../grist/cardLayout.js";
import { MAX_PAGE_ORDER_PAGES } from "../grist/pageOrder.js";
import { GRIST_CHART_TYPES } from "../grist/chartTypes.js";
import { MAX_CHART_SERIES } from "../grist/chartConfig.js";
import {
  MAX_CUSTOM_WIDGET_MAPPED_COLUMNS,
  MAX_CUSTOM_WIDGET_MAPPING_KEYS
} from "../grist/customWidgetSettings.js";
import { GRID_ROW_NUMBER_MODES, MAX_GRID_ROW_HEIGHT_LINES } from "../grist/gridOptions.js";
import {
  MAX_NORMALIZED_LAYOUT_NODES,
  MAX_NORMALIZED_LAYOUT_WIDGET_IDS,
  type NormalizedPageLayoutNode
} from "../grist/pageLayout.js";
import { MAX_SUMMARY_GROUP_BY_COLUMNS } from "../grist/summaryTables.js";
import { DOCUMENT_TIMEZONE_CHOICES } from "../grist/service.js";
import { DOCUMENT_LOCALE_CHOICES } from "../grist/documentLocale.js";
import { NATIVE_WIDGET_TYPES } from "../grist/uiActionsAdapter.js";
import {
  MAX_WIDGET_SORT_COLUMNS,
  WIDGET_SORT_DIRECTIONS
} from "../grist/widgetSort.js";
import {
  MAX_WIDGET_FIELD_WIDTH,
  MAX_WIDGET_VISIBLE_FIELDS, validGuardedFieldOrder
} from "../grist/widgetFields.js";
import {
  MAX_WIDGET_FILTERS,
  MAX_WIDGET_FILTER_VALUES, RELATIVE_DATE_UNITS, MAX_RELATIVE_DATE_QUANTITY,
  validGuardedFilterTargets, type WidgetFilterUpdateInput
} from "../grist/widgetFilters.js";
import {
  columnCreationFieldsSchema,
  columnMutationFieldsSchema,
  tableMutationFieldsSchema
} from "../operations/schemaMutationContract.js";
import { getLeanToolMetadata, leanActionHelp, leanToolHelp, type LeanToolSettings } from "./leanRegistry.js";
import { errorResult, textResult } from "./results.js";

function boundedPositiveInt(max: number, defaultValue: number) {
  let schema = z.number().int().min(1);
  if (max > 0) schema = schema.max(max);
  return schema.default(defaultValue);
}

function boundedArray<T extends z.ZodType>(schema: T, max: number) {
  let result = z.array(schema).min(1);
  if (max > 0) result = result.max(max);
  return result;
}

const conditionalStyleSchema = z.object({
  fillColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  textColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  fontBold: z.boolean().optional()
}).strict().refine(value => Object.keys(value).length > 0, "Supply a color or fontBold.").meta({id:"GiaColumnStyle"});

const nativeStylePatchAttributes = z.object({
  fillColor:z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  textColor:z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  fontBold:z.boolean().optional(),fontItalic:z.boolean().optional(),
  fontUnderline:z.boolean().optional(),fontStrikethrough:z.boolean().optional()
}).strict().refine(value=>Object.keys(value).length>0,"Provide a native style attribute.").meta({id:"GiaStyleAttributes"});
const appearanceUpdateSchema=z.object({
              textColor:z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional(),
              fillColor:z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional(),
              headerTextColor:z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional(),
              headerFillColor:z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional(),
              fontBold:z.boolean().nullable().optional(),fontItalic:z.boolean().nullable().optional(),
              fontUnderline:z.boolean().nullable().optional(),fontStrikethrough:z.boolean().nullable().optional(),
              headerFontBold:z.boolean().nullable().optional(),headerFontItalic:z.boolean().nullable().optional(),
              headerFontUnderline:z.boolean().nullable().optional(),headerFontStrikethrough:z.boolean().nullable().optional(),
              wrap:z.boolean().nullable().optional(),alignment:z.enum(APPEARANCE_ALIGNMENTS).nullable().optional()
            }).strict().refine(value=>Object.keys(value).length>0,"Provide appearance fields.").meta({id:"GiaAppearanceUpdate"});
const formatUpdateSchema=z.object({
              numMode:z.enum(NUMBER_MODES).nullable().optional(),
              decimals:z.number().int().min(0).max(20).nullable().optional(),
              maxDecimals:z.number().int().min(0).max(20).nullable().optional(),
              numSign:z.literal("parens").nullable().optional(),
              currency:z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
              dateFormat:z.enum(DATE_PATTERNS).optional(),timeFormat:z.enum(TIME_PATTERNS).optional()
            }).strict().refine(value=>Object.keys(value).length>0,"Provide format fields.").meta({id:"GiaFormatUpdate"});
const formOptionsUpdateSchema=z.object({
  question:z.string().trim().min(1).max(300).nullable().optional(),
  required:z.boolean().optional(),acceptFromUrl:z.boolean().optional()
}).strict().refine(value=>Object.values(value).some(item=>item!==undefined),"At least one Form option is required.").meta({id:"GiaFormOptionsUpdate"});
const choiceOrderSchema=z.array(z.string().min(1).max(120)
              .refine(value => value.trim() === value &&
                !/[\u0000-\u001f\u007f]/.test(value), "Plain bounded labels only."))
              .min(2).max(64)
              .refine(values => new Set(values).size === values.length,
                "Reordering requires distinct choice labels.").meta({id:"GiaChoiceOrder"});
const choiceColorsSchema=z.object({
              fillColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
              textColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional()
            }).strict().refine(value => Object.keys(value).length > 0, "At least one color required.").meta({id:"GiaChoiceColors"});
const styleFormula=z.string().min(1).max(4096);
const stylePatchSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("append"),conditionFormula:styleFormula,style:nativeStylePatchAttributes}).strict(),
  z.object({kind:z.literal("update"),conditionFormula:styleFormula,style:nativeStylePatchAttributes}).strict(),
  z.object({kind:z.literal("replace_formula"),previousFormula:styleFormula,conditionFormula:styleFormula}).strict(),
  z.object({kind:z.literal("move_before"),conditionFormula:styleFormula,beforeFormula:styleFormula.nullable()}).strict(),
  z.object({kind:z.literal("remove"),conditionFormula:styleFormula,confirmRemoveRule:z.literal(true)}).strict()
]);

function dictionarySchema<T extends z.ZodType>(valueSchema: T, minKeyLength = 0) {
  // Zod skips __proto__ before validating record keys. Reject the raw own key
  // first so an accepted mutation/filter can never silently lose an intention.
  return z.preprocess((value, context) => {
    if (value !== null && typeof value === "object" && Object.hasOwn(value, "__proto__")) {
      context.addIssue({ code: "custom", message: "Dictionary key __proto__ is unsupported.", path: ["__proto__"] });
      return z.NEVER;
    }
    return value;
  }, z.record(z.string().min(minKeyLength), valueSchema));
}

const documentIdSchema = z.string().trim().min(1);
const tableIdSchema = z.string().trim().min(1);
const columnIdSchema = z.string().trim().min(1);
const positiveIdSchema = z.number().int().positive();
const seedKeyShape={
  keyColumnId:columnIdSchema.optional(),
  keyColumnIds:z.array(columnIdSchema).min(2).max(4).refine(compositeSeedKeySupported).optional()
};
const oneSeedKey=(input:{keyColumnId?:string|undefined;keyColumnIds?:string[]|undefined})=>
  (input.keyColumnId!==undefined)!==(input.keyColumnIds!==undefined);
const nativeRecordPairsSchema=z.array(z.object({sourceRecordId:positiveIdSchema,targetRecordId:positiveIdSchema}).strict())
  .min(1).max(8).refine(pairs=>new Set(pairs.map(p=>p.sourceRecordId+":"+p.targetRecordId)).size===pairs.length)
  .meta({id:"GiaRecordPairs"});
// Shared closed identifier definitions keep the advertised MCP contract compact.
const publicStableIdSchema = z.string().regex(PUBLIC_FORMULA_COLUMN_ID).meta({id:"GiaPublicId"});
const triggerRecalculationSchema = z.object({
  mode: z.enum(RECALC_MODES),
  dependencyColumnIds: z.array(publicStableIdSchema).max(100)
    .refine(ids=>new Set(ids).size===ids.length,"Dependencies must be distinct.")
}).strict().refine(policy=>policy.mode==="default"||policy.dependencyColumnIds.length===0,
  "Only DEFAULT accepts dependencies.").meta({id:"GiaTriggerPolicy"});
const accessRuleIdentifierSchema = z.string().min(1).max(100).regex(/^[A-Za-z_][A-Za-z0-9_]*$/).meta({id:"GiaAclId"});
const groupByColumnIdsSchema = z.array(columnIdSchema)
  .max(MAX_SUMMARY_GROUP_BY_COLUMNS)
  .refine(ids => new Set(ids).size === ids.length, "Summary group-by column IDs must be unique.");
const accessPermissionValueSchema = z.enum(["allow", "deny", "unspecified"]);
const accessRuleLinkKeyNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_ACCESS_RULE_LINK_KEY_NAME_LENGTH)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "LinkKey names must be safe identifiers.").meta({id:"GiaLinkKeyName"});
const accessRuleTargetColumnIdsSchema = z.array(columnIdSchema)
  .min(1).max(MAX_ACCESS_RULE_COLUMNS)
  .refine(ids=>new Set(ids).size===ids.length,"Access-rule target column IDs must be unique.")
  .meta({id:"GiaAclCols"});
const accessRuleTargetSchema = z.object({
  tableId:tableIdSchema,columnIds:accessRuleTargetColumnIdsSchema.optional()
}).strict().meta({id:"GiaAclTarget"});

const accessRuleSchemaIdentity = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("table"), tableId: tableIdSchema }).strict(),
  z.object({ kind: z.literal("column"), tableId: tableIdSchema, columnId: columnIdSchema }).strict()
]);
const accessPolicyCoverageSchema = z.object({
  target: accessRuleSchemaIdentity,
  operation: z.enum(ACCESS_POLICY_OPERATIONS)
}).strict();
const publicAclCheckTargetSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("table"),tableId:publicStableIdSchema}).strict(),
  z.object({kind:z.literal("column"),tableId:publicStableIdSchema,columnId:publicStableIdSchema}).strict()
]);
const accessRuleChecksSchema=z.array(z.discriminatedUnion("kind",[
  z.object({kind:z.literal("schema_impact"),target:publicAclCheckTargetSchema}).strict(),
  z.object({kind:z.literal("policy_coverage"),target:publicAclCheckTargetSchema,
    operation:z.enum(ACCESS_POLICY_OPERATIONS)}).strict()
])).min(1).max(8).refine(validAccessRuleChecks,"Provide distinct public structural ACL checks.");

// Same access_rule_group action, closed alternate target; no additional MCP tool.
const accessUserAttributeTargetSchema = z.object({
  userAttributeName: accessRuleLinkKeyNameSchema
}).strict();
const accessUserAttributeDefinitionSchema = z.object({
  tableId: accessRuleIdentifierSchema,
  lookupColId: accessRuleIdentifierSchema,
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("user_property"),
      property: z.enum(ACCESS_USER_ATTRIBUTE_PROPERTIES) }).strict(),
    z.object({ kind: z.literal("link_key"),
      name: accessRuleLinkKeyNameSchema }).strict()
  ])
}).strict();

const accessRuleLeafConditionVariants = [
  z.object({ kind: z.literal("everyone") }).strict(),
  z
    .object({
      kind: z.literal("user_access"),
      operator: z.enum(["equals", "not_equals"]),
      role: z.enum(["owner", "editor", "viewer"])
    })
    .strict(),
  z.object({
    kind: z.literal("user_access_membership"),
    operator: z.enum(["in", "not_in"]),
    roles: z.array(z.enum(["owner", "editor", "viewer"])).min(2).max(3)
      .refine((roles) => new Set(roles).size === roles.length, "Membership roles must be unique.")
  }).strict(),
  z.object({
    kind: z.literal("user_login_status"),
    operator: z.enum(["equals", "not_equals"]),
    value: z.boolean()
  }).strict(),
  z.object({
    kind: z.literal("user_attribute_flag"),
    attributeName: accessRuleLinkKeyNameSchema,
    attributeColumnId: accessRuleIdentifierSchema
  }).strict(),
  z.object({
    kind: z.literal("record_in_user_attribute_ref_list"),
    operator: z.enum(["in", "not_in"]),
    columnId: accessRuleIdentifierSchema,
    attributeName: accessRuleLinkKeyNameSchema,
    attributeColumnId: accessRuleIdentifierSchema,
    record: z.literal("newRec").optional()
  }).strict(),
  z
    .object({
      kind: z.literal("match_user"),
      operator: z.enum(["equals", "not_equals"]),
      columnId: columnIdSchema,
      userProperty: z.enum(ACCESS_RULE_USER_PROPERTIES),
      record: z.literal("newRec").optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal("match_link_key"),
      operator: z.enum(["equals", "not_equals"]),
      columnId: columnIdSchema,
      linkKeyName: accessRuleLinkKeyNameSchema,
      record: z.literal("newRec").optional()
    })
    .strict(),
  z.object({
    kind: z.literal("match_user_attribute"),
    operator: z.enum(["equals", "not_equals"]),
    columnId: accessRuleIdentifierSchema,
    attributeName: accessRuleLinkKeyNameSchema,
    attributeColumnId: accessRuleIdentifierSchema,
    record: z.literal("newRec").optional()
  }).strict(),
  z.object({
    kind: z.literal("match_boolean"),
    operator: z.enum(["equals", "not_equals"]),
    columnId: columnIdSchema,
    value: z.boolean(),
    record: z.literal("newRec").optional()
  }).strict(),
  z.object({
    kind: z.literal("match_integer_flag"),
    operator: z.enum(["equals", "not_equals"]),
    columnId: columnIdSchema,
    value: z.union([z.literal(0), z.literal(1)]),
    record: z.literal("newRec").optional()
  }).strict(),
  z.object({
    kind: z.literal("match_empty_text"),
    operator: z.enum(["equals", "not_equals"]),
    columnId: columnIdSchema,
    record: z.literal("newRec").optional()
  }).strict(),
  z.object({
    kind: z.literal("column_change"),
    operator: z.enum(["equals", "not_equals"]),
    columnId: columnIdSchema
  }).strict()
] as const;

// Preserve the existing finite Zod validators and give each depth a named,
// shared JSON Schema definition. Without these local $defs, the SDK inlines
// the same child under all/any/not at every level (exponential tools/list).
// The names are metadata for schema serialization, not extra runtime actions.
function boundedAccessRuleConditionSchema(depth: number): z.ZodType<AccessRuleCondition> {
  const metadata = { id: `GiaAccessRuleConditionDepth${depth}` };
  if (depth === 0) {
    return z.discriminatedUnion("kind", accessRuleLeafConditionVariants).meta(metadata);
  }
  const child = boundedAccessRuleConditionSchema(depth - 1);
  return z.discriminatedUnion("kind", [
    ...accessRuleLeafConditionVariants,
    z.object({
      kind: z.literal("all"),
      conditions: z.array(child).min(2).max(MAX_ACCESS_RULE_CONDITION_WIDTH)
    }).strict(),
    z.object({
      kind: z.literal("any"),
      conditions: z.array(child).min(2).max(MAX_ACCESS_RULE_CONDITION_WIDTH)
    }).strict(),
    z.object({
      kind: z.literal("not"),
      condition: child
    }).strict()
  ]).meta(metadata);
}

const accessRuleConditionSchema = boundedAccessRuleConditionSchema(MAX_ACCESS_RULE_CONDITION_DEPTH);
const accessRuleSchema = z
  .object({
    condition: accessRuleConditionSchema,
    permissions: z
      .object({
        read: accessPermissionValueSchema,
        update: accessPermissionValueSchema,
        create: accessPermissionValueSchema.optional(),
        delete: accessPermissionValueSchema.optional()
      })
      .strict()
  })
  .strict().meta({ id: "GiaAccessRule" });

const widgetSortSchema = z
  .array(
    z
      .object({
        columnId: columnIdSchema,
        direction: z.enum(WIDGET_SORT_DIRECTIONS),
        emptyLast: z.boolean().optional(),
        naturalSort: z.boolean().optional(),
        orderByChoice: z.boolean().optional()
      })
      .strict()
  )
  .max(MAX_WIDGET_SORT_COLUMNS).meta({id:"GiaWidgetSort"});

const customWidgetMappingValueSchema = z.union([
  columnIdSchema,
  z.array(columnIdSchema).max(MAX_CUSTOM_WIDGET_MAPPED_COLUMNS),
  z.null()
]);

const customWidgetColumnsMappingSchema = dictionarySchema(customWidgetMappingValueSchema, 1)
  .refine(
    (value) => Object.keys(value).length <= MAX_CUSTOM_WIDGET_MAPPING_KEYS,
    `Custom widget mappings support at most ${MAX_CUSTOM_WIDGET_MAPPING_KEYS} keys.`
  );

const calendarConfigSchema = z
  .object({
    titleColumnId: columnIdSchema,
    startDateColumnId: columnIdSchema,
    endDateColumnId: columnIdSchema.optional(),
    allDayColumnId: columnIdSchema.optional(),
    typeColumnId: columnIdSchema.optional()
  })
  .strict().meta({id:"GiaCalendarConfig"});

const customWidgetOptionScalar = z.union([
  z.string().max(160),
  z.number().finite().min(-1_000_000).max(1_000_000),
  z.boolean()
]);
const customWidgetOptionValue = z.union([
  customWidgetOptionScalar,
  z.array(z.union([z.string().max(160),
    z.number().finite().min(-1_000_000).max(1_000_000)])).max(20),
  z.null()
]);
const customWidgetSettingsUpdateSchema = z
  .object({
    access: z.enum(["none", "read table", "full"]).optional(),
    confirmDataAccess: z.literal(true).optional(),
    columnsMapping: customWidgetColumnsMappingSchema.nullable().optional(),
    optionsPatch: dictionarySchema(customWidgetOptionValue, 1).optional(),
    resetWidgetOptions: z.literal(true).optional()
  })
  .strict()
  .refine(
    (value) => value.access !== undefined || value.columnsMapping !== undefined ||
      value.optionsPatch !== undefined || value.resetWidgetOptions === true,
    "At least one of access, columnsMapping, optionsPatch or resetWidgetOptions must be supplied."
  )
  .refine(
    (value) => value.resetWidgetOptions !== true ||
      (value.optionsPatch === undefined &&
        (value.access === undefined || value.access === "none")),
    "Widget option reset cannot be combined with a patch or a data access grant."
  );

const widgetVisibleFieldsSchema = z
  .array(
    z
      .object({
        columnId: columnIdSchema,
        width: z.number().int().min(1).max(MAX_WIDGET_FIELD_WIDTH).optional()
      })
      .strict()
  )
  .max(MAX_WIDGET_VISIBLE_FIELDS)
  .refine(
    (fields) => new Set(fields.map((field) => field.columnId)).size === fields.length,
    "Widget visible field column IDs must be unique."
  );


const widgetFilterValueSchema = z.union([
  z.string().max(10000),
  z.number().finite(),
  z.boolean(),
  z.null()
]);

const relativeDatePeriodSchema=z.object({
  quantity:z.number().int().min(-MAX_RELATIVE_DATE_QUANTITY).max(MAX_RELATIVE_DATE_QUANTITY),
  unit:z.enum(RELATIVE_DATE_UNITS),endOf:z.boolean().optional()
}).strict();
const widgetFilterBoundSchema=z.union([z.number().finite(),
  z.array(relativeDatePeriodSchema).min(1).max(2).refine(periods=>periods.length!==2||periods[1]?.unit==="day",
    "The second native relative-date period must use days.")]);
const widgetFilterUpdateSchema = z
  .array(
    z.discriminatedUnion("mode", [
      z
        .object({
          columnId: columnIdSchema,
          mode: z.literal("include"),
          values: z.array(widgetFilterValueSchema).max(MAX_WIDGET_FILTER_VALUES),
          pinned: z.boolean().optional()
        })
        .strict(),
      z
        .object({
          columnId: columnIdSchema,
          mode: z.literal("exclude"),
          values: z.array(widgetFilterValueSchema).max(MAX_WIDGET_FILTER_VALUES),
          pinned: z.boolean().optional()
        })
        .strict(),
      z
        .object({
          columnId: columnIdSchema,
          mode: z.literal("range"),
          min: widgetFilterBoundSchema.optional(),
          max: widgetFilterBoundSchema.optional(),
          pinned: z.boolean().optional()
        })
        .strict()
        .refine(
          (value) =>
            (value.min !== undefined || value.max !== undefined) &&
            (typeof value.min!=="number"||typeof value.max!=="number"||value.min<=value.max),
          "Range filters require at least one bound and min must not exceed max."
        ),
      z
        .object({
          columnId: columnIdSchema,
          mode: z.literal("remove")
        })
        .strict()
    ])
  )
  .min(1)
  .max(MAX_WIDGET_FILTERS)
  .refine(
    (filters) =>
      new Set(filters.map((filter) => filter.columnId)).size === filters.length,
    "Widget filter column IDs must be unique within one update."
  ).meta({id:"GiaWidgetFilterUpdate"});

const frozenPrefixSchema=z.array(publicStableIdSchema).max(MAX_WIDGET_VISIBLE_FIELDS-1)
  .refine(ids=>new Set(ids).size===ids.length).meta({id:"GiaFrozenPrefix"});

const gridRowHeightSchema=z.discriminatedUnion("mode",[
  z.object({mode:z.literal("auto")}).strict(),
  z.object({mode:z.literal("limited"),lines:z.number().int().min(1).max(MAX_GRID_ROW_HEIGHT_LINES)}).strict(),
  z.object({mode:z.literal("uniform"),lines:z.number().int().min(1).max(MAX_GRID_ROW_HEIGHT_LINES)}).strict()
]).meta({id:"GiaGridRowHeight"});

const gridOptionsUpdateSchema = z
  .object({
    verticalGridlines: z.boolean().optional(),
    horizontalGridlines: z.boolean().optional(),
    zebraStripes: z.boolean().optional(),
    rowNumbers: z.enum(GRID_ROW_NUMBER_MODES).optional(),
    rowHeight:gridRowHeightSchema.optional(),
    expectedRowHeight:gridRowHeightSchema.optional(),
    frozenColumnIds: frozenPrefixSchema.optional(),
    expectedFrozenColumnIds: frozenPrefixSchema.optional()
  })
  .strict()
  .refine(
    (value) =>
      value.verticalGridlines !== undefined ||
      value.horizontalGridlines !== undefined ||
      value.zebraStripes !== undefined ||
      value.rowNumbers !== undefined || value.frozenColumnIds !== undefined || value.rowHeight !== undefined,
    "At least one grid display option must be supplied."
  ).refine(value=>value.expectedFrozenColumnIds===undefined||(value.frozenColumnIds!==undefined&&
    Object.entries(value).every(([key,field])=>key==="frozenColumnIds"||key==="expectedFrozenColumnIds"||field===undefined)),
    "Expected frozen prefix requires a standalone desired frozen prefix.")
  .refine(value=>value.expectedRowHeight===undefined||(value.rowHeight!==undefined&&
    Object.entries(value).every(([key,field])=>key==="rowHeight"||key==="expectedRowHeight"||field===undefined)),
    "Expected row height requires a standalone desired row height.");

const pageOrderSchema=z.array(positiveIdSchema).min(1).max(MAX_PAGE_ORDER_PAGES)
  .refine(ids=>new Set(ids).size===ids.length,"Page IDs must be unique.").meta({id:"GiaPageOrder"});

const pageLayoutNodeSchema: z.ZodType<NormalizedPageLayoutNode> = z.lazy(() =>
  z.union([
    z
      .object({
        kind: z.literal("widget"),
        widgetId: positiveIdSchema,
        size: z.number().nonnegative().optional()
      })
      .strict(),
    z
      .object({
        kind: z.literal("group"),
        children: z
          .array(pageLayoutNodeSchema)
          .min(1)
          .max(MAX_NORMALIZED_LAYOUT_NODES),
        size: z.number().nonnegative().optional()
      })
      .strict()
  ])
);

const cardLayoutNodeSchema: z.ZodType<NormalizedCardLayoutNode> = z.lazy(() =>
  z.union([
    z
      .object({
        kind: z.literal("field"),
        columnId: columnIdSchema,
        size: z.number().positive().optional()
      })
      .strict(),
    z
      .object({
        kind: z.literal("group"),
        children: z
          .array(cardLayoutNodeSchema)
          .min(1)
          .max(MAX_CARD_LAYOUT_NODES),
        size: z.number().positive().optional()
      })
      .strict()
  ])
);

const cardLayoutUpdateSchema = z
  .object({
    root: cardLayoutNodeSchema
  })
  .strict().meta({id:"GiaCardLayout"});

const pageLayoutUpdateSchema = z
  .object({
    root: pageLayoutNodeSchema,
    collapsedWidgetIds: z
      .array(positiveIdSchema)
      .max(MAX_NORMALIZED_LAYOUT_WIDGET_IDS)
      .optional()
  })
  .strict().meta({id:"GiaPageLayout"});

const formParagraphSchema = z.object({
  type: z.literal("paragraph"), text: z.string().max(300),
  alignment: z.enum(["left", "center", "right"]).optional()
}).strict();
const formFieldSchema = z.object({
  type: z.literal("field"), columnId: columnIdSchema
}).strict();
const formLinkSchema = z.object({
  type: z.literal("form_link"), label: z.string().min(1).max(100),
  prefix: z.string().min(1).max(160).optional(),
  targetPageId: positiveIdSchema, targetWidgetId: positiveIdSchema,
  alignment: z.enum(["left", "center", "right"]).optional()
}).strict();
const formSectionSchema = z.object({
  type: z.literal("section"),
  children: z.array(z.discriminatedUnion("type", [formParagraphSchema, formFieldSchema, formLinkSchema]))
    .min(1).max(40)
}).strict();
const formSubmitSchema = z.object({ type: z.literal("submit") }).strict();
const formLayoutUpdateSchema = z.object({
  children: z.array(z.discriminatedUnion("type", [
    formParagraphSchema, formLinkSchema, formSectionSchema, formSubmitSchema
  ])).min(2).max(40),
  confirmPublicLink: z.literal(true).optional(),
  submitText: z.string().max(300).optional(),
  successText: z.string().max(300).optional(),
  successRedirect: z.object({ targetPageId: positiveIdSchema, targetWidgetId: positiveIdSchema }).strict().optional(),
  anotherResponse: z.boolean().optional()
}).strict();

const chartAppearancePatchSchema=z.object({
        orientation:z.enum(["h","v"]).nullable().optional(),
        invertYAxis:z.boolean().nullable().optional(),logYAxis:z.boolean().nullable().optional(),
        stacked:z.boolean().nullable().optional(),lineMarkers:z.boolean().nullable().optional(),
        lineConnectGaps:z.boolean().nullable().optional(),showTotal:z.boolean().nullable().optional(),
        donutHoleSize:z.number().finite().min(0).max(0.99).nullable().optional(),
        textSize:z.number().finite().min(1).max(96).nullable().optional()
      }).strict().refine(value=>Object.values(value).some(item=>item!==undefined),"Supply a chart appearance key.").meta({id:"GiaChartAppearancePatch"});

const chartConfigSchema=z.object({
        xColumnId:publicStableIdSchema,
        seriesColumnIds:z.array(publicStableIdSchema).max(MAX_CHART_SERIES),
        splitColumnId:publicStableIdSchema.optional(),
        labelColumnId:publicStableIdSchema.optional()
      }).strict().refine(config=>{
        const ids=[config.xColumnId,...config.seriesColumnIds,...(config.splitColumnId!==undefined?[config.splitColumnId]:[]),
          ...(config.labelColumnId!==undefined?[config.labelColumnId]:[])];
        return new Set(ids).size===ids.length;
      },"Chart role columns must be distinct.").meta({id:"GiaChartConfig"});

function widgetUpdateSchema() {
  return z
    .object({
      title: z.string().optional(),
      description: z.string().optional(),
      chartType: z.enum(GRIST_CHART_TYPES).optional(),
      chartConfig:chartConfigSchema.optional(),
      expectedChartConfig:chartConfigSchema.optional(),
      chartAppearance:chartAppearancePatchSchema.optional(),
      expectedChartAppearance:chartAppearancePatchSchema.optional(),
      sort: widgetSortSchema.nullable().optional(),
      expectedSort: widgetSortSchema.nullable().optional(),
      selectBy: z
        .object({
          sourceWidgetId: positiveIdSchema,
          sourceColumnId: columnIdSchema.optional(),
          targetColumnId: columnIdSchema.optional(),
          trustedSourceKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).optional()
        })
        .strict()
        .nullable()
        .optional(),
      customWidgetSettings: customWidgetSettingsUpdateSchema.optional(),
      calendarConfig: calendarConfigSchema.optional(),
      expectedCalendarConfig: calendarConfigSchema.optional(),
      gridOptions: gridOptionsUpdateSchema.optional(),
      visibleFields: widgetVisibleFieldsSchema.optional(),
      expectedVisibleFieldOrder: z.array(publicStableIdSchema).max(MAX_WIDGET_VISIBLE_FIELDS).optional(),
      cardLayout: cardLayoutUpdateSchema.optional(),
      expectedCardLayout: cardLayoutUpdateSchema.optional(),
      filters: widgetFilterUpdateSchema.optional(),
      expectedFilters: widgetFilterUpdateSchema.optional()
    })
    .strict()
    .refine(
      (value) =>
        value.title !== undefined ||
        value.description !== undefined ||
        value.chartType !== undefined ||
        value.chartConfig !== undefined ||
        value.chartAppearance !== undefined ||
        value.sort !== undefined ||
        value.selectBy !== undefined ||
        value.customWidgetSettings !== undefined ||
        value.calendarConfig !== undefined ||
        value.gridOptions !== undefined ||
        value.visibleFields !== undefined ||
        value.cardLayout !== undefined ||
        value.filters !== undefined,
      "At least one widget field must be supplied."
    )
    .refine(
      (value) =>
        !(value.visibleFields !== undefined && value.cardLayout !== undefined),
      "visibleFields and cardLayout must be updated in separate calls."
    ).refine(value=>{
      const key=value.chartConfig!==undefined?"chartConfig":value.chartAppearance!==undefined?"chartAppearance":undefined;
      return !key||Object.entries(value).every(([name,field])=>name===key||
        (key==="chartAppearance"&&name==="expectedChartAppearance")||
        (key==="chartConfig"&&name==="expectedChartConfig")||field===undefined);
    },"Chart roles and appearance must be separate bounded intentions.")
    .refine(value=>value.expectedChartConfig===undefined||value.chartConfig!==undefined,
      "Expected chart roles require a desired chart configuration.")
    .refine(value=>value.expectedChartAppearance===undefined||(value.chartAppearance!==undefined&&
      samePresentationPatchKeys(value.chartAppearance,value.expectedChartAppearance)),
      "Expected chart appearance must select the same fields as the desired patch.")
    .refine(value=>value.expectedCardLayout===undefined||(value.cardLayout!==undefined&&
      Object.entries(value).every(([key,field])=>key==="cardLayout"||key==="expectedCardLayout"||field===undefined)),
      "Expected Card layout requires a standalone desired Card layout.")
    .refine(value=>value.expectedCalendarConfig===undefined||(value.calendarConfig!==undefined&&
      Object.entries(value).every(([key,field])=>key==="calendarConfig"||key==="expectedCalendarConfig"||field===undefined)&&
      [...Object.values(value.calendarConfig),...Object.values(value.expectedCalendarConfig)].every(id=>id===undefined||PUBLIC_FORMULA_COLUMN_ID.test(id))),
      "Expected calendar mapping requires a standalone calendarConfig update with public stable column IDs.")
    .refine(value=>value.expectedSort===undefined||(value.sort!==undefined&&
      Object.entries(value).every(([key,field])=>key==="sort"||key==="expectedSort"||field===undefined)&&
      [...(value.sort??[]),...(value.expectedSort??[])].every(item=>PUBLIC_FORMULA_COLUMN_ID.test(item.columnId))),
      "Expected saved sort requires a standalone sort update with public stable column IDs.")
    .refine(value=>value.expectedFilters===undefined||(value.filters!==undefined&&
      Object.entries(value).every(([key,field])=>key==="filters"||key==="expectedFilters"||field===undefined)&&
      validGuardedFilterTargets(value.filters,value.expectedFilters)),
      "Expected saved filters require a standalone patch on the same distinct public columns with explicit pinning.")
    .refine(value=>value.expectedVisibleFieldOrder===undefined||(value.visibleFields!==undefined&&
      Object.entries(value).every(([key,field])=>key==="visibleFields"||key==="expectedVisibleFieldOrder"||field===undefined)&&
      validGuardedFieldOrder(value.visibleFields,value.expectedVisibleFieldOrder)),
      "Expected grid field order requires a standalone complete public field permutation without widths.")
    .refine(value=>(value.gridOptions?.frozenColumnIds===undefined&&value.gridOptions?.rowHeight===undefined)||
      Object.entries(value).every(([key,field])=>key==="gridOptions"||field===undefined),
      "Frozen columns and row height require a standalone gridOptions update.");
}

function normalizeWidgetUpdate(
  update: z.infer<ReturnType<typeof widgetUpdateSchema>>
): PageWidgetUpdateInput {
  return {
    ...(update.title !== undefined ? { title: update.title } : {}),
    ...(update.description !== undefined
      ? { description: update.description }
      : {}),
    ...(update.chartType !== undefined ? { chartType: update.chartType } : {}),
    ...(update.chartConfig !== undefined ? { chartConfig: update.chartConfig } : {}),
    ...(update.expectedChartConfig !== undefined ? {expectedChartConfig:update.expectedChartConfig} : {}),
    ...(update.chartAppearance !== undefined ? { chartAppearance: update.chartAppearance } : {}),
    ...(update.expectedChartAppearance !== undefined ? {expectedChartAppearance:update.expectedChartAppearance} : {}),
    ...(update.sort !== undefined ? { sort: update.sort } : {}),
    ...(update.expectedSort !== undefined ? { expectedSort: update.expectedSort } : {}),
    ...(update.selectBy !== undefined ? { selectBy: update.selectBy } : {}),
    ...(update.customWidgetSettings !== undefined
      ? {
          customWidgetSettings: {
            ...(update.customWidgetSettings.access !== undefined
              ? { access: update.customWidgetSettings.access }
              : {}),
            ...(update.customWidgetSettings.confirmDataAccess === true
              ? { confirmDataAccess: true as const }
              : {}),
            ...(update.customWidgetSettings.columnsMapping !== undefined
              ? {
                  columnsMapping:
                    update.customWidgetSettings.columnsMapping
                }
              : {}),
            ...(update.customWidgetSettings.optionsPatch !== undefined
              ? { optionsPatch: update.customWidgetSettings.optionsPatch }
              : {}),
            ...(update.customWidgetSettings.resetWidgetOptions === true
              ? { resetWidgetOptions: true as const }
              : {})
          }
        }
      : {}),
    ...(update.calendarConfig !== undefined
      ? {
          calendarConfig: {
            titleColumnId: update.calendarConfig.titleColumnId,
            startDateColumnId: update.calendarConfig.startDateColumnId,
            ...(update.calendarConfig.endDateColumnId !== undefined
              ? { endDateColumnId: update.calendarConfig.endDateColumnId }
              : {}),
            ...(update.calendarConfig.allDayColumnId !== undefined
              ? { allDayColumnId: update.calendarConfig.allDayColumnId }
              : {}),
            ...(update.calendarConfig.typeColumnId !== undefined
              ? { typeColumnId: update.calendarConfig.typeColumnId }
              : {})
          }
        }
      : {}),
    ...(update.expectedCalendarConfig!==undefined?{expectedCalendarConfig:update.expectedCalendarConfig}:{}),
    ...(update.gridOptions !== undefined
      ? {
          gridOptions: {
            ...(update.gridOptions.verticalGridlines !== undefined
              ? { verticalGridlines: update.gridOptions.verticalGridlines }
              : {}),
            ...(update.gridOptions.horizontalGridlines !== undefined
              ? { horizontalGridlines: update.gridOptions.horizontalGridlines }
              : {}),
            ...(update.gridOptions.zebraStripes !== undefined
              ? { zebraStripes: update.gridOptions.zebraStripes }
              : {}),
            ...(update.gridOptions.rowNumbers !== undefined
              ? { rowNumbers: update.gridOptions.rowNumbers }
              : {}),
            ...(update.gridOptions.rowHeight !== undefined ? {rowHeight:update.gridOptions.rowHeight} : {}),
            ...(update.gridOptions.expectedRowHeight !== undefined ? {expectedRowHeight:update.gridOptions.expectedRowHeight} : {}),
            ...(update.gridOptions.frozenColumnIds !== undefined
              ? { frozenColumnIds: update.gridOptions.frozenColumnIds }
              : {}),
            ...(update.gridOptions.expectedFrozenColumnIds !== undefined
              ? { expectedFrozenColumnIds: update.gridOptions.expectedFrozenColumnIds }
              : {})
          }
        }
      : {}),
    ...(update.visibleFields !== undefined
      ? {
          visibleFields: update.visibleFields.map((field) => ({
            columnId: field.columnId,
            ...(field.width !== undefined ? { width: field.width } : {})
          }))
        }
      : {}),
    ...(update.expectedVisibleFieldOrder !== undefined ? {expectedVisibleFieldOrder:update.expectedVisibleFieldOrder} : {}),
    ...(update.cardLayout !== undefined
      ? { cardLayout: update.cardLayout }
      : {}),
    ...(update.expectedCardLayout!==undefined?{expectedCardLayout:update.expectedCardLayout}:{}),
    ...(update.filters !== undefined ? {filters:normalizeFilterUpdates(update.filters)} : {}),
    ...(update.expectedFilters !== undefined ? {expectedFilters:normalizeFilterUpdates(update.expectedFilters)} : {})
  };
}

function normalizeFilterUpdates(filters:z.infer<typeof widgetFilterUpdateSchema>):WidgetFilterUpdateInput[] {
  return filters.map((filter) => {
  if (filter.mode === "remove") {
    return { columnId: filter.columnId, mode: "remove" as const };
  }
  if (filter.mode === "range") {
    return {
      columnId: filter.columnId,
      mode: "range" as const,
      ...(filter.min !== undefined ? { min: filter.min } : {}),
      ...(filter.max !== undefined ? { max: filter.max } : {}),
      ...(filter.pinned !== undefined ? { pinned: filter.pinned } : {})
    };
  }
  return {
    columnId: filter.columnId,
    mode: filter.mode,
    values: [...filter.values],
    ...(filter.pinned !== undefined ? { pinned: filter.pinned } : {})
  };
  });
}

// Select one existing public request branch, never reconstruct a parallel validator.
function actionInputSchema(schema: z.ZodType, action: string | null) {
  const branches = schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion
    ? schema.options : [schema];
  const matches: z.ZodObject[] = [];
  for (const branch of branches) {
    if (!(branch instanceof z.ZodObject)) continue;
    const discriminator = branch.shape.action;
    if (action === null ? !discriminator || discriminator.safeParse(undefined).success :
      discriminator instanceof z.ZodLiteral && discriminator.safeParse(action).success) {
      matches.push(branch);
    }
  }
  if (matches.length !== 1) throw new Error("Unknown or ambiguous action for selected tool.");
  return z.toJSONSchema(matches[0]!, { io: "input" });
}

/** Preserve legacy common choice call arity while forwarding explicit preview. */
function choicePresentationArgs<T>(input:{widgetId?:number|undefined;preview?:true|undefined;expected?:T|undefined}):
  [widgetId?:number|undefined,options?:{preview?:boolean;expected?:T|undefined}] {
  return input.preview===true||input.expected!==undefined?[input.widgetId,{
    ...(input.preview===true?{preview:true}:{}),...(input.expected!==undefined?{expected:input.expected}:{})}]:
    input.widgetId===undefined?[]:[input.widgetId];
}

export function registerLeanTools(
  server: McpServer,
  grist: AuthorizedGristService,
  limits: LeanToolSettings
): void {
  // Per-registration references to the exact schemas already passed to the SDK.
  // No Grist state, credentials or separate action schema is retained here.
  const inputSchemas = new Map<string, z.ZodType>();
  function rememberSchema<T extends z.ZodType>(name: string, schema: T): T {
    inputSchemas.set(name, schema);
    return schema;
  }
  const newRecordSchema = z.object({
    fields: dictionarySchema(z.unknown())
  }).strict();
  const updateRecordSchema = z.object({
    id: positiveIdSchema,
    fields: dictionarySchema(z.unknown())
  }).strict();
  const reconcileListSchema=z.array(z.string().min(1).max(MAX_RECONCILIATION_LIST_LABEL_LENGTH))
    .min(1).max(MAX_RECONCILIATION_LIST_LABELS+1)
    .refine(value=>value[0]==="L"&&new Set(value.slice(1)).size===value.length-1,
      "Use native L tag and distinct labels.");
  const reconcileReferenceId=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
  const reconcileReferenceTable=z.string().regex(PUBLIC_FORMULA_COLUMN_ID);
  const reconcileRefSchema=z.tuple([z.literal("R"),reconcileReferenceTable,reconcileReferenceId]);
  const reconcileRefListSchema=z.tuple([z.literal("r"),reconcileReferenceTable,
    z.array(reconcileReferenceId.min(1)).max(MAX_RECONCILIATION_REFERENCE_IDS)
      .refine(ids=>new Set(ids).size===ids.length,"Reference IDs must be unique.")]);
  const reconcileSeconds=z.number().min(MIN_RECONCILIATION_SECONDS).lt(MAX_RECONCILIATION_SECONDS)
    .refine(value=>!Object.is(value,-0),"Use canonical epoch seconds.");
  const reconcileDateSchema=z.tuple([z.literal("d"),reconcileSeconds]);
  const reconcileDateTimeSchema=z.tuple([z.literal("D"),reconcileSeconds,
    z.string().max(MAX_RECONCILIATION_TIMEZONE_LENGTH).regex(RECONCILIATION_TIMEZONE)]);
  const nativeExpectationsSchema=z.array(z.object({
    recordId:positiveIdSchema,columnId:publicStableIdSchema,
    expected:z.union([z.string().max(4096),z.number().refine(value=>!Object.is(value,-0)),z.boolean(),z.null(),
      reconcileListSchema,reconcileDateSchema,reconcileDateTimeSchema,reconcileRefSchema,reconcileRefListSchema])
  }).strict()).min(1).max(64);
  const reconcileFieldsSchema=dictionarySchema(z.union([z.string().max(4096),z.number(),z.boolean(),reconcileListSchema,reconcileRefSchema,reconcileRefListSchema,reconcileDateSchema,reconcileDateTimeSchema,z.null()]),1)
    .refine(fields=>Object.keys(fields).length>=1&&Object.keys(fields).length<=MAX_RECONCILIATION_COLUMNS&&
      Object.keys(fields).every(key=>PUBLIC_FORMULA_COLUMN_ID.test(key)),"Use 1–32 public supported fields.");
  const reconcileRowSchema=z.object({
    recordId:positiveIdSchema,expected:reconcileFieldsSchema,fields:reconcileFieldsSchema
  }).strict();
  const matchingReconcileFields=(input:z.infer<typeof reconcileRowSchema>)=>
    Object.keys(input.expected).length===Object.keys(input.fields).length&&
    Object.keys(input.fields).every(key=>Object.hasOwn(input.expected,key));
  const columnSpecSchema = z.object({
    id: columnIdSchema,
    fields: columnCreationFieldsSchema.optional()
  }).strict();
  const columnUpdateSchema = z.object({
    id: columnIdSchema,
    fields: columnMutationFieldsSchema
  }).strict();
  const tableSpecSchema = z.object({
    id: tableIdSchema,
    columns: boundedArray(columnSpecSchema, limits.maxSchemaItems)
  }).strict();
  const seedColumnType = z.union([
    z.enum(["Any", "Text", "Numeric", "Int", "Bool", "Date", "Attachments", "Choice", "ChoiceList"]),
    z.enum(["DateTime:UTC", "DateTime:Europe/Paris"]),
    z.string().regex(/^(?:Ref|RefList):[A-Za-z][A-Za-z0-9_]*$/)
  ]);
  const seedFormula = z.string().min(1).max(4096)
    .refine(value => value.trim().length > 0 && !value.includes("\0"),
      "Nonempty Grist formula without null characters required.");
  const formulaReplacementFields = {
    formulaKind: z.enum(["calculated", "trigger"]).optional(),
    formula: z.string().min(1).max(4096)
      .refine(v => Boolean(v.trim()) && !v.includes(String.fromCharCode(0)), "Nonempty bounded Grist formula."),
    recalculation: triggerRecalculationSchema.optional(),
    expected:z.object({
      formula:z.string().max(4096).refine(v=>!v.includes("\0")),
      recalculation:triggerRecalculationSchema.optional()
    }).strict().optional()
  };
  const validFormulaGuard=(input:{columnId:string;recalculation?:unknown;expected?:{recalculation?:unknown}|undefined})=>
    input.expected===undefined||PUBLIC_FORMULA_COLUMN_ID.test(input.columnId)&&
      (input.expected.recalculation!==undefined)===(input.recalculation!==undefined);
  const tableSeedSchema=z.object({
    id:tableIdSchema,
    columns:boundedArray(z.object({
      id:columnIdSchema,
      fields:z.object({type:seedColumnType,isFormula:z.literal(false).optional()}).strict()
    }).strict(),limits.maxSchemaItems)
  }).strict();
  const tableUpdateSchema = z.object({
    id: tableIdSchema,
    fields: tableMutationFieldsSchema
  }).strict();
  const documentNameSchema = z.string().trim().min(1).max(200);
  const documentUpdateSchema = z
    .object({
      name: documentNameSchema.optional(),
      type: z.enum(["normal", "template", "tutorial"]).optional(),
      timezone: z.enum(DOCUMENT_TIMEZONE_CHOICES).optional(),
      locale: z.enum(DOCUMENT_LOCALE_CHOICES).optional()
    })
    .strict()
    .refine(
      (value) => value.timezone !== undefined || value.locale !== undefined
        ? value.name === undefined && value.type === undefined &&
          !(value.timezone !== undefined && value.locale !== undefined)
        : value.name !== undefined || value.type !== undefined,
      "Supply locale or timezone separately, or name/type metadata."
    );

  server.registerTool(
    "grist_discover",
    {
      ...getLeanToolMetadata("grist_discover"),
      inputSchema: rememberSchema("grist_discover", z.discriminatedUnion("action", [
        z.object({ action: z.literal("workspaces") }).strict(),
        z.object({ action: z.literal("documents") }).strict(),
        z
          .object({
            action: z.literal("tables"),
            documentId: documentIdSchema,
            expandColumns: z.boolean().default(false)
          })
          .strict(),
        z
          .object({
            action: z.literal("columns"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            hidden: z.boolean().default(false)
          })
          .strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "workspaces":
            return textResult(await grist.listWorkspaces());
          case "documents":
            return textResult(await grist.listDocuments());
          case "tables":
            return textResult(
              await grist.listTables(input.documentId, {
                expandColumns: input.expandColumns
              })
            );
          case "columns":
            return textResult(
              await grist.listColumns(input.documentId, input.tableId, {
                hidden: input.hidden
              })
            );
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_inspect",
    {
      ...getLeanToolMetadata("grist_inspect"),
      inputSchema: rememberSchema("grist_inspect", z.discriminatedUnion("action", [
        z
          .object({
            action: z.literal("document"),
            documentId: documentIdSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("pages"),
            documentId: documentIdSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("page_widgets"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema
          })
          .strict(),
        z.object({
          action:z.literal("field_presentation_source"),
          documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
          widgetId:positiveIdSchema
        }).strict(),
        z.object({
          action:z.literal("presentation_options"),
          documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
          widgetId:positiveIdSchema.optional()
        }).strict(),
        z.object({
          action:z.literal("appearance_options"),
          documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
          widgetId:positiveIdSchema.optional()
        }).strict(),
        z.object({
          action: z.literal("format_options"),
          documentId: documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
          widgetId:positiveIdSchema.optional()
        }).strict(),
        z.object({
          action: z.literal("choice_options"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          columnId: publicStableIdSchema,
          widgetId: positiveIdSchema.optional()
        }).strict(),
        z.object({
          action:z.literal("column_dependencies"),documentId:documentIdSchema,
          tableId:publicStableIdSchema,columnId:publicStableIdSchema
        }).strict(),
        z.object({
          action:z.literal("column_dependency_set"),documentId:documentIdSchema,
          targets:z.array(z.object({tableId:publicStableIdSchema,columnId:publicStableIdSchema}).strict())
            .min(2).max(8).refine(targets=>new Set(targets.map(({tableId,columnId})=>JSON.stringify([tableId,columnId]))).size===targets.length,
              "Column targets must be distinct.")
        }).strict(),
        z.object({
          action:z.literal("reference_relation"),documentId:documentIdSchema,
          tableId:publicStableIdSchema,columnId:publicStableIdSchema,
          pairs:nativeRecordPairsSchema.optional()
        }).strict(),
        z.object({
          action:z.literal("reference_relation_set"),documentId:documentIdSchema,
          tableId:publicStableIdSchema,targetTableId:publicStableIdSchema,
          columnIds:z.array(publicStableIdSchema).min(2).max(8)
            .refine(ids=>new Set(ids).size===ids.length,"Reference columns must be distinct."),
          pairs:nativeRecordPairsSchema.optional()
        }).strict().refine(input=>input.tableId!==input.targetTableId,"Endpoint tables must be distinct."),
        z.object({
          action:z.literal("summary_group"),documentId:documentIdSchema,
          tableId:publicStableIdSchema,pairs:nativeRecordPairsSchema.optional()
        }).strict(),
        z.object({
          action: z.literal("column_formula"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          columnId: publicStableIdSchema,
          includeDependencies: z.boolean().optional(),
          recordIds: z.array(positiveIdSchema).min(1).max(8)
            .refine(ids=>new Set(ids).size===ids.length,"Record IDs must be distinct.").optional()
        }).strict(),
        z.object({
          action: z.literal("column_formulas"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          columnIds: z.array(publicStableIdSchema).min(1).max(8)
            .refine(ids=>new Set(ids).size===ids.length,"Column IDs must be distinct."),
          includeDependencies: z.boolean().optional(),
          recordIds: z.array(positiveIdSchema).min(1).max(8)
            .refine(ids=>new Set(ids).size===ids.length,"Record IDs must be distinct.").optional(),
          expectations:nativeExpectationsSchema.optional()
        }).strict().refine(input=>input.expectations===undefined||
          validCalculationExpectations(input.expectations,input.recordIds,input.columnIds),
          "Provide distinct supported expectations for explicitly selected record and column IDs."),
        z
          .object({
            action: z.literal("style_rules"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema.optional(),
            widgetId: positiveIdSchema.optional(),
            includeDependencies: z.boolean().optional(),
            recordIds: z.array(positiveIdSchema).min(1).max(8)
              .refine(ids=>new Set(ids).size===ids.length,"Record IDs must be distinct.").optional()
          })
          .strict(),
        z.object({
          action:z.literal("style_rule_set"),documentId:documentIdSchema,tableId:publicStableIdSchema,
          targets:z.array(z.object({columnId:publicStableIdSchema.optional(),widgetId:positiveIdSchema.optional()}).strict())
            .min(2).max(8).refine(validStyleInspectionTargets,"Provide distinct public style owners."),
          includeDependencies:z.boolean().optional(),
          recordIds:z.array(positiveIdSchema).min(1).max(8)
            .refine(ids=>new Set(ids).size===ids.length,"Record IDs must be distinct.").optional()
        }).strict(),
        z
          .object({
            action: z.literal("access_rules"),
            documentId: documentIdSchema,
            schemaImpact: accessRuleSchemaIdentity.optional(),
            policyCoverage: accessPolicyCoverageSchema.optional()
          })
          .strict(),
        z.object({action:z.literal("access_rule_checks"),documentId:documentIdSchema,
          checks:accessRuleChecksSchema}).strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "document":
            return textResult(await grist.inspectDocument(input.documentId));
          case "pages":
            return textResult(await grist.getPages(input.documentId));
          case "page_widgets":
            return textResult(
              await grist.getPageWidgets(input.documentId, input.pageId)
            );
          case "field_presentation_source":
            return textResult(await grist.inspectFieldPresentationSource(input.documentId,input.tableId,input.columnId,input.widgetId));
          case "presentation_options":
            return textResult(await grist.inspectPresentationOptions(input.documentId,input.tableId,input.columnId,input.widgetId));
          case "appearance_options":
            return textResult(await grist.inspectAppearanceOptions(input.documentId,input.tableId,input.columnId,input.widgetId));
          case "format_options":
            return textResult(await grist.inspectFormatOptions(input.documentId,input.tableId,input.columnId,input.widgetId));
          case "choice_options":
            return textResult(await grist.inspectChoiceOptions(input.documentId,input.tableId,input.columnId,...(input.widgetId===undefined?[]:[input.widgetId]) as []|[number]));
          case "summary_group":
            return textResult(await grist.inspectSummaryGroup(input.documentId,input.tableId,...(input.pairs===undefined?[]:[input.pairs]) as []|[NonNullable<typeof input.pairs>]));
          case "column_dependencies":
            return textResult(await grist.inspectColumnDependencies(input.documentId,input.tableId,input.columnId));
          case "column_dependency_set":
            return textResult(await grist.inspectColumnDependencySet(input.documentId,input.targets));
          case "reference_relation":
            return textResult(await grist.inspectReferenceRelation(input.documentId,input.tableId,input.columnId,...(input.pairs===undefined?[]:[input.pairs]) as []|[NonNullable<typeof input.pairs>]));
          case "reference_relation_set":
            return textResult(await grist.inspectReferenceRelationSet(input.documentId,input.tableId,input.targetTableId,input.columnIds,input.pairs));
          case "column_formula":
            return textResult(await grist.inspectColumnFormula(
              input.documentId, input.tableId, input.columnId, input.includeDependencies, input.recordIds
            ));
          case "column_formulas":
            return textResult(await grist.inspectColumnFormulas(
              input.documentId, input.tableId, input.columnIds, input.includeDependencies, input.recordIds,
              ...(input.expectations===undefined?[]:[input.expectations]) as []|[NonNullable<typeof input.expectations>]
            ));
          case "style_rules":
            return textResult(await grist.inspectStyleRules(
              input.documentId, input.tableId, input.columnId, input.widgetId, input.includeDependencies, input.recordIds
            ));
          case "style_rule_set":
            return textResult(await grist.inspectStyleRuleSet(input.documentId,input.tableId,input.targets,input.includeDependencies,input.recordIds));
          case "access_rule_checks":
            return textResult(await grist.inspectAccessRuleChecks(input.documentId,input.checks));
          case "access_rules":
            return textResult(await grist.inspectAccessRules(
              input.documentId, input.schemaImpact, input.policyCoverage
            ));
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_query",
    {
      ...getLeanToolMetadata("grist_query"),
      inputSchema: rememberSchema("grist_query", z.union([z.object({
          action: z.literal("observe_record_access"),
          documentId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
          tableId: tableIdSchema,
          recordId: positiveIdSchema,
          controlRecordId: positiveIdSchema.optional(),
          columnId: z.string().regex(/^(?!_grist_|gristHelper_|id$)[A-Za-z_][A-Za-z0-9_]{0,127}$/).optional()
        }).strict(),
        z.object({
          action: z.literal("observe_records_access"),
          documentId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
          tableId: tableIdSchema,
          recordIds: z.array(positiveIdSchema).min(1).max(16)
            .refine(ids => new Set(ids).size === ids.length),
          columnIds: z.array(z.string().regex(/^(?!_grist_|gristHelper_|id$)[A-Za-z_][A-Za-z0-9_]{0,127}$/)).max(16)
            .refine(ids => new Set(ids).size === ids.length),
          expectations:nativeExpectationsSchema.optional()
        }).strict().refine(input=>input.expectations===undefined||
          validCalculationExpectations(input.expectations,input.recordIds,input.columnIds),
          "Provide distinct supported expectations for explicitly selected record and column IDs."),
        z.object({
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          filter: dictionarySchema(z.array(z.unknown())).optional(),
          sort: z.string().min(1).optional(),
          limit: boundedPositiveInt(
            limits.maxReadRecords,
            limits.maxReadRecords > 0
              ? Math.min(50, limits.maxReadRecords)
              : 50
          ),
          hidden: z.boolean().optional(),
          cellFormat: z.enum(["normal", "typed"]).optional(),
          columnIds:z.array(publicStableIdSchema).max(32)
            .refine(ids=>new Set(ids).size===ids.length,"Projection column IDs must be unique.").optional()
        })
        .strict().refine(input=>input.columnIds===undefined||input.hidden!==true,
          "Record projection cannot request hidden columns.")]))
    },
    async (input) => {
      try {
        if ("action" in input) {
          if (input.action === "observe_records_access") {
            return textResult(await grist.observeRecordsAccess(input.documentId, input.tableId, input.recordIds, input.columnIds,
              ...(input.expectations===undefined?[]:[input.expectations]) as []|[NonNullable<typeof input.expectations>]));
          }
          return textResult(await grist.observeRecordAccess(input.documentId, input.tableId, input.recordId, input.columnId, input.controlRecordId));
        }
        const { documentId, tableId, filter, sort, limit, hidden, cellFormat, columnIds } = input;
        return textResult(
          await grist.queryRecords(documentId, tableId, {
            ...(filter ? { filter } : {}),
            ...(sort ? { sort } : {}),
            limit,
            ...(hidden !== undefined ? { hidden } : {}),
            ...(cellFormat ? { cellFormat } : {}),
            ...(columnIds!==undefined?{columnIds}:{})
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_add_records",
    {
      ...getLeanToolMetadata("grist_add_records"),
      inputSchema: rememberSchema("grist_add_records", z.union([
        z.object({
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          records: boundedArray(newRecordSchema, limits.maxWriteRecords)
        }).strict(),
        z.object({
          action: z.literal("ensure_record"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          ...seedKeyShape,
          preview:z.literal(true).optional(),
          record: newRecordSchema
        }).strict().refine(oneSeedKey,"Select exactly one keyColumnId or keyColumnIds."),
        z.object({
          action: z.literal("ensure_records"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          ...seedKeyShape,
          preview:z.literal(true).optional(),
          records: z.array(newRecordSchema).min(2)
            .max(limits.maxWriteRecords > 0 ? Math.min(16, limits.maxWriteRecords) : 16)
        }).strict().refine(oneSeedKey,"Select exactly one keyColumnId or keyColumnIds.")
      ]))
    },
    async (input) => {
      try {
        if ("action" in input) {
          if (input.action === "ensure_records") {
            return textResult(await grist.ensureRecords(
              input.documentId, input.tableId, input.keyColumnIds??input.keyColumnId!, input.records,
              {preview:input.preview===true}
            ));
          }
          return textResult(await grist.ensureRecord(
            input.documentId, input.tableId, input.keyColumnIds??input.keyColumnId!, input.record,
            {preview:input.preview===true}
          ));
        }
        return textResult(await grist.createRecords(
          input.documentId, input.tableId, input.records
        ));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_change_records",
    {
      ...getLeanToolMetadata("grist_change_records"),
      inputSchema: rememberSchema("grist_change_records", z.discriminatedUnion("action", [
        z
          .object({
            action: z.literal("update"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            records: boundedArray(updateRecordSchema, limits.maxWriteRecords)
          })
          .strict(),
        reconcileRowSchema.extend({
          action:z.literal("reconcile_record"),documentId:documentIdSchema,tableId:publicStableIdSchema,
          requireNativeMatch:z.literal(true).optional(),preview:z.literal(true).optional()
        }).refine(matchingReconcileFields,"Expected and desired field sets must match.")
          .refine(input=>!input.requireNativeMatch||nativeMatchSupported(input.expected,input.fields),
            "Native conditional matching requires 1–8 selected supported scalar or ordinary Ref fields."),
        z.object({
          action:z.literal("reconcile_records"),documentId:documentIdSchema,tableId:publicStableIdSchema,
          requireNativeMatch:z.literal(true).optional(),preview:z.literal(true).optional(),
          records:z.array(reconcileRowSchema.refine(matchingReconcileFields,"Expected and desired field sets must match."))
            .min(2).max(limits.maxWriteRecords>0?Math.min(16,limits.maxWriteRecords):16)
            .refine(rows=>new Set(rows.map(row=>row.recordId)).size===rows.length,"Record IDs must be unique.")
            .refine(rows=>new Set(rows.flatMap(row=>Object.keys(row.fields))).size<=MAX_RECONCILIATION_COLUMNS,
              "Use at most 32 distinct columns across the request.")
        }).strict().refine(input=>!input.requireNativeMatch||input.records.every(row=>nativeMatchSupported(row.expected,row.fields)),
          "Native conditional matching requires 1–8 selected supported scalar or ordinary Ref fields per row."),
        z.object({
          action:z.literal("delete_verified_records"),documentId:documentIdSchema,tableId:publicStableIdSchema,
          preview:z.literal(true).optional(),
          records:z.array(z.object({recordId:positiveIdSchema,expected:reconcileFieldsSchema}).strict())
            .min(1).max(limits.maxWriteRecords>0?Math.min(16,limits.maxWriteRecords):16)
            .refine(rows=>new Set(rows.map(row=>row.recordId)).size===rows.length,"Record IDs must be unique.")
            .refine(rows=>new Set(rows.flatMap(row=>Object.keys(row.expected))).size<=MAX_RECONCILIATION_COLUMNS,
              "Use at most 32 distinct columns across the request.")
        }).strict(),
        z
          .object({
            action: z.literal("delete"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            recordIds: boundedArray(
              positiveIdSchema,
              limits.maxWriteRecords
            ).refine(
              (ids) => new Set(ids).size === ids.length,
              "Record IDs must be unique."
            )
          })
          .strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "update":
            return textResult(
              await grist.updateRecords(
                input.documentId,
                input.tableId,
                input.records
              )
            );
          case "reconcile_record":
            return textResult(await grist.reconcileRecord(input.documentId,input.tableId,input.recordId,input.expected,input.fields,{
              requireNativeMatch:input.requireNativeMatch===true,preview:input.preview===true
            }));
          case "reconcile_records":
            return textResult(await grist.reconcileRecords(input.documentId,input.tableId,input.records,{
              requireNativeMatch:input.requireNativeMatch===true,preview:input.preview===true
            }));
          case "delete_verified_records":
            return textResult(await grist.deleteVerifiedRecords(input.documentId,input.tableId,input.records,
              {preview:input.preview===true}));
          case "delete":
            return textResult(
              await grist.deleteRecords(
                input.documentId,
                input.tableId,
                input.recordIds
              )
            );
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_add_structure",
    {
      ...getLeanToolMetadata("grist_add_structure"),
      inputSchema: rememberSchema("grist_add_structure", z.discriminatedUnion("action", [
        z
          .object({
            action: z.literal("create_document"),
            workspaceId: positiveIdSchema,
            name: documentNameSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("copy_document_as_template"),
            sourceDocumentId: documentIdSchema,
            workspaceId: positiveIdSchema,
            name: documentNameSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("copy_document"),
            sourceDocumentId: documentIdSchema,
            workspaceId: positiveIdSchema,
            name: documentNameSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("create_tables"),
            documentId: documentIdSchema,
            tables: boundedArray(tableSpecSchema, limits.maxSchemaItems)
          })
          .strict(),
        z
          .object({
            action: z.literal("ensure_tables"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            tables: boundedArray(tableSeedSchema,limits.maxSchemaItems)
          }).strict(),
        z
          .object({
            action: z.literal("ensure_columns"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columns: boundedArray(z.object({
              id: columnIdSchema,
              fields: z.union([
                z.object({type: seedColumnType}).strict(),
                z.object({
                  type: seedColumnType,
                  isFormula: z.literal(false)
                }).strict(),
                z.object({
                  type: seedColumnType,
                  isFormula: z.literal(true),
                  formula: seedFormula
                }).strict(),
                z.object({
                  type: seedColumnType.refine(isTriggerColumnType,"Supported trigger formula type required."),
                  isFormula: z.literal(false),
                  formula: seedFormula,
                  recalculateOnColumnId: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,99}$/).optional(),
                  recalculation: triggerRecalculationSchema.optional()
                }).strict().refine(fields=>fields.recalculateOnColumnId===undefined||fields.recalculation===undefined,
                  "Choose one trigger dependency syntax.")
              ])
            }).strict().refine(column=> {
              const fields = column.fields;
              return !("recalculation" in fields && fields.recalculation!==undefined) ||
                (PUBLIC_FORMULA_COLUMN_ID.test(column.id)&&!fields.recalculation.dependencyColumnIds.includes(column.id));
            },"Creation requires existing dependencies distinct from the target."),limits.maxSchemaItems)
          }).strict(),
        z.object({
            action: z.literal("create_columns"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columns: z.union([boundedArray(columnSpecSchema, limits.maxSchemaItems),
              boundedArray(configuredColumnSchema, limits.maxSchemaItems)])
          })
          .strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "create_document":
            return textResult(
              await grist.createDocument(input.workspaceId, input.name)
            );
          case "copy_document_as_template":
            return textResult(
              await grist.copyDocumentAsTemplate(
                input.sourceDocumentId,
                input.workspaceId,
                input.name
              )
            );
          case "copy_document":
            return textResult(
              await grist.copyDocument(
                input.sourceDocumentId,
                input.workspaceId,
                input.name
              )
            );
          case "create_tables":
            return textResult(
              await grist.createTables(input.documentId, input.tables)
            );
          case "ensure_tables":
            return textResult(await grist.ensureTables(input.documentId,input.tables,{preview:input.preview===true}));
          case "ensure_columns":
            return textResult(await grist.ensureColumns(
              input.documentId,input.tableId,input.columns,{preview:input.preview===true}
            ));
          case "create_columns":
            return textResult(
              await grist.createColumns(
                input.documentId,
                input.tableId,
                input.columns
              )
            );
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_change_structure",
    {
      ...getLeanToolMetadata("grist_change_structure"),
      inputSchema: rememberSchema("grist_change_structure", z.discriminatedUnion("action", [
        z
          .object({
            action: z.literal("update_document"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            update: documentUpdateSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("update_tables"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            tables: boundedArray(tableUpdateSchema, limits.maxSchemaItems)
          })
          .strict(),
        z
          .object({
            action: z.literal("delete_table"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            preview:z.literal(true).optional()
          })
          .strict(),
        z
          .object({
            action: z.literal("update_columns"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columns: boundedArray(columnUpdateSchema, limits.maxSchemaItems)
          })
          .strict(),
        z.object({
            action:z.literal("ensure_reverse_reference"),documentId:documentIdSchema,
            tableId:publicStableIdSchema,columnId:publicStableIdSchema,
            targetTableId:publicStableIdSchema,confirmBidirectional:z.literal(true)
          }).strict(),
        z
          .object({
            action: z.literal("replace_column_formula"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            ...formulaReplacementFields,
            preview:z.literal(true).optional()
          }).strict().refine(input=>input.preview!==true||PUBLIC_FORMULA_COLUMN_ID.test(input.columnId),
            "Formula preview requires a public source column ID.").refine(validFormulaGuard,
            "Expected formula and policy must match the requested fields on a public column.").refine(input => input.recalculation === undefined ||
            (input.formulaKind === "trigger" && PUBLIC_FORMULA_COLUMN_ID.test(input.columnId)),
            "A recalculation policy requires an explicit ordinary trigger column."),
        z.object({
          action:z.literal("replace_column_formulas"),
          documentId:documentIdSchema,tableId:tableIdSchema,
          replacements:z.array(z.object({columnId:publicStableIdSchema,...formulaReplacementFields})
            .strict().refine(input=>input.recalculation===undefined||input.formulaKind==="trigger")
            .refine(validFormulaGuard))
            .min(2).max(limits.maxSchemaItems>0?Math.min(8,limits.maxSchemaItems):8)
            .refine(entries=>new Set(entries.map(entry=>entry.columnId)).size===entries.length,
              "Formula targets must be distinct."),
          preview:z.literal(true).optional()
        }).strict(),
        z.object({
            action:z.literal("set_field_presentation_source"),
            documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
            widgetId:positiveIdSchema,preview:z.literal(true).optional(),
            change:z.discriminatedUnion("source",[
              z.object({source:z.literal("field"),confirmExcludeInheritedRules:z.literal(true).optional()}).strict(),
              z.object({source:z.literal("column"),confirmDiscardLocal:z.literal(true)}).strict()
            ])
          }).strict(),
        z.object({
            action:z.literal("patch_appearance_options"),
            documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
            widgetId:positiveIdSchema.optional(),
            preview:z.literal(true).optional(),
            update:appearanceUpdateSchema,expected:appearanceUpdateSchema.optional()
          }).strict().refine(input=>input.expected===undefined||samePresentationPatchKeys(input.update,input.expected),
            "Expected patch must select the same fields."),
        z.object({
            action:z.literal("patch_format_options"),
            documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
            widgetId:positiveIdSchema.optional(),
            preview:z.literal(true).optional(),
            update:formatUpdateSchema,expected:formatUpdateSchema.optional()
          }).strict().refine(input=>input.expected===undefined||samePresentationPatchKeys(input.update,input.expected),
            "Expected patch must select the same fields."),
        z.object({
          action:z.literal("patch_presentation_options"),
          documentId:documentIdSchema,tableId:tableIdSchema,columnId:publicStableIdSchema,
          widgetId:positiveIdSchema.optional(),preview:z.literal(true).optional(),
          format:formatUpdateSchema,appearance:appearanceUpdateSchema,
          expected:z.object({format:formatUpdateSchema,appearance:appearanceUpdateSchema}).strict().optional()
        }).strict().refine(input=>input.expected===undefined||
          (samePresentationPatchKeys(input.format,input.expected.format)&&samePresentationPatchKeys(input.appearance,input.expected.appearance)),
          "Expected patches must select the same fields."),
        z.object({
            action: z.literal("remove_choice_option"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: publicStableIdSchema,
            widgetId: positiveIdSchema.optional(),
            preview:z.literal(true).optional(),
            label: z.string().min(1).max(120).refine(value => value.trim() === value &&
              !/[\u0000-\u001f\u007f]/.test(value), "Plain bounded label only."),
            confirmRemoveChoice: z.literal(true)
          }).strict(),
        z.object({
            action: z.literal("append_choice_options"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            widgetId: positiveIdSchema.optional(),
            preview:z.literal(true).optional(),
            values: z.array(z.string().min(1).max(120)
              .refine(value => value.trim() === value &&
                !/[\u0000-\u001f\u007f]/.test(value), "Plain bounded labels only."))
              .min(1).max(64)
              .refine(values => new Set(values).size === values.length, "Choice labels must be unique.")
          }).strict(),
        z
          .object({
            action: z.literal("reorder_choice_options"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            widgetId: positiveIdSchema.optional(),
            preview:z.literal(true).optional(),
            orderedLabels:choiceOrderSchema,expected:choiceOrderSchema.optional()
          }).strict(),
        z
          .object({
            action: z.literal("set_choice_colors"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            widgetId: positiveIdSchema.optional(),
            preview:z.literal(true).optional(),
            label: z.string().min(1).max(120),
            colors:choiceColorsSchema,expected:choiceColorsSchema.optional()
          }).strict().refine(input=>input.expected===undefined||samePresentationPatchKeys(input.colors,input.expected),
            "Expected choice colors must select the same fields."),
        z
          .object({
            action: z.literal("update_dropdown_condition"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            condition: dropdownConditionSchema.nullable(),
            expected:dropdownConditionSchema.nullable().optional(),
            preview:z.literal(true).optional()
          })
          .strict().refine(input=>(input.preview!==true&&input.expected===undefined)||PUBLIC_FORMULA_COLUMN_ID.test(input.columnId),
            "Dropdown preview or expectation requires a public column ID."),
        z.object({
          action:z.literal("patch_style_rules"),documentId:documentIdSchema,tableId:tableIdSchema,
          columnId:columnIdSchema.optional(),widgetId:positiveIdSchema.optional(),patch:stylePatchSchema,
          preview:z.literal(true).optional(),expected:nativeStylePatchAttributes.optional()
        }).strict().refine(input=>input.preview!==true||input.columnId===undefined||PUBLIC_FORMULA_COLUMN_ID.test(input.columnId),
          "Style preview requires a public column ID.")
          .refine(input=>input.expected===undefined||(input.patch.kind==="update"&&
            PUBLIC_FORMULA_COLUMN_ID.test(input.tableId)&&
            (input.columnId===undefined||PUBLIC_FORMULA_COLUMN_ID.test(input.columnId))&&
            samePresentationPatchKeys(input.patch.style,input.expected)),
            "Style expectation requires an attribute update with the same selected keys and public target IDs."),
        z
          .object({
            action: z.literal("style_rules"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            conditionFormula: z.string().min(1).max(4096),
            style: conditionalStyleSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("replace_style_formula"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            previousFormula: z.string().min(1).max(4096),
            conditionFormula: z.string().min(1).max(4096)
          })
          .strict(),
        z
          .object({
            action: z.literal("append_style_rule"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            conditionFormula: z.string().min(1).max(4096),
            style: conditionalStyleSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("append_row_style_rule"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            conditionFormula: z.string().min(1).max(4096),
            style: conditionalStyleSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("reorder_column_style_rules"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            orderedFormulas: z.array(z.string().min(1).max(4096)).min(2).max(8)
              .refine(value => new Set(value).size === value.length,
                "Column-style formulas must be unique.")
          })
          .strict(),
        z.object({
          action: z.literal("remove_column_style_rule"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          columnId: columnIdSchema,
          conditionFormula: z.string().min(1).max(4096),
          confirmRemoveRule: z.literal(true)
        }).strict(),
        z.object({
          action: z.literal("remove_row_style_rule"),
          documentId: documentIdSchema,
          tableId: tableIdSchema,
          conditionFormula: z.string().min(1).max(4096),
          confirmRemoveRule: z.literal(true)
        }).strict(),
        z
          .object({
            action: z.literal("reorder_row_style_rules"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            orderedFormulas: z.array(z.string().min(1).max(4096)).min(2).max(8)
              .refine(value => new Set(value).size === value.length,
                "Row-style formulas must be unique.")
          })
          .strict(),
        z
          .object({
            action: z.literal("update_row_style_rule"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            conditionFormula: z.string().min(1).max(4096),
            style: conditionalStyleSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("replace_row_style_formula"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            previousFormula: z.string().min(1).max(4096),
            conditionFormula: z.string().min(1).max(4096)
          })
          .strict(),
        z
          .object({
            action: z.literal("change_document_user_role"),
            documentId: documentIdSchema,
            email: z.string().min(6).max(280),
            expectedRole: z.enum(["viewers", "editors"]),
            role: z.enum(["viewers", "editors"]),
            confirmRoleChange: z.literal(true)
          })
          .strict(),
        z
          .object({
            action: z.literal("revoke_document_user"),
            documentId: documentIdSchema,
            email: z.string().min(6).max(280),
            expectedRole: z.enum(["viewers", "editors"]),
            confirmRevocation: z.literal(true)
          })
          .strict(),
        z
          .object({
            action: z.literal("update_form_column_options"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnId: columnIdSchema,
            preview:z.literal(true).optional(),
            update:formOptionsUpdateSchema,expected:formOptionsUpdateSchema.optional()
          })
          .strict().refine(input=>input.expected===undefined||samePresentationPatchKeys(input.update,input.expected),
            "Expected Form patch must select the same fields."),
        z
          .object({
            action: z.literal("rename_column"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            oldColumnId: columnIdSchema,
            newColumnId: columnIdSchema,
            preview:z.literal(true).optional()
          })
          .strict().refine(input=>input.preview!==true||PUBLIC_FORMULA_COLUMN_ID.test(input.oldColumnId),
            "Schema preview requires a public source column ID."),
        z
          .object({
            action: z.literal("delete_columns"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            columnIds: boundedArray(
              columnIdSchema,
              limits.maxSchemaItems
            ).refine(
              (ids) => new Set(ids).size === ids.length,
              "Column IDs must be unique."
            ),
            preview:z.literal(true).optional()
          })
          .strict().refine(input=>input.preview!==true||input.columnIds.every(id=>PUBLIC_FORMULA_COLUMN_ID.test(id)),
            "Schema preview requires public source column IDs."),
        z
          .object({
            action: z.literal("ensure_owner_schema_guard"),
            documentId: documentIdSchema,
            confirmSchemaRestriction: z.literal(true)
          })
          .strict(),
        z
          .object({
            action: z.literal("grant_document_user"),
            documentId: documentIdSchema,
            email: z.string().max(254),
            role: z.enum(["viewers", "editors"])
          })
          .strict(),
        z.object({
          action: z.literal("retarget_access_rule_columns"),
          preview: z.literal(true).optional(),
          documentId: documentIdSchema,
          target: accessRuleTargetSchema.extend({columnIds: accessRuleTargetSchema.shape.columnIds.unwrap()}),
          expectedRules: z.array(accessRuleSchema).min(1).max(MAX_ACCESS_RULES_PER_GROUP),
          newColumnIds: accessRuleTargetSchema.shape.columnIds.unwrap()
        }).strict(),
        z.object({
          action: z.literal("patch_access_rule_permissions"),
          preview: z.literal(true).optional(),
          documentId: documentIdSchema,
          target: accessRuleTargetSchema,
          expected: accessRuleSchema,
          permissions: accessRuleSchema.shape.permissions
        }).strict(),
        z.object({
          action: z.literal("patch_access_rule_condition"),
          preview: z.literal(true).optional(),
          documentId: documentIdSchema,
          target: accessRuleTargetSchema,
          expected: accessRuleSchema,
          condition: accessRuleConditionSchema
        }).strict(),
        z.object({
          action: z.literal("insert_access_rule_before"),
          preview: z.literal(true).optional(),
          documentId: documentIdSchema,
          target: accessRuleTargetSchema,
          expected: accessRuleSchema,
          rule: accessRuleSchema
        }).strict(),
        z.object({
          action: z.literal("remove_access_rule"),
          preview: z.literal(true).optional(),
          documentId: documentIdSchema,
          target: accessRuleTargetSchema,
          expected: accessRuleSchema
        }).strict(),
        z.object({
          action: z.literal("swap_access_rule_order"),
          preview: z.literal(true).optional(),
          documentId: documentIdSchema,
          target: accessRuleTargetSchema,
          expected: accessRuleSchema,
          swapWith: accessRuleSchema
        }).strict(),
        z
          .object({
            action: z.literal("access_rule_group"),
          preview: z.literal(true).optional(),
            documentId: documentIdSchema,
            mode: z.enum(["create", "ensure", "replace", "delete"]),
            target: z.union([accessRuleTargetSchema, accessUserAttributeTargetSchema]),
            rules: z.array(accessRuleSchema).min(1).max(MAX_ACCESS_RULES_PER_GROUP).optional(),
            definition: accessUserAttributeDefinitionSchema.optional()
          })
          .strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "update_document":
            return textResult(
              await grist.updateDocument(input.documentId, {
                ...(input.update.name !== undefined
                  ? { name: input.update.name }
                  : {}),
                ...(input.update.type !== undefined
                  ? { type: input.update.type }
                  : {}),
                ...(input.update.timezone !== undefined
                  ? { timezone: input.update.timezone }
                  : {}),
                ...(input.update.locale !== undefined
                  ? { locale: input.update.locale }
                  : {})
              },...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}])
            );
          case "update_tables":
            return textResult(
              await grist.updateTables(input.documentId, input.tables,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}])
            );
          case "delete_table":
            return textResult(
              await grist.deleteTable(input.documentId, input.tableId,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}])
            );
          case "update_columns":
            return textResult(
              await grist.updateColumns(
                input.documentId,
                input.tableId,
                input.columns,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
              )
            );
          case "ensure_reverse_reference":
            return textResult(await grist.ensureReverseReference(input.documentId,input.tableId,input.columnId,input.targetTableId,input.confirmBidirectional));
          case "replace_column_formula":
            return textResult(await grist.replaceColumnFormula(
              input.documentId, input.tableId, input.columnId, input.formula, input.formulaKind, input.recalculation,
              ...(input.preview===true||input.expected!==undefined?[{
                ...(input.preview===true?{preview:true}:{}),
                ...(input.expected===undefined?{}:{expected:input.expected})
              }]:[]) as []|[NonNullable<Parameters<typeof grist.replaceColumnFormula>[6]>]
            ));
          case "replace_column_formulas":
            return textResult(await grist.replaceColumnFormulas(
              input.documentId,input.tableId,input.replacements,
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]));
          case "set_field_presentation_source":
            return textResult(await grist.setFieldPresentationSource(input.documentId,input.tableId,input.columnId,input.widgetId,input.change,
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]));
          case "patch_appearance_options":
            return textResult(await grist.patchAppearanceOptions(input.documentId,input.tableId,input.columnId,input.update,input.widgetId,
              ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])));
          case "patch_presentation_options":
            return textResult(await grist.patchPresentationOptions(input.documentId,input.tableId,input.columnId,input.format,input.appearance,input.widgetId,
              ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])));
          case "patch_format_options":
            return textResult(await grist.patchFormatOptions(input.documentId,input.tableId,input.columnId,input.update,input.widgetId,
              ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])));
          case "remove_choice_option":
            return textResult(await grist.removeChoiceOption(
              input.documentId,input.tableId,input.columnId,input.label,input.confirmRemoveChoice, ...choicePresentationArgs(input)
            ));
          case "append_choice_options":
            return textResult(await grist.appendChoiceOptions(
              input.documentId, input.tableId, input.columnId, input.values, ...choicePresentationArgs(input)
            ));
          case "reorder_choice_options":
            return textResult(await grist.reorderChoiceOptions(
              input.documentId, input.tableId, input.columnId, input.orderedLabels, ...choicePresentationArgs(input)
            ));
          case "set_choice_colors":
            return textResult(await grist.setChoiceColors(
              input.documentId, input.tableId, input.columnId, input.label, input.colors, ...choicePresentationArgs(input)
            ));
          case "update_dropdown_condition":
            return textResult(await grist.updateDropdownCondition(
              input.documentId, input.tableId, input.columnId, input.condition,
              ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])
            ));
          case "patch_style_rules":
            return textResult(await grist.patchStyleRules(input.documentId,{
              tableId:input.tableId,columnId:input.columnId,widgetId:input.widgetId
            },input.patch,...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
              ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])));
          case "style_rules":
            return textResult(await grist.changeColumnStyleRule(
              input.documentId, input.tableId, input.columnId, {
                conditionFormula: input.conditionFormula, style: input.style
              }
            ));
          case "replace_style_formula":
            return textResult(await grist.replaceColumnStyleFormula(
              input.documentId, input.tableId, input.columnId,
              input.previousFormula, input.conditionFormula
            ));
          case "append_style_rule":
            return textResult(await grist.appendColumnStyleRule(
              input.documentId, input.tableId, input.columnId, {
                conditionFormula: input.conditionFormula, style: input.style
              }
            ));
          case "append_row_style_rule":
            return textResult(await grist.appendRowStyleRule(
              input.documentId, input.tableId, {
                conditionFormula: input.conditionFormula, style: input.style
              }
            ));
          case "reorder_column_style_rules":
            return textResult(await grist.reorderColumnStyleRules(
              input.documentId, input.tableId, input.columnId, input.orderedFormulas
            ));
          case "remove_column_style_rule":
            return textResult(await grist.removeColumnStyleRule(
              input.documentId, input.tableId, input.columnId,
              input.conditionFormula, input.confirmRemoveRule
            ));
          case "remove_row_style_rule":
            return textResult(await grist.removeRowStyleRule(
              input.documentId, input.tableId, input.conditionFormula, input.confirmRemoveRule
            ));
          case "reorder_row_style_rules":
            return textResult(await grist.reorderRowStyleRules(
              input.documentId, input.tableId, input.orderedFormulas
            ));
          case "update_row_style_rule":
            return textResult(await grist.updateRowStyleRule(
              input.documentId, input.tableId, {
                conditionFormula: input.conditionFormula, style: input.style
              }
            ));
          case "replace_row_style_formula":
            return textResult(await grist.replaceRowStyleFormula(
              input.documentId, input.tableId,
              input.previousFormula, input.conditionFormula
            ));
          case "update_form_column_options":
            return textResult(await grist.updateFormColumnOptions(
              input.documentId, input.tableId, input.columnId, input.update,
              ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])
            ));
          case "rename_column":
            return textResult(
              await grist.renameColumn(
                input.documentId,
                input.tableId,
                input.oldColumnId,
                input.newColumnId,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
              )
            );
          case "delete_columns":
            return textResult(
              await grist.deleteColumns(
                input.documentId,
                input.tableId,
                input.columnIds,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
              )
            );
          case "ensure_owner_schema_guard":
            return textResult(await grist.ensureOwnerSchemaGuard(
              input.documentId, input.confirmSchemaRestriction
            ));
          case "change_document_user_role":
            return textResult(await grist.changeDocumentUserRole(
              input.documentId, input.email, input.expectedRole, input.role, input.confirmRoleChange
            ));
          case "revoke_document_user":
            return textResult(await grist.revokeDocumentUser(
              input.documentId, input.email, input.expectedRole, input.confirmRevocation
            ));
          case "grant_document_user":
            return textResult(await grist.grantDocumentUser(
              input.documentId, input.email, input.role
            ));
          case "retarget_access_rule_columns":
            return textResult(await grist.retargetAccessRuleColumns(
              input.documentId, input.target, input.expectedRules, input.newColumnIds,
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "patch_access_rule_permissions":
            return textResult(await grist.patchAccessRule(
              input.documentId, input.target, input.expected, {permissions: input.permissions},
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "patch_access_rule_condition":
            return textResult(await grist.patchAccessRule(
              input.documentId, input.target, input.expected, {condition: input.condition},
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "insert_access_rule_before":
            return textResult(await grist.patchAccessRule(
              input.documentId, input.target, input.expected, {insertBefore: input.rule},
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "remove_access_rule":
            return textResult(await grist.patchAccessRule(
              input.documentId, input.target, input.expected, {remove: true},
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "swap_access_rule_order":
            return textResult(await grist.patchAccessRule(
              input.documentId, input.target, input.expected, {swapWith: input.swapWith},
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "access_rule_group":
            return textResult(
              await grist.changeAccessRuleGroup(
                input.documentId,
                input.target,
                input.mode,
                input.rules,
                input.definition,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
              )
            );
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_add_ui",
    {
      ...getLeanToolMetadata("grist_add_ui"),
      inputSchema: rememberSchema("grist_add_ui", z.discriminatedUnion("action", [
        z
          .object({
            action: z.literal("create_page"),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            name: z.string().trim().min(1)
          })
          .strict(),
        z
          .object({
            action: z.literal("ensure_page"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            tableId: tableIdSchema,
            name: z.string().trim().min(1).max(128)
          })
          .strict(),
        z
          .object({
            action: z.literal("add_widget"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            tableId: tableIdSchema,
            type: z.enum(NATIVE_WIDGET_TYPES),
            groupByColumnIds: groupByColumnIdsSchema.optional()
          })
          .strict(),
        z.object({
          action: z.literal("ensure_widget"),
          preview:z.literal(true).optional(),
          documentId: documentIdSchema,
          pageId: positiveIdSchema,
          tableId: tableIdSchema,
          type: z.enum(NATIVE_WIDGET_TYPES),
          groupByColumnIds: groupByColumnIdsSchema.optional()
        }).strict(),
        z.object({
          action: z.literal("add_widgets"),
          documentId: documentIdSchema,
          pageId: positiveIdSchema,
          widgets: z.array(z.object({
            tableId: tableIdSchema,
            type: z.enum(NATIVE_WIDGET_TYPES)
          }).strict()).min(2).max(8)
        }).strict(),
        z.object({
          action: z.literal("ensure_widgets"),
          preview:z.literal(true).optional(),
          documentId: documentIdSchema,
          pageId: positiveIdSchema,
          widgets: z.array(z.object({
            tableId: tableIdSchema,
            type: z.enum(NATIVE_WIDGET_TYPES)
          }).strict()).min(2).max(8)
        }).strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "create_page":
            return textResult(
              await grist.createPage(
                input.documentId,
                input.tableId,
                input.name
              )
            );
          case "ensure_page":
            return textResult(await grist.ensurePage(
              input.documentId, input.tableId, input.name,{preview:input.preview===true}
            ));
          case "add_widget":
            return textResult(
              await grist.addPageWidget(
                input.documentId,
                input.pageId,
                input.tableId,
                input.type,
                input.groupByColumnIds
              )
            );
          case "ensure_widget":
            return textResult(await grist.ensurePageWidget(
              input.documentId, input.pageId, input.tableId, input.type, input.groupByColumnIds,{preview:input.preview===true}
            ));
          case "add_widgets":
            return textResult(await grist.addPageWidgets(
              input.documentId, input.pageId, input.widgets
            ));
          case "ensure_widgets":
            return textResult(await grist.ensurePageWidgets(
              input.documentId, input.pageId, input.widgets,{preview:input.preview===true}
            ));
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_change_ui",
    {
      ...getLeanToolMetadata("grist_change_ui"),
      inputSchema: rememberSchema("grist_change_ui", z.discriminatedUnion("action", [
        z
          .object({
            action: z.literal("rename_page"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            name: z.string().trim().min(1)
          })
          .strict(),
        z
          .object({
            action: z.literal("delete_page"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("reorder_pages"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            pageIds:pageOrderSchema,expected:pageOrderSchema.optional()
          })
          .strict(),
        z.object({
          action: z.literal("nest_page"),
          preview:z.literal(true).optional(),
          documentId: documentIdSchema,
          pageId: positiveIdSchema,
          parentPageId: positiveIdSchema
        }).strict(),
        z.object({
          action: z.literal("unnest_page"),
          preview:z.literal(true).optional(),
          documentId: documentIdSchema,
          pageId: positiveIdSchema
        }).strict(),
        z
          .object({
            action: z.literal("delete_widget"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema
          })
          .strict(),
        z
          .object({
            action: z.literal("update_layout"),
            preview:z.literal(true).optional(),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            layout: pageLayoutUpdateSchema,
            expected: pageLayoutUpdateSchema.optional()
          })
          .strict(),
        z
          .object({
            action: z.literal("update_form_layout"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema,
            layout: formLayoutUpdateSchema,
            preview:z.literal(true).optional()
          })
          .strict(),
        z
          .object({
            action: z.literal("publish_form"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema,
            confirmPublic: z.literal(true)
          })
          .strict(),
        z
          .object({
            action: z.literal("unpublish_form"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema,
            confirmUnpublish: z.literal(true)
          })
          .strict(),
        z
          .object({
            action: z.literal("update_form_field_options"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema,
            columnId: columnIdSchema,
            preview:z.literal(true).optional(),
            update:formOptionsUpdateSchema,expected:formOptionsUpdateSchema.optional()
          })
          .strict().refine(input=>input.expected===undefined||samePresentationPatchKeys(input.update,input.expected),
            "Expected Form patch must select the same fields."),
        z
          .object({
            action: z.literal("install_trusted_widget"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema,
            trustedKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
            confirmExternalWidget: z.literal(true)
          })
          .strict(),
        z.object({
          action: z.literal("update_trusted_widget_revision"),
          documentId: documentIdSchema,
          pageId: positiveIdSchema,
          widgetId: positiveIdSchema,
          previousTrustedKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
          trustedKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
          confirmExternalWidget: z.literal(true)
        }).strict(),
        z.object({
          action: z.literal("configure_trusted_widget_references"),
          documentId: documentIdSchema,
          pageId: positiveIdSchema,
          widgetId: positiveIdSchema,
          trustedKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
          confirmExternalWidget: z.literal(true),
          tables: dictionarySchema(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,99}$/), 1)
            .refine(value => Object.keys(value).length <= 12),
          columns: dictionarySchema(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,99}$/), 1)
            .refine(value => Object.keys(value).length <= 24)
        }).strict(),
        z
          .object({
            action: z.literal("update_widget"),
            documentId: documentIdSchema,
            pageId: positiveIdSchema,
            widgetId: positiveIdSchema,
            preview: z.literal(true).optional(),
            update: widgetUpdateSchema()
          })
          .strict()
      ]))
    },
    async (input) => {
      try {
        switch (input.action) {
          case "rename_page":
            return textResult(
              await grist.renamePage(
                input.documentId,
                input.pageId,
                input.name,
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
              )
            );
          case "delete_page":
            return textResult(
              await grist.deletePage(input.documentId, input.pageId)
            );
          case "reorder_pages":
            return textResult(
              await grist.reorderPages(input.documentId,input.pageIds,
                ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                  ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[]))
            );
          case "nest_page":
            return textResult(await grist.nestPage(
              input.documentId, input.pageId, input.parentPageId, ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "unnest_page":
            return textResult(await grist.unnestPage(
              input.documentId, input.pageId, ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "delete_widget":
            return textResult(
              await grist.deletePageWidget(
                input.documentId,
                input.pageId,
                input.widgetId
              )
            );
          case "update_layout":
            return textResult(
              await grist.updatePageLayout(
                input.documentId,
                input.pageId,
                input.layout,
                ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                  ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])
              )
            );
          case "update_form_layout":
            return textResult(await grist.updateFormLayout(
              input.documentId, input.pageId, input.widgetId, input.layout,
              ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
            ));
          case "publish_form":
            return textResult(await grist.publishForm(
              input.documentId, input.pageId, input.widgetId, input.confirmPublic
            ));
          case "unpublish_form":
            return textResult(await grist.unpublishForm(
              input.documentId, input.pageId, input.widgetId, input.confirmUnpublish
            ));
          case "update_form_field_options":
            return textResult(await grist.updateFormFieldOptions(
              input.documentId, input.pageId, input.widgetId,
              input.columnId, input.update,
              ...(input.preview===true||input.expected!==undefined?[{...(input.preview===true?{preview:true}:{}),
                ...(input.expected!==undefined?{expected:input.expected}:{})}] as const:[])
            ));
          case "install_trusted_widget":
            return textResult(await grist.installTrustedWidget(
              input.documentId, input.pageId, input.widgetId,
              input.trustedKey, input.confirmExternalWidget
            ));
          case "update_trusted_widget_revision":
            return textResult(await grist.updateTrustedWidgetRevision(
              input.documentId, input.pageId, input.widgetId,
              input.previousTrustedKey, input.trustedKey, input.confirmExternalWidget
            ));
          case "configure_trusted_widget_references":
            return textResult(await grist.configureTrustedWidgetReferences(
              input.documentId, input.pageId, input.widgetId, input.trustedKey,
              input.confirmExternalWidget, { tables: input.tables, columns: input.columns }
            ));
          case "update_widget":
            return textResult(
              await grist.updatePageWidget(
                input.documentId,
                input.pageId,
                input.widgetId,
                normalizeWidgetUpdate(input.update),
                ...(input.preview===true?[{preview:true}]:[]) as []|[{preview:boolean}]
              )
            );
        }
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    "grist_help",
    {
      ...getLeanToolMetadata("grist_help"),
      inputSchema: rememberSchema("grist_help", z
        .object({
          tools: z.array(z.string().trim().min(1)).max(10).optional(),
          action: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).nullable().optional()
        })
        .strict()
        .refine(input => input.action === undefined || input.tools?.length === 1,
          "Action help requires exactly one tool."))
    },
    async ({ tools, action }) => {
      try {
        if (action !== undefined) {
          const name = tools?.length === 1 ? tools[0] : undefined;
          const schema = name === undefined ? undefined : inputSchemas.get(name);
          if (!name || !schema) throw new Error("Action help requires one known tool.");
          return textResult(leanActionHelp(name, action, actionInputSchema(schema, action)));
        }
        return textResult(leanToolHelp(tools, limits));
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
