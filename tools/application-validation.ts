import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  assertThat,
  callTool,
  containsValue,
  countKeyValue,
  createTestApiKey,
  delay,
  driverRequest,
  gristApi,
  gristStatus,
  inspectPage,
  navigate,
  recordsFrom,
  startBrowser,
  startBridge,
  stopBridge,
  waitForUrl
} from "./grist-harness.js";
import { readOwnerFormShareKey } from "../src/grist/formShareLookup.js";
import type { AccessRuleCondition, AccessRuleTarget, NormalizedAccessRule } from "../src/grist/accessRules.js";
import { openDisposableGrist } from "./authorization-qualification.js";
import {
  OWNER_EMAIL,
  TEACHER_A_EMAIL,
  TEACHER_B_EMAIL,
  type FixtureContext,
  ensureColumn,
  ensurePage,
  mcpColumns,
  mcpPages,
  mcpQuery,
  setupFixtures
} from "./application-fixtures.js";

const qualifyLiveWidgets = process.env.GIA_TEST_LIVE_WIDGETS === "1";
const liveWidgetUrls: Readonly<Record<string, string>> = {
  "structures-map": "https://gristgouv.github.io/gristlabs-widgets/map/index.html",
  "teacher-geocoder": "https://betagouv.github.io/grist-custom-widgets-fr-admin/geocode",
  "teacher-mail": "https://djibian.github.io/grist-widgets/widgets/outlook-mail-compose/",
  "structure-assistant": "https://djibian.github.io/grist-widgets/previews/structure-picker/widgets/structure-picker/",
  "assignment-assistant": "https://djibian.github.io/grist-widgets/previews/internship-supervisor-assignment/widgets/internship-supervisor-assignment/"
};

// The regular preservation run checks Grist metadata using inert entries.
const witnessWidgets: ReadonlyArray<{
  key: string;
  page: string;
  section: string;
  tableId: string;
  direct: boolean;
  reciprocal: boolean;
  access: "read table" | "full";
  columnsMapping: Record<string, string | null>;
  optionsPatch?: Record<string, string[]>;
}> = [
  {key: "structures-map", page: "Consultation structures", section: "carte",
    tableId: "Structures_de_stage", direct: true, reciprocal: true, access: "read table",
    columnsMapping: {Name: "Nom_usuel", Longitude: "Longitude", Latitude: "Latitude",
      Address: "Adresse", Geocode: null, GeocodedAddress: "Adresse"}},
  {key: "teacher-geocoder", page: "Liste des enseignants", section: "geocodeur",
    tableId: "Enseignants", direct: false, reciprocal: false, access: "full",
    columnsMapping: {address: "Adresse", longitude: "Longitude", latitude: "Latitude",
      address_normalisee: "Adresse_normalisee"}},
  {key: "teacher-mail", page: "Liste des enseignants", section: "carte",
    tableId: "Enseignants", direct: true, reciprocal: false, access: "read table",
    columnsMapping: {Recipient: "Email", Subject: "Sujet_Lien_Stages",
      Body: "Corps_Lien_Stages", Link: "Lien_Stages"}},
  {key: "structure-assistant", page: "Assistant structures", section: "assistant",
    tableId: "Structures_de_stage", direct: true, reciprocal: true, access: "full",
    columnsMapping: {Nom: "Nom_usuel", Adresse: "Adresse", SIRET: "Numero_d_immatriculation",
      RaisonSociale: "Raison_sociale", AdresseNormalisee: "Adresse", NomCommercial: "Nom_usuel",
      Longitude: "Longitude", Latitude: "Latitude", CodePostal: null, SIREN: "Numero_d_immatriculation",
      SirenSiret: "Numero_d_immatriculation", Telephone: "Telephone", Courriel: "Courriel", SiteWeb: "Site_web"},
    optionsPatch: {departments: ["44", "49", "85"]}},
  {key: "assignment-assistant", page: "Affectation des stages", section: "assistant",
    tableId: "Classes", direct: true, reciprocal: false, access: "full",
    columnsMapping: {ClassLabel: "Classe", PeriodCount: "Nombre_de_periodes_de_stage"}}
];
const assignmentReferences = {
  tables: {Classe: "Classes", Eleves: "Eleves", Enseignant: "Enseignants",
    Affectation: "Affectation", Stage: "Stages", Structures_de_stage: "Structures_de_stage"},
  columns: {teacherLatitude: "Latitude", teacherLongitude: "Longitude",
    teacherLocationValidated: "Localisation_validee", quotaPeriod: "Periode",
    quotaTarget: "Stage_a_suivre", stagePeriod: "Periode",
    structureLatitude: "Latitude", structureLongitude: "Longitude"}
};
const assignmentOption = {
  key: "internshipSupervisorAssignmentV11", version: 6,
  tableSlots: Object.keys(assignmentReferences.tables),
  columnSlots: {teacherLatitude: "Enseignant", teacherLongitude: "Enseignant",
    teacherLocationValidated: "Enseignant", quotaPeriod: "Affectation", quotaTarget: "Affectation",
    stagePeriod: "Stage", structureLatitude: "Structures_de_stage", structureLongitude: "Structures_de_stage"},
  defaults: {optimization: {geography: {enabled: true, priority: "forte"},
    diversity: {enabled: true, priority: "moyenne"}}}
} as const;
const widgetFixtureUrl = (key: string) => qualifyLiveWidgets
  ? liveWidgetUrls[key]!
  : `https://widgets.invalid/${key}/`;
const widgetFixtureRegistry = JSON.stringify(witnessWidgets.map(spec => ({
  key: spec.key, name: spec.key, widgetId: `@test/${spec.key}`,
  url: widgetFixtureUrl(spec.key),
  ...(qualifyLiveWidgets || spec.direct ? {directUrl: true} : {}),
  ...(spec.reciprocal ? {allowSelectBy: true, allowReciprocalCursor: true} : {}),
  ...(spec.key === "assignment-assistant" ? {referenceOption: assignmentOption} : {})
})));

async function validateExistingGeneric(bridge: string, context: FixtureContext): Promise<void> {
  await ensurePage(bridge, context.genericDocId, "Inventory", "Human Dashboard");

  const evolve = async () => {
    await ensureColumn(bridge, context.genericDocId, "Inventory", "Status", { type: "Text" });
    const current = await mcpQuery(bridge, context.genericDocId, "Inventory");
    if (!containsValue(current, "Reorder")) {
      await callTool(bridge, "grist_change_records", {
        action: "update",
        documentId: context.genericDocId,
        tableId: "Inventory",
        records: [{ id: 1, fields: { Qty: 4, Status: "Reorder" } }]
      });
    }
    await ensurePage(bridge, context.genericDocId, "Inventory", "Reorder");
  };

  await evolve();
  await evolve();

  const columns = await mcpColumns(bridge, context.genericDocId, "Inventory");
  assertThat(countKeyValue(columns, "id", "Status") === 1, "generic_status_not_idempotent");
  const pages = await mcpPages(bridge, context.genericDocId);
  assertThat(containsValue(pages, "Human Dashboard"), "generic_human_page_lost");
  assertThat(countKeyValue(pages, "name", "Reorder") === 1, "generic_reorder_page_not_idempotent");

  const inventory = recordsFrom(await gristApi(
    context.baseUrl,
    context.ownerKey,
    `/api/docs/${encodeURIComponent(context.genericDocId)}/tables/Inventory/records`
  ));
  const adapter = inventory.find((record) => record.id === 2);
  assertThat(adapter?.fields.HumanNote === "leave-me", "generic_unrelated_human_data_changed");
  const cable = inventory.find((record) => record.id === 1);
  assertThat(cable?.fields.Qty === 4 && cable.fields.Status === "Reorder", "generic_target_postcondition_missing");

  const settings = recordsFrom(await gristApi(
    context.baseUrl,
    context.ownerKey,
    `/api/docs/${encodeURIComponent(context.genericDocId)}/tables/HumanSettings/records`
  ));
  assertThat(settings[0]?.fields.Value === "human-config-v1", "generic_unrelated_configuration_changed");
  console.log("existing generic application: PASS");
}

async function assertStageVisibility(
  context: FixtureContext,
  apiKey: string,
  allowedStudent: string,
  deniedStudent: string
): Promise<void> {
  const body = await gristApi(
    context.baseUrl,
    apiKey,
    `/api/docs/${encodeURIComponent(context.stageDocId)}/tables/Stages/records`
  );
  const text = JSON.stringify(body);
  assertThat(text.includes(allowedStudent), `stage_allowed_row_missing:${allowedStudent}`);
  assertThat(!text.includes(deniedStudent), `stage_denied_row_visible:${deniedStudent}`);
}

async function updateStage(
  context: FixtureContext,
  apiKey: string,
  id: number,
  fields: Record<string, unknown>
): Promise<number> {
  return gristStatus(
    context.baseUrl,
    apiKey,
    `/api/docs/${encodeURIComponent(context.stageDocId)}/tables/Stages/records`,
    { method: "PATCH", body: JSON.stringify({ records: [{ id, fields }] }) }
  );
}

async function validateStageTracking(bridge: string, context: FixtureContext): Promise<void> {
  await assertStageVisibility(
    context, context.teacherAKey,
    "Eleve Alpha (synthetique)", "Eleve Beta (synthetique)"
  );
  await assertStageVisibility(
    context, context.teacherBKey,
    "Eleve Beta (synthetique)", "Eleve Alpha (synthetique)"
  );

  const humanEdit = await updateStage(context, context.teacherAKey, 1, {
    Commentaire: "Modification enseignant A a preserver"
  });
  assertThat(humanEdit >= 200 && humanEdit < 300, `stage_authorized_write_failed:${humanEdit}`);
  const forbiddenBefore = await updateStage(context, context.teacherAKey, 2, {
    Commentaire: "forbidden"
  });
  assertThat(forbiddenBefore >= 400, "stage_cross_teacher_write_allowed_before");

  const evolve = async () => {
    await ensureColumn(bridge, context.stageDocId, "Stages", "Date_du_contact", { type: "Date" });
    const current = await mcpQuery(bridge, context.stageDocId, "Stages");
    if (!containsValue(current, 1790553600)) {
      await callTool(bridge, "grist_change_records", {
        action: "update",
        documentId: context.stageDocId,
        tableId: "Stages",
        records: [{ id: 1, fields: { Date_du_contact: 1790553600, Type_contact: "Appel" } }]
      });
    }
    await ensurePage(bridge, context.stageDocId, "Stages", "Suivi enseignant");
  };

  await evolve();
  await evolve();

  const columns = await mcpColumns(bridge, context.stageDocId, "Stages");
  assertThat(countKeyValue(columns, "id", "Date_du_contact") === 1, "stage_contact_date_not_idempotent");
  const pages = await mcpPages(bridge, context.stageDocId);
  assertThat(countKeyValue(pages, "name", "Suivi enseignant") === 1, "stage_page_not_idempotent");

  const ownerRows = recordsFrom(await gristApi(
    context.baseUrl,
    context.ownerKey,
    `/api/docs/${encodeURIComponent(context.stageDocId)}/tables/Stages/records`
  ));
  const alpha = ownerRows.find((record) => record.id === 1);
  const beta = ownerRows.find((record) => record.id === 2);
  assertThat(alpha?.fields.Suivi_par === 1, "stage_assignment_changed");
  assertThat(alpha?.fields.Commentaire === "Modification enseignant A a preserver", "stage_human_trace_changed");
  assertThat(beta?.fields.Suivi_par === 2, "stage_unrelated_assignment_changed");
  assertThat(beta?.fields.Commentaire === "", "stage_unrelated_trace_changed");

  await assertStageVisibility(
    context, context.teacherAKey,
    "Eleve Alpha (synthetique)", "Eleve Beta (synthetique)"
  );
  await assertStageVisibility(
    context, context.teacherBKey,
    "Eleve Beta (synthetique)", "Eleve Alpha (synthetique)"
  );

  const authorizedAfter = await updateStage(context, context.teacherAKey, 1, {
    Commentaire: "Correction enseignant A apres evolution"
  });
  assertThat(authorizedAfter >= 200 && authorizedAfter < 300, `stage_authorized_write_after_failed:${authorizedAfter}`);
  const forbiddenAfter = await updateStage(context, context.teacherAKey, 2, {
    Commentaire: "still-forbidden"
  });
  assertThat(forbiddenAfter >= 400, "stage_cross_teacher_write_allowed_after");
  console.log("synthetic stage-tracking application: PASS");
}

async function validateCcf(bridge: string, context: FixtureContext): Promise<void> {
  await ensurePage(bridge, context.ccfDocId, "Informations", "Mission");
  const evolve = async () => {
    await ensureColumn(bridge, context.ccfDocId, "Reponses", "Statut", { type: "Text" });
    await ensurePage(bridge, context.ccfDocId, "Reponses", "Restitution");
  };
  await evolve();
  await evolve();

  const columns = await mcpColumns(bridge, context.ccfDocId, "Reponses");
  assertThat(countKeyValue(columns, "id", "Statut") === 1, "ccf_status_not_idempotent");
  const pages = await mcpPages(bridge, context.ccfDocId);
  assertThat(containsValue(pages, "Mission"), "ccf_mission_page_lost");
  assertThat(countKeyValue(pages, "name", "Restitution") === 1, "ccf_restitution_not_idempotent");

  const responses = recordsFrom(await gristApi(
    context.baseUrl,
    context.ownerKey,
    `/api/docs/${encodeURIComponent(context.ccfDocId)}/tables/Reponses/records`
  ));
  assertThat(responses.length === 4, "ccf_response_row_count_changed");
  const cadrage = responses.find((record) => record.fields.Rubrique === "Cadrage");
  assertThat(cadrage?.fields.Reponse === "Saisie humaine a preserver", "ccf_human_response_changed");

  const info = recordsFrom(await gristApi(
    context.baseUrl,
    context.ownerKey,
    `/api/docs/${encodeURIComponent(context.ccfDocId)}/tables/Informations/records`
  ));
  assertThat(info[0]?.fields.Contenu === "Donnees pedagogiques synthetiques", "ccf_mission_content_changed");
  console.log("materially different CCF/pedagogy application: PASS");
}


/**
 * #295: construct a representative stage-tracking slice using only Gia writes.
 * The native Grist instance supplies a disposable empty workspace; neither
 * the source .grist document nor private native actions seed this application.
 */
async function configureSyntheticStagePolicy(bridge: string, documentId: string): Promise<void> {
  // Synthetic role policy, not a copy of the production application's ACL.
  const flag = (attributeColumnId: string) => ({
    kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId
  });
  const policies = [
    {
      target: { userAttributeName: "Personnel" },
      definition: { tableId: "Enseignants", lookupColId: "Email",
        source: { kind: "user_property", property: "Email" } }
    },
    {
      target: { tableId: "Stages" },
      rules: [
        { condition: { kind: "user_access", operator: "equals", role: "owner" },
          permissions: { read: "allow", update: "allow" } },
        { condition: { kind: "not", condition: flag("Acces_Stages_Actif") },
          permissions: { read: "deny", update: "deny" } },
        { condition: flag("Acces_Direction"),
          permissions: { read: "allow", update: "unspecified" } },
        { condition: { kind: "all", conditions: [
          flag("Est_PP"),
          { kind: "record_in_user_attribute_ref_list", operator: "in", columnId: "Classe",
            attributeName: "Personnel", attributeColumnId: "Classes_PP" }
        ] }, permissions: { read: "allow", update: "unspecified" } },
        { condition: { kind: "match_user_attribute", operator: "equals", columnId: "Suivi_par",
          attributeName: "Personnel", attributeColumnId: "id" },
          permissions: { read: "allow", update: "allow" } },
        { condition: { kind: "everyone" }, permissions: { read: "deny", update: "deny" } }
      ]
    },
    {
      target: { tableId: "Enseignants" },
      rules: [{ condition: { kind: "user_access", operator: "not_equals", role: "owner" },
        permissions: { read: "unspecified", create: "deny", update: "deny", delete: "deny" } }]
    },
    {
      target: { tableId: "Stages", columnIds: ["Suivi_par"] },
      rules: [{ condition: { kind: "user_access", operator: "not_equals", role: "owner" },
        permissions: { read: "unspecified", update: "deny" } }]
    }
  ];
  const ensurePolicy = (policy: Record<string, unknown>) =>
    callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "ensure", ...policy
    }) as Promise<{ changed: boolean; persistedDefinitionVerified: boolean }>;
  for (const policy of policies) {
    const first = await ensurePolicy(policy);
    const repeat = await ensurePolicy(policy);
    assertThat(first.changed && first.persistedDefinitionVerified &&
      !repeat.changed && repeat.persistedDefinitionVerified, "from_empty_acl_not_reconciled");
  }
}

async function validateFromEmptyStageSkeleton(
  bridge: string, context: FixtureContext
): Promise<void> {
  const created = await callTool(bridge, "grist_add_structure", {
    action: "create_document", workspaceId: context.workspaceId,
    name: "From-empty synthetic stage acceptance"
  }) as { documentId?: string; bootstrap?: string };
  assertThat(typeof created.documentId === "string" && created.bootstrap === "empty",
    "from_empty_document_bootstrap_failed");
  const documentId = created.documentId!;

  const tables = [
    { id: "Classes", columns: [{ id: "Code", fields: { type: "Text" } }] },
    { id: "Enseignants", columns: [{ id: "Cle", fields: { type: "Text" } }] },
    { id: "Structures_de_stage", columns: [
      { id: "Nom", fields: { type: "Text", isFormula: false } }
    ] },
    { id: "Stages", columns: [
      { id: "Code_Stage", fields: { type: "Text" } },
      { id: "Contact_Le", fields: { type: "DateTime:Europe/Paris", isFormula: false } }
    ] }
  ];
  const ensureTables = () => callTool(bridge, "grist_add_structure", {
    action: "ensure_tables", documentId, tables
  });
  await ensureTables();
  await ensureTables();

  const structureStatusSeed = () => callTool(bridge, "grist_add_structure", {
    action: "ensure_columns", documentId, tableId: "Structures_de_stage",
    columns: [{ id: "Statut", fields: { type: "Choice", isFormula: false, formula: "'en attente'" } }]
  }) as Promise<{ changed: boolean; persistedSchemaVerified: boolean }>;
  const initialStatus = await structureStatusSeed();
  const repeatedStatus = await structureStatusSeed();
  assertThat(initialStatus.changed && initialStatus.persistedSchemaVerified &&
    !repeatedStatus.changed && repeatedStatus.persistedSchemaVerified, "from_empty_structure_default_not_reconciled");

  const ensureColumns = (tableId: string,
    columns: { id: string; fields: { type: string; isFormula: false } }[]) =>
    callTool(bridge, "grist_add_structure", {
      action: "ensure_columns", documentId, tableId, columns
    }) as Promise<{ changed: boolean; persistedSchemaVerified: boolean }>;
  const writable = (columns: { id: string; fields: { type: string } }[]) =>
    columns.map(column => ({
      id: column.id, fields: { type: column.fields.type, isFormula: false as const }
    }));
  const stageColumns = [
    { id: "Classe", fields: { type: "Ref:Classes" } },
    { id: "Suivi_par", fields: { type: "Ref:Enseignants" } },
    { id: "Structure", fields: { type: "Ref:Structures_de_stage" } },
    { id: "Commentaire", fields: { type: "Text" } },
    { id: "Justificatifs", fields: { type: "Attachments" } }
  ];
  const classColumns = writable([{ id: "Libelle", fields: { type: "Text" } }]);
  const teacherColumns = writable([
    { id: "Email", fields: { type: "Text" } },
    { id: "Acces_Stages_Actif", fields: { type: "Bool" } },
    { id: "Est_PP", fields: { type: "Bool" } },
    { id: "Acces_Direction", fields: { type: "Bool" } },
    { id: "Classes_PP", fields: { type: "RefList:Classes" } }
  ]);
  const allStageColumns = writable([...stageColumns,
    { id: "Statut", fields: { type: "Choice" } }]);
  for (const [tableId, columns] of [
    ["Classes", classColumns],
    ["Enseignants", teacherColumns],
    ["Stages", allStageColumns]
  ] as const) {
    const first = await ensureColumns(tableId, columns);
    const replay = await ensureColumns(tableId, columns);
    assertThat(first.changed && first.persistedSchemaVerified &&
      !replay.changed && replay.persistedSchemaVerified,
      "from_empty_writable_schema_not_idempotent");
  }

  await callTool(bridge, "grist_change_structure", {
    action: "append_choice_options", documentId, tableId: "Stages",
    columnId: "Statut", values: ["À suivre", "En cours"]
  });
  await callTool(bridge, "grist_change_structure", {
    action: "append_choice_options", documentId, tableId: "Structures_de_stage",
    columnId: "Statut", values: ["validé", "en attente"]
  });
  const setStructureCondition = () => callTool(bridge, "grist_change_structure", {
    action: "update_dropdown_condition", documentId, tableId: "Stages", columnId: "Structure",
    condition: { kind: "choice_field_equals_literal", choiceColumnId: "Statut", value: "validé" }
  }) as Promise<{ changed: boolean; persistedOptionsVerified: boolean }>;
  const condition = await setStructureCondition();
  const conditionReplay = await setStructureCondition();
  assertThat(condition.changed && condition.persistedOptionsVerified &&
    !conditionReplay.changed && conditionReplay.persistedOptionsVerified,
    "from_empty_structure_dropdown_not_reconciled");
  const setStageStyle = () => callTool(bridge, "grist_change_structure", {
    action: "append_row_style_rule", documentId, tableId: "Stages",
    conditionFormula: '$Statut == "À suivre"', style: { fillColor: "#FFF3D4" }
  }) as Promise<{ changed: boolean; persistedStyleVerified: boolean }>;
  const style = await setStageStyle();
  const styleReplay = await setStageStyle();
  assertThat(style.changed && style.persistedStyleVerified &&
    !styleReplay.changed && styleReplay.persistedStyleVerified, "from_empty_stage_style_not_reconciled");

  const ensureRows = async (tableId: string, keyColumnId: string,
    fields: Record<string, unknown>[]) =>
    await callTool(bridge, "grist_add_records", {
      action: "ensure_records", documentId, tableId, keyColumnId,
      records: fields.map(item => ({ fields: item }))
    }) as { recordIds: number[]; changed: boolean };
  const classes = [
    { Code: "A", Libelle: "Classe A synthétique" },
    { Code: "B", Libelle: "Classe B synthétique" }
  ];
  const teachers = [
    { Cle: "T-A", Email: TEACHER_A_EMAIL, Acces_Stages_Actif: true, Est_PP: false, Acces_Direction: false },
    { Cle: "T-B", Email: TEACHER_B_EMAIL, Acces_Stages_Actif: true, Est_PP: false, Acces_Direction: false }
  ];
  const classesFirst = await ensureRows("Classes", "Code", classes);
  const teachersFirst = await ensureRows("Enseignants", "Cle", teachers);
  const structures = await ensureRows("Structures_de_stage", "Nom", [
    { Nom: "Structure fictive A", Statut: "validé" },
    { Nom: "Structure fictive B", Statut: "en attente" }
  ]);
  assertThat(classesFirst.recordIds.length === 2 && teachersFirst.recordIds.length === 2,
    "from_empty_reference_ids_missing");
  const stageRows = [
    { Code_Stage: "S-A", Classe: classesFirst.recordIds[0],
      Suivi_par: teachersFirst.recordIds[0], Structure: structures.recordIds[0],
      Statut: "À suivre", Commentaire: "Test A" },
    { Code_Stage: "S-B", Classe: classesFirst.recordIds[1],
      Suivi_par: teachersFirst.recordIds[1], Statut: "En cours", Commentaire: "Test B" },
    { Code_Stage: "S-C", Classe: classesFirst.recordIds[1],
      Suivi_par: teachersFirst.recordIds[0], Statut: "En cours", Commentaire: "Test C" }
  ];
  const stagesFirst = await ensureRows("Stages", "Code_Stage", stageRows);

  // Qualify creation/restart of a real Grist Python formula on synthetic rows.
  // This is an incremental schema operation, not a private native UserAction.
  const computedSpec = [{
    id: "Stage_Libelle",
    fields: { type: "Text", isFormula: true,
      formula: '$Code_Stage + " | " + $Statut' }
  }];
  const ensureComputed = () => callTool(bridge, "grist_add_structure", {
    action: "ensure_columns", documentId, tableId: "Stages",
    columns: computedSpec
  }) as Promise<{ changed: boolean; persistedSchemaVerified: boolean }>;
  const firstComputed = await ensureComputed();
  const replayComputed = await ensureComputed();
  assertThat(firstComputed.changed && firstComputed.persistedSchemaVerified &&
    !replayComputed.changed && replayComputed.persistedSchemaVerified,
    "from_empty_formula_schema_not_idempotent");


  const ensurePage = () => callTool(bridge, "grist_add_ui", {
    action: "ensure_page", documentId, tableId: "Stages", name: "Suivi synthétique"
  }) as Promise<{ page: { id: number }; changed: boolean }>;
  const firstPage = await ensurePage();
  assertThat(Number.isInteger(firstPage.page?.id) && firstPage.page.id > 0,
    "from_empty_page_id_missing");
  const pageId = firstPage.page.id;
  const ensureWidget = (type: "record" | "form") =>
    callTool(bridge, "grist_add_ui", {
      action: "ensure_widget", documentId, pageId, tableId: "Stages", type
    }) as Promise<{ widget: { id: number }; changed: boolean }>;
  const widgetBatch = [
    { tableId: "Stages", type: "record" as const },
    { tableId: "Stages", type: "form" as const }
  ];
  const ensureWidgets = (widgets: Array<{tableId: string;type: "record"|"form"|"chart"}>) =>
    callTool(bridge, "grist_add_ui", {
      action: "ensure_widgets", documentId, pageId, widgets
    }) as Promise<{ widgets: Array<{id:number;created:boolean}>; changed:boolean;
      persistedWidgetsVerified:boolean }>;
  const initialWidgets = await ensureWidgets(widgetBatch);
  assertThat(initialWidgets.changed && initialWidgets.persistedWidgetsVerified &&
    initialWidgets.widgets.length === 2 &&
    initialWidgets.widgets.every(widget => widget.created && widget.id > 0),
    "from_empty_widget_batch_creation_failed");
  const batchReplay = await ensureWidgets(widgetBatch);
  assertThat(!batchReplay.changed && batchReplay.persistedWidgetsVerified &&
    batchReplay.widgets.every(widget => !widget.created) &&
    JSON.stringify(initialWidgets.widgets.map(widget => widget.id)) ===
      JSON.stringify(batchReplay.widgets.map(widget => widget.id)),
    "from_empty_widget_batch_replay_duplicated_sections");
  const grid = await ensureWidget("record");
  const form = await ensureWidget("form");
  assertThat(!grid.changed && !form.changed &&
    grid.widget.id === initialWidgets.widgets[0]?.id &&
    form.widget.id === initialWidgets.widgets[1]?.id &&
    grid.widget.id !== form.widget.id,
    "from_empty_widget_id_missing");

  await callTool(bridge, "grist_change_ui", {
    action: "update_widget", documentId, pageId, widgetId: form.widget.id,
    update: { visibleFields: [{ columnId: "Code_Stage" },
      { columnId: "Structure" }, { columnId: "Commentaire" }] }
  });
  const layout = {
    children: [
      { type: "paragraph", text: "Suivi du stage : informations synthétiques" },
      { type: "section", children: [
        { type: "field", columnId: "Code_Stage" },
        { type: "field", columnId: "Structure" },
        { type: "field", columnId: "Commentaire" }
      ] },
      { type: "submit" }
    ],
    submitText: "Envoyer", successText: "Réponse reçue"
  };
  await callTool(bridge, "grist_change_ui", {
    action: "update_form_layout", documentId, pageId,
    widgetId: form.widget.id, layout
  });
  await callTool(bridge, "grist_change_structure", {
    action: "update_form_column_options", documentId,
    tableId: "Stages", columnId: "Code_Stage",
    update: { required: true, question: "Référence du stage" }
  });

  const extra = await ensureWidgets([
    ...widgetBatch, { tableId: "Stages", type: "chart" }
  ]);
  assertThat(extra.changed && extra.persistedWidgetsVerified &&
    extra.widgets[0]?.id === grid.widget.id && !extra.widgets[0].created &&
    extra.widgets[1]?.id === form.widget.id && !extra.widgets[1].created &&
    extra.widgets[2]?.created && extra.widgets[2].id > 0,
    "from_empty_widget_partial_batch_not_reconciled");

  const selector = await callTool(bridge, "grist_add_ui", {
    action: "ensure_widget", documentId, pageId, tableId: "Classes", type: "record"
  }) as { widget: { id: number } };
  const selectBy = { sourceWidgetId: selector.widget.id, targetColumnId: "Classe" };
  await callTool(bridge, "grist_change_ui", {
    action: "update_widget", documentId, pageId, widgetId: grid.widget.id, update: { selectBy }
  });
  const pageWidgets = await callTool(bridge, "grist_inspect", { action: "page_widgets", documentId, pageId }) as {
    widgets: Array<{ id: number; selectByNormalized?: typeof selectBy }>;
  };
  const linked = pageWidgets.widgets.find(widget => widget.id === grid.widget.id)?.selectByNormalized;
  assertThat(linked?.sourceWidgetId === selectBy.sourceWidgetId && linked.targetColumnId === "Classe",
    "from_empty_class_stage_link_not_persisted");

  const structurePage = await callTool(bridge, "grist_add_ui", {
    action: "ensure_page", documentId, tableId: "Structures_de_stage", name: "Formulaire structures"
  }) as { page: { id: number } };
  const structureForm = await callTool(bridge, "grist_add_ui", {
    action: "ensure_widget", documentId, pageId: structurePage.page.id,
    tableId: "Structures_de_stage", type: "form"
  }) as { widget: { id: number } };
  await callTool(bridge, "grist_change_ui", {
    action: "update_widget", documentId, pageId: structurePage.page.id, widgetId: structureForm.widget.id,
    update: { visibleFields: [{ columnId: "Nom" }] }
  });
  const setStructureFormLayout = () => callTool(bridge, "grist_change_ui", {
    action: "update_form_layout", documentId, pageId: structurePage.page.id, widgetId: structureForm.widget.id,
    layout: { children: [{ type: "paragraph", text: "Structure de stage" },
      { type: "section", children: [{ type: "field", columnId: "Nom" }] }, { type: "submit" }] }
  }) as Promise<{ changed: boolean; persistedLayoutVerified: boolean }>;
  const structuresLayout = await setStructureFormLayout();
  const structuresLayoutReplay = await setStructureFormLayout();
  assertThat(structuresLayout.changed && structuresLayout.persistedLayoutVerified &&
    !structuresLayoutReplay.changed && structuresLayoutReplay.persistedLayoutVerified,
    "from_empty_structure_form_not_reconciled");
  for (const [formId, expectedColumns] of [
    [form.widget.id, ["Code_Stage", "Structure", "Commentaire"]], [structureForm.widget.id, ["Nom"]]
  ] as const) {
    const preview = await gristApi(context.baseUrl, context.ownerKey,
      `/api/docs/${encodeURIComponent(documentId)}/forms/${formId}`) as {
        formFieldsById: Record<string, { colId: string }>;
      };
    const actualColumns = Object.values(preview.formFieldsById).map(field => field.colId);
    assertThat(actualColumns.length === expectedColumns.length &&
      expectedColumns.every(column => actualColumns.includes(column)), "from_empty_native_form_bindings_wrong");
  }

  const repeatClasses = await ensureRows("Classes", "Code", classes);
  const repeatTeachers = await ensureRows("Enseignants", "Cle", teachers);
  const repeatStages = await ensureRows("Stages", "Code_Stage", stageRows);
  assertThat(!repeatClasses.changed && !repeatTeachers.changed && !repeatStages.changed,
    "from_empty_record_replay_created_duplicates");
  assertThat(JSON.stringify(repeatClasses.recordIds) === JSON.stringify(classesFirst.recordIds) &&
    JSON.stringify(repeatTeachers.recordIds) === JSON.stringify(teachersFirst.recordIds) &&
    JSON.stringify(repeatStages.recordIds) === JSON.stringify(stagesFirst.recordIds),
    "from_empty_replay_lost_stable_record_ids");

  const replayPage = await ensurePage();
  const replayGrid = await ensureWidget("record");
  const replayForm = await ensureWidget("form");
  assertThat(!replayPage.changed && !replayGrid.changed && !replayForm.changed &&
    replayPage.page.id === pageId && replayGrid.widget.id === grid.widget.id &&
    replayForm.widget.id === form.widget.id,
    "from_empty_replay_created_duplicate_ui");
  await callTool(bridge, "grist_change_ui", {
    action: "update_form_layout", documentId, pageId,
    widgetId: form.widget.id, layout
  });

  const stages = recordsFrom(await gristApi(context.baseUrl, context.ownerKey,
    "/api/docs/" + encodeURIComponent(documentId) + "/tables/Stages/records"));
  assertThat(stages.length === 3 &&
    ["S-A", "S-B", "S-C"].every(code => stages.some(row => row.fields.Code_Stage === code)),
    "from_empty_native_stage_data_incomplete");

  const labels = new Map(stages.map(row =>
    [row.fields.Code_Stage, row.fields.Stage_Libelle]));
  assertThat(labels.get("S-A") === "S-A | À suivre" &&
    labels.get("S-B") === "S-B | En cours",
    "from_empty_native_formula_values_incomplete");
  // Changing an existing computed field is separate from creating it.
  const replaceFormula = () => callTool(bridge, "grist_change_structure", {
    action: "replace_column_formula", documentId, tableId: "Stages",
    columnId: "Stage_Libelle", formula: '$Statut + " / " + $Code_Stage'
  }) as Promise<{ changed: boolean; persistedFormulaVerified: boolean }>;
  const changedFormula = await replaceFormula();
  const replayFormula = await replaceFormula();
  assertThat(changedFormula.changed && changedFormula.persistedFormulaVerified &&
    !replayFormula.changed && replayFormula.persistedFormulaVerified,
    "from_empty_formula_replacement_not_idempotent");
  const recalculated = recordsFrom(await gristApi(context.baseUrl, context.ownerKey,
    "/api/docs/" + encodeURIComponent(documentId) + "/tables/Stages/records"));
  const updatedLabels = new Map(recalculated.map(row =>
    [row.fields.Code_Stage, row.fields.Stage_Libelle]));
  assertThat(updatedLabels.get("S-A") === "À suivre / S-A" &&
    updatedLabels.get("S-B") === "En cours / S-B",
    "from_empty_formula_replacement_not_calculated");
  const pageState = await mcpPages(bridge, documentId);
  assertThat(countKeyValue(pageState, "name", "Suivi synthétique") === 1,
    "from_empty_native_page_not_unique");
  console.log("from-empty stage and structure forms, dropdown, row style and linked selector: PASS");

  await configureSyntheticStagePolicy(bridge, documentId);

  const newStageContext = { ...context, stageDocId: documentId };
  await assertStageVisibility(newStageContext, context.teacherAKey, "S-A", "S-B");
  await assertStageVisibility(newStageContext, context.teacherBKey, "S-B", "S-A");
  const ownStageId = stagesFirst.recordIds[0]!;
  const otherStageId = stagesFirst.recordIds[1]!;
  const ownEdit = await updateStage(newStageContext, context.teacherAKey, ownStageId, {
    Commentaire: "Trace synthétique autorisée"
  });
  const otherEdit = await updateStage(newStageContext, context.teacherAKey, otherStageId, {
    Commentaire: "Écriture interdite"
  });
  const reassignment = await updateStage(newStageContext, context.teacherAKey, ownStageId, {
    Suivi_par: teachersFirst.recordIds[1]
  });
  assertThat(ownEdit >= 200 && ownEdit < 300 && otherEdit === 403 && reassignment === 403,
    `from_empty_native_acl_effect_wrong:${ownEdit}:${otherEdit}:${reassignment}`);
  console.log("from-empty synthetic stage schema, Form layout and authenticated ACL enforcement: PASS");

  const stagePath = "/api/docs/" + encodeURIComponent(documentId) + "/tables/Stages/records";
  const rolePath = "/api/docs/" + encodeURIComponent(documentId) + "/tables/Enseignants/records";
  const teacherBId = teachersFirst.recordIds[1]!;
  const roleCodes = async (apiKey: string, expected: string[]) => {
    const status = await gristStatus(context.baseUrl, apiKey, stagePath, { method: "GET" });
    if (expected.length === 0 && status === 403) return;
    assertThat(status === 200, "from_empty_role_read_status:" + status);
    const rows = recordsFrom(await gristApi(context.baseUrl, apiKey, stagePath));
    const actual = rows.map(row => row.fields.Code_Stage).sort();
    assertThat(JSON.stringify(actual) === JSON.stringify([...expected].sort()),
      "from_empty_role_row_scope_wrong");
  };
  const setRoles = (fields: Record<string, unknown>) =>
    callTool(bridge, "grist_change_records", {
      action: "update", documentId, tableId: "Enseignants",
      records: [{ id: teacherBId, fields }]
    });
  await roleCodes(context.teacherAKey, ["S-A", "S-C"]);
  await roleCodes(context.teacherBKey, ["S-B"]);
  // A real editor must not be able to grant themselves management privileges.
  const selfPromotion = await gristStatus(context.baseUrl, context.teacherBKey, rolePath, {
    method: "PATCH", body: JSON.stringify({
      records: [{ id: teacherBId, fields: { Acces_Direction: true } }]
    })
  });
  assertThat(selfPromotion === 403, "from_empty_role_self_promotion_allowed");
  await setRoles({ Est_PP: true, Classes_PP: ["L", classesFirst.recordIds[0]] });
  await roleCodes(context.teacherBKey, ["S-A", "S-B"]);
  const ppForeignEdit = await updateStage(newStageContext, context.teacherBKey, ownStageId, {
    Commentaire: "PP lecture seulement"
  });
  assertThat(ppForeignEdit === 403, "from_empty_role_pp_foreign_update_allowed");
  await setRoles({ Acces_Direction: true });
  await roleCodes(context.teacherBKey, ["S-A", "S-B", "S-C"]);
  await setRoles({ Acces_Stages_Actif: false });
  await roleCodes(context.teacherBKey, []);
  const inactiveEdit = await updateStage(newStageContext, context.teacherBKey, otherStageId, {
    Commentaire: "Accès désactivé"
  });
  assertThat(inactiveEdit === 403, "from_empty_role_inactive_update_allowed");
  await setRoles({ Acces_Stages_Actif: true, Acces_Direction: false });
  await roleCodes(context.teacherBKey, ["S-A", "S-B"]);
  await roleCodes(context.teacherAKey, ["S-A", "S-C"]);
  console.log("from-empty authenticated teacher, class PP, direction and disabled role boundaries: PASS");

  const publishForm = (targetPageId: number, widgetId: number) =>
    callTool(bridge, "grist_change_ui", {
      action: "publish_form", documentId, pageId: targetPageId, widgetId, confirmPublic: true
    }) as Promise<{ changed: boolean; persistedPublicationIntentVerified: boolean }>;
  const structurePageId = structurePage.page.id;
  const structureFormId = structureForm.widget.id;
  const publishedStructure = await publishForm(structurePageId, structureFormId);
  assertThat(publishedStructure.changed && publishedStructure.persistedPublicationIntentVerified,
    "from_empty_structure_form_not_published");
  const linkLabel = "Proposer une structure";
  const connectForms = () => callTool(bridge, "grist_change_ui", {
    action: "update_form_layout", documentId, pageId, widgetId: form.widget.id,
    layout: { ...layout, confirmPublicLink: true, children: [
      { type: "form_link", label: linkLabel, targetPageId: structurePageId, targetWidgetId: structureFormId },
      ...layout.children
    ] }
  }) as Promise<{ changed: boolean; persistedLayoutVerified: boolean }>;
  const linkedForms = await connectForms();
  const publishedStage = await publishForm(pageId, form.widget.id);
  const replayedForms = await connectForms();
  assertThat(linkedForms.changed && linkedForms.persistedLayoutVerified &&
    !replayedForms.changed && replayedForms.persistedLayoutVerified &&
    publishedStage.changed && publishedStage.persistedPublicationIntentVerified &&
    !(await publishForm(structurePageId, structureFormId)).changed &&
    !(await publishForm(pageId, form.widget.id)).changed, "from_empty_public_forms_not_reconciled");

  const nativeDocPath = "/api/docs/" + encodeURIComponent(documentId);
  const nativeSections = recordsFrom(await gristApi(context.baseUrl, context.ownerKey,
    nativeDocPath + "/tables/_grist_Views_section/records?hidden=true"));
  const sourceSection = nativeSections.find(row => row.id === form.widget.id);
  const nativeLayout = JSON.parse(String(sourceSection?.fields.layoutSpec)) as { children: Array<{ text?: string }> };
  const link = /^\[Proposer une structure\]\(\/forms\/([a-zA-Z0-9_-]{1,100})\/([1-9]\d*)\)$/
    .exec(nativeLayout.children[0]?.text ?? "");
  assertThat(link && Number(link[2]) === structureFormId, "from_empty_public_form_link_wrong_target");
  assertThat(![linkedForms, replayedForms, publishedStructure, publishedStage]
    .some(result => JSON.stringify(result).includes(link![1]!)), "from_empty_public_form_link_secret_exposed");
  const publicApi = "/api/s/" + link![1]!;
  const anon = (path: string, body?: unknown) => fetch(new URL(path, context.baseUrl), {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    })
  }).catch(() => { throw new Error("Synthetic anonymous Form request failed."); });
  const preview = await anon(publicApi + "/forms/" + structureFormId);
  assertThat(preview.ok, "from_empty_public_structure_form_not_accessible");
  const publicFields = await preview.json() as { formFieldsById: Record<string, { colId: string }> };
  assertThat(Object.values(publicFields.formFieldsById).some(field => field.colId === "Nom"),
    "from_empty_public_structure_form_wrong_fields");
  const submission = "Structure fictive publiée";
  const structureRecords = "/tables/Structures_de_stage/records";
  const sent = await anon(publicApi + structureRecords, { records: [{ fields: { Nom: submission } }] });
  await sent.body?.cancel();
  assertThat(sent.ok, "from_empty_public_structure_submission_failed");
  const saved = recordsFrom(await gristApi(context.baseUrl, context.ownerKey, nativeDocPath + structureRecords));
  assertThat(saved.some(row => row.fields.Nom === submission && row.fields.Statut === "en attente"),
    "from_empty_public_structure_submission_missing_default");
  const publicRows = await anon(publicApi + structureRecords);
  if (publicRows.ok) {
    assertThat(recordsFrom(await publicRows.json()).length === 0, "from_empty_public_structure_rows_disclosed");
  } else {
    await publicRows.body?.cancel();
    assertThat(publicRows.status === 403 || publicRows.status === 404,
      "from_empty_public_structure_row_privacy_unverified");
  }
  const wrongForm = await anon(publicApi + "/forms/" + form.widget.id);
  await wrongForm.body?.cancel();
  assertThat(wrongForm.status === 403 || wrongForm.status === 404, "from_empty_public_stage_wrong_share");
  console.log("from-empty public Form link, anonymous submission and native default: PASS");
}


/**
 * #295: native ordinary page topology from the witness, with synthetic schema
 * and rows. Five blank Custom sections receive native links from ordinary
 * selectors. Custom metadata uses inert fixtures, including the two
 * reciprocal custom-source links; external code execution is not qualified.
 * The source document is not used at runtime.
 */
async function validateFromEmptyStageTopology(
  bridge: string, context: FixtureContext
): Promise<void> {
  const created = await callTool(bridge, "grist_add_structure", {
    action: "create_document", workspaceId: context.workspaceId,
    name: "From-empty synthetic stage topology"
  }) as {documentId?: string; bootstrap?: string};
  assertThat(typeof created.documentId === "string" && created.bootstrap === "empty",
    "stage_topology_not_empty");
  const documentId = created.documentId!;
  const tableIds = ["Classes", "Enseignants", "Structures_de_stage", "Stages",
    "Activites", "Verrou", "Periodes_de_stage", "Affectation", "Eleves"];
  // Stable column IDs and native types from the witness, never source rows,
  // URLs, identity values or secret-bearing formulas. Historical empty-formula
  // placeholders are explicit writable columns in this synthetic target.
  const writable: Record<string, Record<string, string>> = {
    Classes: {Classe: "Text", Niveau: "Text", Filiere: "Text"},
    Enseignants: {
      Nom: "Text", Prenom: "Text", Titre: "Text", Adresse: "Text",
      Acces_Stages_Actif: "Bool", Acces_Direction: "Bool", Envoyer_Lien_Stages: "Bool",
      Latitude: "Numeric", Longitude: "Numeric", Adresse_normalisee: "Text",
      Localisation_validee: "Bool", Sujet_Lien_Stages: "Text", Corps_Lien_Stages: "Text",
      Classes_PP: "RefList:Classes"
    },
    Structures_de_stage: {
      Nom_usuel: "Text", Numero_d_immatriculation: "Text", Courriel: "Text",
      Telephone: "Text", Latitude: "Numeric", Longitude: "Numeric", Adresse: "Text",
      Activites: "ChoiceList", Recommande: "Bool", Service: "Bool", Vente: "Bool",
      Raison_sociale: "Text", Site_web: "Text", Partenaire: "Bool"
    },
    Stages: {
      Date_de_debut_modifiee: "Date", Date_de_fin_modifiee: "Date", Commentaire: "Text",
      Type_de_contact: "Choice", Ponctualite: "Choice", Implication: "Choice",
      Assiduite: "Choice", Prise_d_initiative: "Choice", Autonomie: "Choice", Efficacite: "Choice"
    },
    Activites: {Nom: "Any", Nombre_d_eleves: "Numeric", Date: "Date"},
    Verrou: {A: "Any"},
    Periodes_de_stage: {Numero: "Text", Date_debut: "Date", Date_fin: "Date"},
    Affectation: {Stage_a_suivre: "Numeric"},
    Eleves: {Nom: "Text", Prenom: "Text", Date_de_naissance: "Date", Sexe: "Choice", email: "Any"}
  };
  const relations: Record<string, Record<string, string>> = {
    Classes: {Professeur_principal: "Enseignants"},
    Stages: {Suivi_par: "Enseignants", Structure_de_stage: "Structures_de_stage",
      Periode: "Periodes_de_stage", Eleve: "Eleves"},
    Activites: {Patrenaire: "Structures_de_stage", Enseignant: "Enseignants", Classe: "Classes"},
    Periodes_de_stage: {Classe: "Classes"},
    Affectation: {Classe: "Classes", Enseignant: "Enseignants", Periode: "Periodes_de_stage"},
    Eleves: {Classe: "Classes"}
  };
  type FormulaSeed = { id: string; fields: {type: string; isFormula: boolean; formula: string} };
  const formula = (id: string, type: string, expression: string, isFormula = true): FormulaSeed =>
    ({id, fields: {type, isFormula, formula: expression}});
  // Dependencies are constructed before each calculated batch. Ordinary business
  // formulas match the source schema; identity and token values remain synthetic.
  // Personal links are bound to the new document after its pages are created.
  const computed: Array<[string, FormulaSeed[]]> = [
    ["Structures_de_stage", [formula("Statut", "Choice", '"à vérifier"', false)]],
    ["Enseignants", [
      formula("Identite", "Any",
        "f\"{$Titre} {$Nom} {$Prenom}\".strip()"),
      formula("Email", "Text",
        `${JSON.stringify(TEACHER_A_EMAIL)} if $Cle == "synthetique-Enseignants" else (${JSON.stringify(TEACHER_B_EMAIL)} if $Cle == "synthetique-enseignant-b" else "")`),
      formula("Token_Stages", "Text", '"synthetic-token"', false),
      formula("Lien_Stages", "Text", '"https://example.invalid/stages/synthetic"'),
      formula("Expediteur_Lien_Stages", "Text", '"synthetic-sender"', false),
      formula("Id_Envoi_Stages", "Text", '"synthetic-message"', false),
      formula("Est_PP", "Bool", "bool($Classes_PP)")
    ]],
    ["Eleves", [formula("Identite", "Text",
        "f\"{$Prenom} {$Nom} - {$Classe.Classe}\"")]],
    ["Stages", [
      formula("Commune", "Text",
        "import re\n\nadresse = ($Structure_de_stage.Adresse or \"\").strip()\n\nm = re.search(r\"\\b\\d{5}\\s+([^,;]+)\", adresse)\n\nreturn m.group(1).strip().title() if m else \"\""),
      formula("Structure_de_stage_Statut", "Choice", "$Structure_de_stage.Statut"),
      formula("Classe", "Ref:Classes", "$Eleve.Classe"),
      formula("Enseignants_affectables", "RefList:Enseignants",
        "[\n    a.Enseignant\n    for a in Affectation.lookupRecords(\n        Classe=$Classe,\n        Periode=$Periode\n    )\n    if a.Enseignant and a.Stage_a_suivre > 0\n]")
    ]],
    ["Affectation", [
      formula("Stages_attribues", "Numeric",
        "sum(\n    1 for s in Stages.lookupRecords(\n        Suivi_par=$Enseignant,\n        Classe=$Classe,\n        Periode=$Periode\n    )\n    if s.Structure_de_stage\n)"),
      formula("Reste_a_attribuer", "Any", "$Stage_a_suivre - $Stages_attribues")
    ]],
    ["Periodes_de_stage", [
      formula("Periode", "Text",
        "if $Numero:\n    debut_str = f\"{$Date_debut.day:02d}/{$Date_debut.month:02d}/{$Date_debut.year}\" if $Date_debut else \"\"\n    fin_str = f\"{$Date_fin.day:02d}/{$Date_fin.month:002d}/{$Date_fin.year}\" if $Date_fin else \"\"\n\n    if debut_str and fin_str:\n        return f\"{$Numero} - {$Classe.Classe} - {debut_str} au {fin_str}\"\n    elif debut_str:\n        return f\"{$Numero} - {$Classe.Classe} - {debut_str}\"\n    elif fin_str:\n        return f\"{$Numero} - {$Classe.Classe} - {fin_str}\"\n\"\""),
      formula("Effectif", "Numeric", "len(Eleves.lookupRecords(Classe=$Classe))"),
      formula("Stages_declares", "Numeric",
        "stages = Stages.lookupRecords(Periode=$id)\n\nlen({\n    s.Eleve.id\n    for s in stages\n    if s.Eleve and s.Structure_de_stage\n})"),
      formula("Sans_stage", "Numeric",
        "max(0, $Effectif - $Stages_declares)"),
      formula("Stages_attribues", "Numeric",
        "sum(\n    1 for s in Stages.lookupRecords(Periode=$id)\n    if s.Structure_de_stage and s.Suivi_par\n)"),
      formula("Stages_sans_enseignants", "Numeric",
        "sum(\n    1 for s in Stages.lookupRecords(Periode=$id)\n    if s.Structure_de_stage and not s.Suivi_par\n)")
    ]],
    ["Classes", [
      formula("Nombre_de_periodes_de_stage", "Numeric", "len(Periodes_de_stage.lookupRecords(Classe=$id))")
    ]]
  ];
  const ensureSchema = async (replay = false) => {
    await callTool(bridge, "grist_add_structure", {
      action: "ensure_tables", documentId, tables: tableIds.map(id => ({
        id, columns: [{id: "Cle", fields: {type: "Text", isFormula: false}}]
      }))
    });
    for (const tableId of tableIds) {
      const columns = {...writable[tableId],
        ...Object.fromEntries(Object.entries(relations[tableId] ?? {}).map(([id, target]) => [id, "Ref:" + target]))};
      const result = await callTool(bridge, "grist_add_structure", {
        action: "ensure_columns", documentId, tableId,
        columns: Object.entries(columns).map(([id, type]) => ({
          id, fields: {type, isFormula: false}
        }))
      }) as {changed: boolean; persistedSchemaVerified: boolean};
      assertThat(result.persistedSchemaVerified && (!replay || !result.changed),
        "stage_topology_writable_schema_not_reconciled");
    }
    for (const [tableId, columns] of computed) {
      const result = await callTool(bridge, "grist_add_structure", {
        action: "ensure_columns", documentId, tableId, columns
      }) as {changed: boolean; persistedSchemaVerified: boolean};
      assertThat(result.persistedSchemaVerified && (!replay || !result.changed),
        "stage_topology_formula_schema_not_reconciled");
    }
  };
  const displayFields: Record<string, Record<string, string>> = {
    Classes: {Professeur_principal: "Identite"},
    Enseignants: {Classes_PP: "Classe"},
    Stages: {Eleve: "Identite", Structure_de_stage: "Nom_usuel", Periode: "Periode",
      Suivi_par: "Identite", Classe: "Classe"},
    Activites: {Patrenaire: "Nom_usuel", Enseignant: "Identite", Classe: "Classe"},
    Periodes_de_stage: {Classe: "Classe"},
    Affectation: {Classe: "Classe", Enseignant: "Identite", Periode: "Periode"},
    Eleves: {Classe: "Classe"}
  };
  const dropdowns = [
    {columnId: "Structure_de_stage",
      condition: {kind: "choice_field_equals_literal", choiceColumnId: "Statut", value: "validé"},
      text: 'choice.Statut == "validé"'},
    {columnId: "Periode",
      condition: {kind: "choice_field_equals_record_ref", choiceColumnId: "Classe", recordColumnId: "Classe"},
      text: "choice.Classe == $Classe"},
    {columnId: "Suivi_par",
      condition: {kind: "choice_id_in_record_reflist", recordColumnId: "Enseignants_affectables"},
      text: "choice.id in $Enseignants_affectables"}
  ];
  // Non-secret source predicates and palette; no source row or native ID is used.
  const contactStyles = [
    {columnId: "Courriel", conditionFormula: [
      "import re", "", "not re.match(",
      '    r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$",',
      '    $Courriel or ""', ")"
    ].join("\n")},
    {columnId: "Telephone", conditionFormula: [
      "import re", "", "not re.match(",
      '    r"^(\\d{2}\\.){4}\\d{2}$",',
      '    ($Telephone or "").strip()', ")"
    ].join("\n")}
  ].map(rule => ({action: "append_style_rule", tableId: "Structures_de_stage",
    ...rule, style: {fillColor: "#FFFFFF", textColor: "#E00A17", fontBold: true}}));
  // Source Form defaults are column-owned, not per-section overrides.
  // Preserve required/prefill semantics; use generic question text instead of
  // transferring source-specific example contact details or addresses.
  const formDefaults: Array<{tableId: string; columnId: string;
    update: {question?: string; required?: boolean; acceptFromUrl?: boolean}}> = [
    {tableId: "Structures_de_stage", columnId: "Nom_usuel",
      update: {question: "Nom usuel", required: true, acceptFromUrl: false}},
    {tableId: "Structures_de_stage", columnId: "Numero_d_immatriculation",
      update: {question: "Numéro d'immatriculation (SIREN ou SIRET)"}},
    {tableId: "Structures_de_stage", columnId: "Courriel", update: {question: "Courriel"}},
    {tableId: "Structures_de_stage", columnId: "Telephone", update: {question: "Téléphone"}},
    {tableId: "Structures_de_stage", columnId: "Adresse",
      update: {question: "Adresse", required: true}},
    {tableId: "Structures_de_stage", columnId: "Service", update: {required: false}},
    {tableId: "Stages", columnId: "Eleve", update: {question: "Elève", required: true}},
    {tableId: "Stages", columnId: "Structure_de_stage",
      update: {question: "Structure de stage", required: true}},
    {tableId: "Stages", columnId: "Periode", update: {required: true}}
  ];
  const configureSchema = async (replay = false) => {
    for (const spec of formDefaults) {
      const result = await callTool(bridge, "grist_change_structure", {
        action: "update_form_column_options", documentId, ...spec
      }) as {changed: boolean; persistedOptionsVerified: boolean};
      assertThat(result.persistedOptionsVerified && (!replay || !result.changed),
        "witness_form_column_defaults_not_reconciled");
    }
    for (const update of [{locale: "fr-FR"}, {timezone: "Europe/Paris"}]) {
      await callTool(bridge, "grist_change_structure", {
        action: "update_document", documentId, update
      });
    }
    // The source also contains a raw-row helper with an empty formula.
    // It is not a configured predicate and is deliberately not reconstructed.
    for (const rule of contactStyles) {
      const result = await callTool(bridge, "grist_change_structure", {
        documentId, ...rule
      }) as {changed: boolean; persistedStyleVerified: boolean};
      assertThat(result.persistedStyleVerified && (!replay || !result.changed),
        "stage_topology_style_not_reconciled");
    }
    for (const [tableId, fields] of Object.entries(displayFields)) {
      const updated = await callTool(bridge, "grist_change_structure", {
        action: "update_columns", documentId, tableId,
        columns: Object.entries(fields).map(([id, visibleColumnId]) => ({
          id, fields: {visibleColumnId}
        }))
      }) as {updatedColumns: Array<{targetColumnId: string; columnId: string; visibleColumnId: string}>};
      assertThat(updated.updatedColumns.length === Object.keys(fields).length &&
        updated.updatedColumns.every(column => column.targetColumnId === column.columnId &&
          fields[column.columnId] === column.visibleColumnId),
        "stage_topology_display_column_not_verified");
    }
    // Witness choice presentation (labels and colors only, never source rows).
    const status = ["à vérifier", "refusé", "validé", "à compléter", "doublon"];
    const assessment = ["pas satisfaisant", "moyen", "satisfaisant"];
    const choices: Array<[string, string, string[]]> = [
      ["Structures_de_stage", "Statut", status],
      ["Stages", "Structure_de_stage_Statut", status],
      ["Stages", "Type_de_contact", ["Appel", "Visite"]],
      ...["Ponctualite","Implication","Assiduite","Prise_d_initiative","Autonomie","Efficacite"]
        .map((id): [string,string,string[]] => ["Stages",id,assessment]),
      ["Structures_de_stage","Activites",["fromagerie","ehpah","bâtiment","menuiserie"]],
      ["Eleves","Sexe",["F","M"]]
    ];
    for (const [tableId,columnId,values] of choices) {
      const result = await callTool(bridge,"grist_change_structure",{
        action:"append_choice_options",documentId,tableId,columnId,values
      }) as {changed:boolean;persistedOptionsVerified:boolean;choices:string[]};
      assertThat(result.persistedOptionsVerified && JSON.stringify(result.choices) === JSON.stringify(values)
        && (!replay || !result.changed), "stage_topology_choices_not_reconciled");
    }
    for (const [tableId,columnId] of [["Structures_de_stage","Statut"],["Stages","Structure_de_stage_Statut"]]) {
      for (const [label,colors] of Object.entries({
        "à vérifier":{textColor:"#E8D62F"},
        "refusé":{fillColor:"#FFFFFF",textColor:"#E00A17"},
        "validé":{textColor:"#2AE028"},
        "à compléter":{textColor:"#FD9D28"}
      })) {
        const result = await callTool(bridge,"grist_change_structure",{
          action:"set_choice_colors",documentId,tableId,columnId,label,colors
        }) as {changed:boolean;persistedOptionsVerified:boolean};
        assertThat(result.persistedOptionsVerified && (!replay || !result.changed),
          "stage_topology_choice_color_not_reconciled");
      }
    }
    for (const {columnId, condition} of dropdowns) {
      const updated = await callTool(bridge, "grist_change_structure", {
        action: "update_dropdown_condition", documentId, tableId: "Stages", columnId, condition
      }) as {changed: boolean; persistedOptionsVerified: boolean};
      assertThat(updated.persistedOptionsVerified && (!replay || !updated.changed),
        "stage_topology_dropdown_not_reconciled");
    }
  };
  await ensureSchema();
  await configureSchema();
  const ensureData = async () => {
    const ids = new Map<string, number>();
    // Dependency order: no source data, no native import, all writes via Gia.
    for (const tableId of ["Enseignants", "Structures_de_stage", "Verrou", "Classes",
      "Periodes_de_stage", "Eleves", "Affectation", "Stages", "Activites"]) {
      const examples: Record<string, Record<string, unknown>> = {
        Enseignants: {Nom: "Fictif", Prenom: "Prof", Acces_Stages_Actif: true},
        Structures_de_stage: {Nom_usuel: "Structure fictive", Adresse: "00000 commune fictive"},
        Classes: {Classe: "Classe A"},
        Periodes_de_stage: {Numero: "1"},
        Eleves: {Nom: "Fictif", Prenom: "Eleve"},
        Affectation: {Stage_a_suivre: 2}
      };
      const fields: Record<string, unknown> = {Cle: "synthetique-" + tableId, ...examples[tableId]};
      for (const [columnId, target] of Object.entries(relations[tableId] ?? {})) {
        const targetId = ids.get(target);
        assertThat(targetId !== undefined, "stage_topology_reference_order");
        fields[columnId] = targetId;
      }
      const result = await callTool(bridge, "grist_add_records", {
        action: "ensure_record", documentId, tableId, keyColumnId: "Cle", record: {fields}
      }) as {recordId: number; persistedRecordVerified: boolean};
      assertThat(result.recordId > 0 && result.persistedRecordVerified,
        "stage_topology_record_missing");
      ids.set(tableId, result.recordId);
    }
    return [...ids.entries()];
  };
  const records = await ensureData();
  type WidgetSpec = {
    key: string; tableId: string; type: "record" | "single" | "form" | "custom";
    source?: string; targetColumnId?: string; collapsed?: boolean; groupByColumnIds?: string[];
  };
  const grid = (key: string, tableId: string, extras: Partial<WidgetSpec> = {}): WidgetSpec =>
    ({key, tableId, type: "record", ...extras});
  const lock = (): WidgetSpec => grid("lock", "Verrou", {collapsed: true});
  const pages: Array<{name: string; widgets: WidgetSpec[]}> = [
    {name: "Consultation structures", widgets: [
      grid("structures", "Structures_de_stage"),
      {...grid("carte", "Structures_de_stage", {source: "structures"}), type: "custom"},
      {...grid("fiche", "Structures_de_stage", {source: "structures"}), type: "single"}]},
    {name: "Suivi des stages", widgets: [
      grid("stages", "Stages", {source: "enseignant", targetColumnId: "Suivi_par"}),
      {...grid("fiche", "Stages", {source: "stages"}), type: "single"},
      grid("enseignant", "Enseignants", {collapsed: true})]},
    {name: "Partenaires", widgets: [
      grid("structures", "Structures_de_stage"),
      grid("stages", "Stages", {source: "structures", targetColumnId: "Structure_de_stage"}),
      grid("activites", "Activites", {source: "structures", targetColumnId: "Patrenaire", collapsed: true})]},
    {name: "Ma classe", widgets: [
      grid("classes", "Classes", {source: "enseignants", targetColumnId: "Professeur_principal"}),
      grid("bilan", "Affectation", {source: "classes", targetColumnId: "Classe",
        groupByColumnIds: ["Classe", "Enseignant"]}),
      grid("periodes", "Periodes_de_stage", {source: "classes", targetColumnId: "Classe"}),
      grid("stages", "Stages", {source: "periodes", targetColumnId: "Periode"}),
      grid("affectations", "Affectation", {source: "periodes", targetColumnId: "Periode"}),
      grid("enseignants", "Enseignants", {collapsed: true})]},
    {name: "Formulaire structures", widgets: [
      grid("structures", "Structures_de_stage"), {...grid("form", "Structures_de_stage"), type: "form"}, lock()]},
    {name: "Formulaire stages", widgets: [
      grid("stages", "Stages", {source: "form"}),
      {...grid("form", "Stages", {source: "stages"}), type: "form"}, lock()]},
    {name: "Périodes de stage", widgets: [grid("periodes", "Periodes_de_stage"), lock()]},
    {name: "Liste des activités", widgets: [grid("activites", "Activites"), lock()]},
    {name: "Liste des affectations", widgets: [grid("affectations", "Affectation"), lock()]},
    {name: "Liste des enseignants", widgets: [grid("enseignants", "Enseignants"),
      {...grid("geocodeur", "Enseignants", {source: "enseignants"}), type: "custom"},
      {...grid("carte", "Enseignants", {source: "enseignants"}), type: "custom"}, lock()]},
    {name: "Liste des élèves", widgets: [grid("eleves", "Eleves"), lock()]},
    {name: "Liste des classes", widgets: [grid("classes", "Classes"),
      grid("periodes", "Periodes_de_stage", {source: "classes", targetColumnId: "Classe"}), lock()]},
    {name: "Liste des stages", widgets: [grid("stages", "Stages"), lock()]},
    {name: "Assistant structures", widgets: [grid("structures", "Structures_de_stage"),
      {...grid("assistant", "Structures_de_stage", {source: "structures"}), type: "custom"}, lock()]},
    {name: "Affectation des stages", widgets: [
      grid("affectations", "Affectation", {source: "classes", targetColumnId: "Classe"}),
      grid("stages", "Stages", {source: "classes", targetColumnId: "Classe"}),
      grid("classes", "Classes"), {...grid("assistant", "Classes", {source: "classes"}), type: "custom"}, lock()]}
  ];
  // Page layout uses logical keys, never the source document's native IDs.
  // The historically unplaced Partenaires activity widget is explicitly
  // collapsed. The two incomplete source Form page layouts use only their
  // supported projected tree, not their opaque metadata.
  type LayoutNode = {kind: "widget"; widgetId: number; size?: number} |
    {kind: "group"; children: LayoutNode[]; size?: number};
  const layoutFor = (page: typeof pages[number], ids: Map<string, number>) => {
    const leaf = (key: string, size?: number): LayoutNode => {
      const widgetId = ids.get(key);
      assertThat(widgetId !== undefined, "stage_topology_layout_key_missing");
      return {kind: "widget", widgetId: widgetId!, ...(size === undefined ? {} : {size})};
    };
    const group = (children: LayoutNode[], size?: number): LayoutNode =>
      ({kind: "group", children, ...(size === undefined ? {} : {size})});
    let root: LayoutNode;
    switch (page.name) {
      case "Consultation structures":
        root = group([leaf("structures", 76.66666666666667),
          group([leaf("carte", 130), leaf("fiche", 125)], 123.33333333333333)]);
        break;
      case "Suivi des stages":
        root = group([group([leaf("stages", 96.66666666666667),
          leaf("fiche", 103.33333333333333)], 170)]);
        break;
      case "Ma classe":
        root = group([leaf("classes", 65),
          group([leaf("periodes", 136.66666666666669), leaf("bilan", 63.333333333333314)]),
          leaf("stages"), leaf("affectations")]);
        break;
      case "Formulaire structures":
        root = group([group([leaf("structures"), leaf("form")])]);
        break;
      case "Formulaire stages":
        root = group([group([leaf("stages"), leaf("form")])]);
        break;
      case "Liste des enseignants":
        root = group([leaf("enseignants", 86.66666666666667),
          group([leaf("geocodeur"), leaf("carte")], 113.33333333333333)]);
        break;
      case "Liste des classes":
        root = group([group([leaf("classes"), leaf("periodes")])]);
        break;
      case "Assistant structures":
        root = group([leaf("structures", 56.66666666666667), leaf("assistant", 113.33333333333333)]);
        break;
      case "Affectation des stages":
        root = group([group([leaf("classes", 64.96388888888887),
          leaf("affectations", 120.64722222222221)], 79.52777777777777),
          leaf("stages", 85.20833333333334), leaf("assistant", 176.0972222222222)]);
        break;
      default:
        root = group(page.widgets.filter(w => !w.collapsed).map(w => leaf(w.key)));
    }
    return {root, collapsedWidgetIds: page.widgets.filter(w => w.collapsed).map(w => ids.get(w.key)!)};
  };
  // Source layout text and stable field order; no source share keys or row IDs.
  // Required/prefill defaults are configured on the native columns above.
  type FormSpec = {columns: string[]; title: string; description: string; submitText?: string; successText?: string};
  const formSpecs: Record<string, FormSpec> = {
    Structures_de_stage: {
      columns: ["Nom_usuel", "Adresse", "Numero_d_immatriculation", "Courriel", "Telephone", "Site_web",
        "Service", "Vente"],
      title: "# **Demande d'ajout d'une structure de stage**",
      description: "Ce formulaire permet de demander l'ajout d'une structure de stage qui sera validée par les enseignants."
    },
    Stages: {
      columns: ["Eleve", "Structure_de_stage", "Periode"],
      title: "# **Demande d'ajout d'un stage**",
      description: "Ce formulaire permet de demander l'ajout de votre stage dans une structure de stage déjà répertoriée.",
      submitText: "Envoyer", successText: "Votre stage a été envoyé"
    }
  };
  const formLayout = (spec: FormSpec) => ({
    children: [
      {type: "paragraph", text: spec.title, alignment: "center"},
      {type: "paragraph", text: spec.description, alignment: "center"},
      {type: "section", children: spec.columns.map(columnId => ({type: "field", columnId}))},
      {type: "submit"}
    ],
    ...(spec.submitText !== undefined ? {submitText: spec.submitText} : {}),
    ...(spec.successText !== undefined ? {successText: spec.successText} : {})
  });
  const construct = async (replay: boolean) => {
    const results: Array<{pageId: number; widgetIds: number[]}> = [];
    for (const page of pages) {
      const p = await callTool(bridge, "grist_add_ui", {
        action: "ensure_page", documentId, tableId: page.widgets[0]!.tableId, name: page.name
      }) as {page: {id: number}; changed: boolean};
      if (replay) assertThat(!p.changed, "stage_topology_duplicate_page");
      const pageId = p.page.id;
      const ids = new Map<string, number>();
      const ordinary = page.widgets.filter(widget => widget.groupByColumnIds === undefined);
      const specs = ordinary.map(({tableId, type}) => ({tableId, type}));
      const batch = await callTool(bridge, "grist_add_ui", {
        action: "ensure_widgets", documentId, pageId, widgets: specs
      }) as {widgets: Array<{id: number}>; changed: boolean};
      if (replay) assertThat(!batch.changed, "stage_topology_duplicate_widgets");
      assertThat(batch.widgets.length === ordinary.length, "stage_topology_missing_widgets");
      ordinary.forEach((widget, index) => ids.set(widget.key, batch.widgets[index]!.id));
      for (const widget of page.widgets.filter(widget => widget.groupByColumnIds !== undefined)) {
        const summary = await callTool(bridge, "grist_add_ui", {
          action: "ensure_widget", documentId, pageId, tableId: widget.tableId, type: widget.type,
          groupByColumnIds: widget.groupByColumnIds
        }) as {widget: {id: number}; changed: boolean};
        if (replay) assertThat(!summary.changed, "stage_topology_duplicate_summary");
        ids.set(widget.key, summary.widget.id);
      }
      for (const widget of page.widgets) {
        const widgetId = ids.get(widget.key)!;
        if (widget.source) {
          await callTool(bridge, "grist_change_ui", {
            action: "update_widget", documentId, pageId, widgetId, update: {selectBy: {
              sourceWidgetId: ids.get(widget.source),
              ...(widget.targetColumnId ? {targetColumnId: widget.targetColumnId} : {})
            }}
          });
        }
        if (widget.type === "form") {
          const formSpec = formSpecs[widget.tableId]!;
          await callTool(bridge, "grist_change_ui", {
            action: "update_widget", documentId, pageId, widgetId,
            update: {visibleFields: formSpec.columns.map(columnId => ({columnId}))}
          });
          const configured = await callTool(bridge, "grist_change_ui", {
            action: "update_form_layout", documentId, pageId, widgetId,
            layout: formLayout(formSpec)
          }) as {changed: boolean; persistedLayoutVerified: boolean};
          assertThat(configured.persistedLayoutVerified && (!replay || !configured.changed),
            "stage_topology_form_layout_not_reconciled");
        }
      }
      if (page.name === "Ma classe") {
        // Grist automatically aggregates Numeric source columns, but the
        // source's Any Reste_a_attribuer is a separate summary-only formula.
        // Resolve the generated table through Gia, never a source native ID.
        const discovered = await callTool(bridge, "grist_discover", {
          action: "tables", documentId
        }) as {tables: Array<{id: string; fields: {
          isSummary?: boolean; summarySourceTableId?: string
        }}>};
        const summaries = discovered.tables.filter(t => t.fields.isSummary &&
          t.fields.summarySourceTableId === "Affectation");
        assertThat(summaries.length === 1, "stage_topology_summary_table_ambiguous");
        const summaryTableId = summaries[0]!.id;
        const ensured = await callTool(bridge, "grist_add_structure", {
          action: "ensure_columns", documentId, tableId: summaryTableId,
          columns: [formula("Reste_a_attribuer", "Numeric", "$Stage_a_suivre - $Stages_attribues")]
        }) as {changed: boolean; persistedSchemaVerified: boolean};
        assertThat(ensured.persistedSchemaVerified && ensured.changed === !replay,
          "stage_topology_summary_formula_not_reconciled");
        // Visible fields, explicit widths and titles from the authorized
        // source projection, keyed by logical widget purpose. No source
        // row values, native IDs or opaque options are transferred.
        const presentation: Array<{
          key: string; title?: string; fields: Array<[string, number?]>;
        }> = [
          {key: "classes", fields: [["Classe"], ["Niveau"], ["Professeur_principal", 222]]},
          {key: "bilan", title: "Répartition annuelle par enseignant",
            fields: [["Enseignant"], ["count"], ["Stage_a_suivre"], ["Stages_attribues"], ["Reste_a_attribuer"]]},
          {key: "periodes", title: "Bilan annuel",
            fields: [["Numero"], ["Date_debut"], ["Date_fin"], ["Effectif"], ["Stages_declares"],
              ["Sans_stage", 78], ["Stages_attribues", 107], ["Stages_sans_enseignants", 155]]},
          {key: "stages", title: "Stages de la période",
            fields: [["Eleve", 212], ["Structure_de_stage", 218], ["Commune", 137],
              ["Suivi_par", 250], ["Type_de_contact", 152], ["Commentaire", 295]]},
          {key: "affectations", title: "Répartition de la période",
            fields: [["Enseignant"], ["Stage_a_suivre"], ["Stages_attribues", 131], ["Reste_a_attribuer", 135]]},
          {key: "enseignants", fields: [["Identite", 272]]}
        ];
        for (const spec of presentation) {
          const widgetId = ids.get(spec.key)!;
          await callTool(bridge, "grist_change_ui", {
            action: "update_widget", documentId, pageId, widgetId,
            update: {
              ...(spec.title === undefined ? {} : {title: spec.title}),
              visibleFields: spec.fields.map(([columnId, width]) =>
                ({columnId, ...(width === undefined ? {} : {width})}))
            }
          });
        }
        const configured = await callTool(bridge, "grist_inspect", {
          action: "page_widgets", documentId, pageId
        }) as {widgets: Array<{id: number; title?: string;
          visibleFields?: Array<{columnId: string; width?: number}>}>};
        for (const spec of presentation) {
          const widget = configured.widgets.find(w => w.id === ids.get(spec.key));
          assertThat(widget?.visibleFields?.length === spec.fields.length &&
            (spec.title === undefined || widget.title === spec.title) &&
            spec.fields.every(([columnId, width], index) =>
              widget.visibleFields?.[index]?.columnId === columnId &&
              (width === undefined || widget.visibleFields[index]?.width === width)),
            "stage_topology_class_presentation_wrong:" + spec.key);
        }
        console.log("from-empty Ma classe: six widget field orders, explicit widths and four titles: PASS");
      }
      const layout = layoutFor(page, ids);
      const layoutResult = await callTool(bridge, "grist_change_ui", {
        action: "update_layout", documentId, pageId, layout
      }) as {changed: boolean; page: {layoutNormalized: unknown}};
      assertThat((!replay || !layoutResult.changed) &&
        JSON.stringify(layoutResult.page.layoutNormalized) ===
          JSON.stringify({...layout, unplacedWidgetIds: []}), "stage_topology_layout_replay_wrong");
      results.push({pageId, widgetIds: page.widgets.map(w => ids.get(w.key)!)});
    }
    return results;
  };
  const first = await construct(false);
  await ensureSchema(true);
  await configureSchema(true);
  assertThat(JSON.stringify(await ensureData()) === JSON.stringify(records),
    "stage_topology_duplicate_records");
  assertThat(JSON.stringify(await construct(true)) === JSON.stringify(first),
    "stage_topology_ids_changed_on_replay");
  const path = "/api/docs/" + encodeURIComponent(documentId);
  const metadata = async (table: string) => recordsFrom(await gristApi(context.baseUrl,
    context.ownerKey, path + "/tables/" + table + "/records?hidden=true"));
  const [sections, columns, views, navigation, tables] = await Promise.all([
    metadata("_grist_Views_section"), metadata("_grist_Tables_column"),
    metadata("_grist_Views"), mcpPages(bridge, documentId), metadata("_grist_Tables")
  ]);
  const docInfo = await metadata("_grist_DocInfo");
  assertThat(docInfo.length === 1 && docInfo[0]?.fields.timezone === "Europe/Paris" &&
    JSON.parse(String(docInfo[0]?.fields.documentSettings)).locale === "fr-FR",
    "stage_topology_document_settings_wrong");
  let witnessColumns = 0;
  for (const tableId of tableIds) {
    const table = tables.find(t => t.fields.tableId === tableId);
    assertThat(table !== undefined, "stage_topology_native_table_missing");
    const expected = [
      ...Object.entries(writable[tableId] ?? {}).map(([id, type]) => ({id, fields: {type, isFormula: false, formula: ""}})),
      ...Object.entries(relations[tableId] ?? {}).map(([id, target]) => ({id, fields: {type: "Ref:" + target, isFormula: false, formula: ""}})),
      ...(computed.find(([id]) => id === tableId)?.[1] ?? [])
    ];
    for (const spec of expected) {
      const matches = columns.filter(col => col.fields.parentId === table.id && col.fields.colId === spec.id);
      assertThat(matches.length === 1 && matches[0]?.fields.type === spec.fields.type &&
        matches[0]?.fields.isFormula === spec.fields.isFormula &&
        String(matches[0]?.fields.formula ?? "") === spec.fields.formula,
        "stage_topology_native_column_wrong:" + tableId + "." + spec.id);
      witnessColumns++;
    }
  }
  assertThat(witnessColumns === 89, "stage_topology_schema_count_wrong");
  const nativeColumn = (tableId: string, columnId: string) => {
    const table = tables.find(t => t.fields.tableId === tableId);
    const matches = columns.filter(col => col.fields.parentId === table?.id && col.fields.colId === columnId);
    assertThat(table !== undefined && matches.length === 1, "stage_topology_reference_column_missing");
    return matches[0]!;
  };
  for (const {tableId, columnId, update} of formDefaults) {
    const actual = JSON.parse(String(nativeColumn(tableId, columnId).fields.widgetOptions));
    for (const [key, value] of Object.entries(update)) {
      const nativeKey = key === "required" ? "formRequired" :
        key === "acceptFromUrl" ? "formAcceptFromUrl" : key;
      assertThat(actual[nativeKey] === value,
        "witness_form_column_default_wrong:" + tableId + "." + columnId + "." + key);
    }
  }
  console.log("from-empty witness: native column-owned Form required/prefill defaults and question semantics, replay: PASS");
  const contactHelpers = contactStyles.map(rule => {
    const column = nativeColumn(rule.tableId, rule.columnId);
    const refs = column.fields.rules;
    assertThat(Array.isArray(refs) && refs[0] === "L" && refs.length === 2,
      "stage_topology_contact_style_ref_wrong:" + rule.columnId);
    const helper = columns.find(col => col.id === refs[1]);
    assertThat(helper !== undefined && helper.fields.parentId === column.fields.parentId &&
      helper.fields.isFormula === true && helper.fields.formula === rule.conditionFormula &&
      typeof helper.fields.colId === "string",
      "stage_topology_contact_style_formula_wrong:" + rule.columnId);
    const style = JSON.parse(String(column.fields.widgetOptions)).rulesOptions;
    assertThat(Array.isArray(style) && style.length === 1 &&
      style[0].fillColor === rule.style.fillColor && style[0].textColor === rule.style.textColor &&
      style[0].fontBold === true, "stage_topology_contact_style_palette_wrong:" + rule.columnId);
    return String(helper.fields.colId);
  });
  let displayCount = 0;
  for (const [tableId, fields] of Object.entries(displayFields)) {
    for (const [columnId, visibleColumnId] of Object.entries(fields)) {
      const source = nativeColumn(tableId, columnId);
      const targetTable = String(source.fields.type).replace(/^Ref(?:List)?:/, "");
      const target = nativeColumn(targetTable, visibleColumnId);
      assertThat(source.fields.visibleCol === target.id, "stage_topology_native_display_column_wrong");
      displayCount++;
    }
  }
  assertThat(displayCount === 15, "stage_topology_display_count_wrong");
  for (const {columnId, text} of dropdowns) {
    const column = nativeColumn("Stages", columnId);
    const options = JSON.parse(String(column.fields.widgetOptions)) as {
      dropdownCondition?: {text: string; parsed: string}
    };
    assertThat(options.dropdownCondition?.text === text &&
      typeof options.dropdownCondition.parsed === "string" &&
      Array.isArray(JSON.parse(options.dropdownCondition.parsed)),
      "stage_topology_native_dropdown_wrong:" + columnId);
  }
  console.log("from-empty stage schema configuration: 15 display references, 3 typed native dropdown predicates, stable replay: PASS");
  const recordIds = new Map(records);
  const row = async (tableId: string) => {
    const rows = await metadata(tableId);
    assertThat(rows.length === 1 && rows[0]?.id === recordIds.get(tableId),
      "stage_topology_native_row_missing:" + tableId);
    return rows[0]!.fields;
  };
  const [stage, assignment, period, structure] = await Promise.all([
    row("Stages"), row("Affectation"), row("Periodes_de_stage"), row("Structures_de_stage")
  ]);
  assertThat(stage.Classe === recordIds.get("Classes") &&
    JSON.stringify(stage.Enseignants_affectables) === JSON.stringify(["L", recordIds.get("Enseignants")]) &&
    stage.Structure_de_stage_Statut === "à vérifier" && structure.Statut === "à vérifier" &&
    assignment.Stages_attribues === 1 && assignment.Reste_a_attribuer === 1 &&
    period.Effectif === 1 && period.Stages_declares === 1 && period.Sans_stage === 0 &&
    period.Stages_attribues === 1 && period.Stages_sans_enseignants === 0,
    "stage_topology_native_formula_results_wrong");
  const contactId = recordIds.get("Structures_de_stage");
  const updateContact = (fields: Record<string, unknown>) =>
    callTool(bridge, "grist_change_records", {
      action: "update", documentId, tableId: "Structures_de_stage",
      records: [{id: contactId, fields}]
    });
  for (const [fields, expected] of [
    [{Courriel: "contact@example.invalid", Telephone: " 02.40.02.28.33 "}, false],
    [{Courriel: "invalide", Telephone: "0240022833"}, true],
    [{Courriel: "", Telephone: ""}, true]
  ] as const) {
    await updateContact(fields);
    const actual = await row("Structures_de_stage");
    assertThat(contactHelpers.every(id => actual[id] === expected),
      "stage_topology_contact_style_native_evaluation_wrong");
  }
  await updateContact({Courriel: structure.Courriel, Telephone: structure.Telephone});
  console.log("from-empty stage schema: exact contact conditional styles and native valid/invalid/empty evaluation: PASS");
  const summaryTables = tables.filter(t => t.fields.summarySourceTable ===
    tables.find(source => source.fields.tableId === "Affectation")?.id);
  assertThat(summaryTables.length === 1, "stage_topology_native_summary_ambiguous");
  const summaryTableId = String(summaryTables[0]!.fields.tableId);
  for (const [id, expression] of [
    ["Stage_a_suivre", "SUM($group.Stage_a_suivre)"],
    ["Stages_attribues", "SUM($group.Stages_attribues)"],
    ["Reste_a_attribuer", "$Stage_a_suivre - $Stages_attribues"]
  ] as const) {
    const col = nativeColumn(summaryTableId, id);
    assertThat(col.fields.type === "Numeric" && col.fields.isFormula === true &&
      col.fields.formula === expression, "stage_topology_native_summary_formula_wrong:" + id);
  }
  const summaryRows = await metadata(summaryTableId);
  assertThat(summaryRows.length === 1 && summaryRows[0]?.fields.Stage_a_suivre === 2 &&
    summaryRows[0]?.fields.Stages_attribues === 1 && summaryRows[0]?.fields.Reste_a_attribuer === 1,
    "stage_topology_native_summary_results_wrong");
  assertThat(stage.Commune === "Commune Fictive",
    "stage_topology_native_commune_formula_wrong");
  // A zero allocation must exclude an otherwise matching teacher; a stage
  // without a structure must not count as declared or assigned.
  const changeWitness = (tableId: string, fields: Record<string, unknown>) =>
    callTool(bridge, "grist_change_records", {
      action: "update", documentId, tableId, records: [{id: recordIds.get(tableId), fields}]
    });
  await changeWitness("Affectation", {Stage_a_suivre: 0});
  const unallocated = (await row("Stages")).Enseignants_affectables;
  assertThat(unallocated == null || JSON.stringify(unallocated) === JSON.stringify(["L"]),
    "stage_topology_zero_allocation_teacher_included");
  await changeWitness("Affectation", {Stage_a_suivre: 2});
  await changeWitness("Stages", {Structure_de_stage: 0});
  const absentAssignment = await row("Affectation");
  const absentPeriod = await row("Periodes_de_stage");
  assertThat(absentAssignment.Stages_attribues === 0 && absentAssignment.Reste_a_attribuer === 2 &&
    absentPeriod.Stages_declares === 0 && absentPeriod.Sans_stage === 1 &&
    absentPeriod.Stages_attribues === 0 && absentPeriod.Stages_sans_enseignants === 0,
    "stage_topology_missing_structure_counted");
  await changeWitness("Stages", {Structure_de_stage: recordIds.get("Structures_de_stage")});
  assertThat(JSON.stringify((await row("Stages")).Enseignants_affectables) ===
    JSON.stringify(["L", recordIds.get("Enseignants")]) &&
    (await row("Affectation")).Stages_attribues === 1 &&
    (await row("Periodes_de_stage")).Stages_declares === 1,
    "stage_topology_formula_restore_wrong");
  console.log("from-empty stage schema: 89 ordinary witness columns, native business formulas, zero-allocation and missing-structure negatives, stable replay: PASS");
  const allIds = first.flatMap(page => page.widgetIds);
  assertThat(first.length === 15 && new Set(first.map(page => page.pageId)).size === 15 &&
    allIds.length === 46 && new Set(allIds).size === 46, "stage_topology_cardinality_wrong");
  let links = 0;
  let blankCustomSections = 0;
  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i]!, actual = first[i]!;
    assertThat(countKeyValue(navigation, "name", spec.name) === 1, "stage_topology_page_name_duplicate");
    const pageSections = sections.filter(section => section.fields.parentId === actual.pageId);
    assertThat(pageSections.length === spec.widgets.length, "stage_topology_native_section_count_wrong");
    const nativeLayout = JSON.parse(String(views.find(view => view.id === actual.pageId)?.fields.layoutSpec));
    const expected = layoutFor(spec, new Map(spec.widgets.map((widget, index) =>
      [widget.key, actual.widgetIds[index]!])));
    const encode = (node: LayoutNode): Record<string, unknown> => ({
      ...(node.kind === "widget" ? {leaf: node.widgetId} : {children: node.children.map(encode)}),
      ...(node.size === undefined ? {} : {size: node.size})
    });
    assertThat(JSON.stringify(nativeLayout) === JSON.stringify({
      ...encode(expected.root), ...(expected.collapsedWidgetIds.length ?
        {collapsed: expected.collapsedWidgetIds.map(leaf => ({leaf}))} : {})
    }), "stage_topology_layout_wrong");
    for (let j = 0; j < spec.widgets.length; j++) {
      const widget = spec.widgets[j]!, section = pageSections.find(row => row.id === actual.widgetIds[j]);
      assertThat(section?.fields.parentKey === widget.type, "stage_topology_native_widget_type_wrong");
      if (widget.type === "custom") {
        blankCustomSections++;
        const custom = JSON.parse(JSON.parse(String(section?.fields.options || "{}")).customView || "{}");
        assertThat(!custom || ((!custom.url && !custom.widgetId) &&
          (!custom.access || custom.access === "none")), "stage_topology_custom_section_not_blank");
      }
      if (widget.source) {
        links++;
        const sourceIndex = spec.widgets.findIndex(candidate => candidate.key === widget.source);
        assertThat(section?.fields.linkSrcSectionRef === actual.widgetIds[sourceIndex] &&
          section?.fields.linkSrcColRef === 0, "stage_topology_native_source_wrong");
        const target = columns.find(column => column.id === section?.fields.linkTargetColRef);
        assertThat(widget.targetColumnId ?
          target?.fields.colId === widget.targetColumnId && target?.fields.parentId === section?.fields.tableRef :
          section?.fields.linkTargetColRef === 0, "stage_topology_native_target_wrong");
      }
    }
  }
  assertThat(links === 20, "stage_topology_native_link_count_wrong");
  assertThat(blankCustomSections === 5, "stage_topology_custom_section_count_wrong");
  const installed = new Map<number, typeof witnessWidgets[number]>();
  for (const spec of witnessWidgets) {
    const pageIndex = pages.findIndex(page => page.name === spec.page);
    assertThat(pageIndex >= 0, "witness_widget_page_missing");
    const sectionIndex = pages[pageIndex]!.widgets.findIndex(widget => widget.key === spec.section);
    assertThat(sectionIndex >= 0 && pages[pageIndex]!.widgets[sectionIndex]?.type === "custom",
      "witness_widget_target_missing");
    const pageId = first[pageIndex]!.pageId, widgetId = first[pageIndex]!.widgetIds[sectionIndex]!;
    assertThat(!installed.has(widgetId), "witness_widget_duplicate_target");
    installed.set(widgetId, spec);
    const install = {action: "install_trusted_widget", documentId, pageId, widgetId,
      trustedKey: spec.key, confirmExternalWidget: true};
    const result = await callTool(bridge, "grist_change_ui", install) as {
      changed: boolean; persistedWidgetVerified: boolean; remoteCodeExecutionQualified: boolean
    };
    assertThat(result.changed && result.persistedWidgetVerified &&
      result.remoteCodeExecutionQualified === false, "witness_widget_install_unverified");
    if (spec.key === "assignment-assistant") {
      const configure = {action: "configure_trusted_widget_references", documentId, pageId, widgetId,
        trustedKey: spec.key, confirmExternalWidget: true, ...assignmentReferences};
      const config = await callTool(bridge, "grist_change_ui", configure) as {
        changed: boolean; persistedOptionsVerified: boolean; remoteCodeExecutionQualified: boolean
      };
      const configReplay = await callTool(bridge, "grist_change_ui", configure) as {changed: boolean};
      assertThat(config.changed && config.persistedOptionsVerified &&
        config.remoteCodeExecutionQualified === false && !configReplay.changed,
      "witness_widget_binding_unverified");
    }
    const replay = await callTool(bridge, "grist_change_ui", install) as {changed: boolean};
    assertThat(!replay.changed, "witness_widget_install_replay_changed_state");
    const settings = {action: "update_widget", documentId, pageId, widgetId, update: {
      customWidgetSettings: {columnsMapping: spec.columnsMapping,
        ...(spec.optionsPatch ? {optionsPatch: spec.optionsPatch} : {})}
    }};
    await callTool(bridge, "grist_change_ui", settings);
    const configured = (await metadata("_grist_Views_section")).find(row => row.id === widgetId);
    await callTool(bridge, "grist_change_ui", settings);
    const repeated = (await metadata("_grist_Views_section")).find(row => row.id === widgetId);
    assertThat(configured && JSON.stringify(repeated) === JSON.stringify(configured),
      "witness_widget_settings_replay_changed_state");
  }
  const configuredSections = await metadata("_grist_Views_section");
  assertThat(installed.size === 5 && configuredSections.length === sections.length,
    "witness_widget_native_count_wrong");
  const tableRefFor = (tableId: string) => {
    const tableRef = tables.find(table => table.fields.tableId === tableId)?.id;
    assertThat(tableRef, "witness_widget_native_table_missing:" + tableId);
    return tableRef;
  };
  const columnRefFor = (tableRef: number, columnId: string) => {
    const columnRef = columns.find(column => column.fields.parentId === tableRef &&
      column.fields.colId === columnId)?.id;
    assertThat(columnRef, "witness_widget_native_column_missing:" + columnId);
    return columnRef;
  };
  for (const before of sections) {
    const after = configuredSections.find(row => row.id === before.id);
    assertThat(after, "witness_widget_collateral_section_removed");
    const spec = installed.get(before.id);
    if (!spec) {
      assertThat(JSON.stringify(after) === JSON.stringify(before), "witness_widget_collateral_section_changed");
      continue;
    }
    const {options: beforeOptions, ...beforeFields} = before.fields;
    const {options: afterOptions, ...afterFields} = after!.fields;
    const {customView: _oldView, ...beforeOuter} = JSON.parse(String(beforeOptions || "{}"));
    const {customView, ...afterOuter} = JSON.parse(String(afterOptions || "{}"));
    assertThat(JSON.stringify(beforeFields) === JSON.stringify(afterFields) &&
      JSON.stringify(beforeOuter) === JSON.stringify(afterOuter), "witness_widget_collateral_options_changed");
    const view = JSON.parse(String(customView));
    assertThat(view.access === "none" && (qualifyLiveWidgets || spec.direct
      ? view.url === widgetFixtureUrl(spec.key) && view.widgetId == null && view.widgetDef == null
      : view.widgetId === `@test/${spec.key}` && view.widgetDef?.url === widgetFixtureUrl(spec.key) &&
        view.url == null), "witness_widget_native_identity_or_access_wrong");
    const tableRef = tableRefFor(spec.tableId);
    const mappings = Object.fromEntries(Object.entries(spec.columnsMapping).map(([slot, columnId]) =>
      [slot, columnId === null ? null : columnRefFor(tableRef, columnId)]));
    assertThat(JSON.stringify(view.columnsMapping) === JSON.stringify(mappings),
      "witness_widget_native_column_mappings_wrong:" + spec.key);
    if (spec.key === "assignment-assistant") {
      const tableBindings = Object.fromEntries(Object.entries(assignmentReferences.tables).map(([slot, tableId]) =>
        [slot, tableRefFor(tableId)]));
      const columnBindings = Object.fromEntries(Object.entries(assignmentOption.columnSlots).map(([slot, table]) => {
        const tableRef = tableBindings[table]!;
        return [slot, {tableRef, columnRef: columnRefFor(tableRef,
          assignmentReferences.columns[slot as keyof typeof assignmentReferences.columns])}];
      }));
      assertThat(JSON.stringify(view.widgetOptions?.[assignmentOption.key]) === JSON.stringify({
        ...assignmentOption.defaults, version: assignmentOption.version,
        tables: tableBindings, bindings: columnBindings
      }), "witness_widget_assignment_binding_wrong");
    } else {
      assertThat(JSON.stringify(view.widgetOptions ?? null) === JSON.stringify(spec.optionsPatch ?? null),
        "witness_widget_native_literal_options_wrong:" + spec.key);
    }
    await callTool(bridge, "grist_change_ui", {
      action: "update_widget", documentId, pageId: Number(after!.fields.parentId), widgetId: before.id,
      update: {customWidgetSettings: {access: spec.access,
        ...(!qualifyLiveWidgets && !spec.direct ? {confirmDataAccess: true} : {})}}
    });
  }
  const activeSections = await metadata("_grist_Views_section");
  for (const before of configuredSections) {
    const after = activeSections.find(row => row.id === before.id);
    const spec = installed.get(before.id);
    if (!spec) {
      assertThat(JSON.stringify(after) === JSON.stringify(before), "witness_widget_access_changed_unrelated_section");
      continue;
    }
    const beforeOptions = JSON.parse(String(before.fields.options));
    const expectedOptions = {...beforeOptions,
      customView: JSON.stringify({...JSON.parse(beforeOptions.customView), access: spec.access})};
    assertThat(JSON.stringify(after) === JSON.stringify({...before,
      fields: {...before.fields, options: JSON.stringify(expectedOptions)}}),
      "witness_widget_native_data_access_wrong:" + spec.key);
  }
  console.log("from-empty witness: five widget mappings, assignment references, literal settings and approved access: PASS");
  // Close the source-derived reciprocal cursor pairs using registered widget URLs.
  for (const spec of witnessWidgets.filter(widget => widget.reciprocal)) {
    const pageIndex = pages.findIndex(page => page.name === spec.page);
    const pageSpec = pages[pageIndex]!;
    const actual = first[pageIndex]!;
    const customIndex = pageSpec.widgets.findIndex(widget => widget.key === spec.section);
    const sourceKey = pageSpec.widgets[customIndex]?.source;
    const sourceIndex = pageSpec.widgets.findIndex(widget => widget.key === sourceKey);
    assertThat(customIndex >= 0 && sourceIndex >= 0 &&
      pageSpec.widgets[sourceIndex]?.type === "record", "witness_cursor_pair_target_missing");
    const customId = actual.widgetIds[customIndex]!, gridId = actual.widgetIds[sourceIndex]!;
    const request = {action: "update_widget", documentId, pageId: actual.pageId};
    const before = await metadata("_grist_Views_section");
    const custom = before.find(row => row.id === customId);
    const grid = before.find(row => row.id === gridId);
    assertThat(custom?.fields.linkSrcSectionRef === gridId &&
      grid?.fields.linkSrcSectionRef === 0 &&
      JSON.parse(JSON.parse(String(custom?.fields.options)).customView).access === spec.access,
      "witness_cursor_pair_precondition_wrong");
    const close = {...request, widgetId: gridId,
      update: {selectBy: {sourceWidgetId: customId, trustedSourceKey: spec.key}}};
    await callTool(bridge, "grist_change_ui", close);
    const after = await metadata("_grist_Views_section");
    const expected = before.map(row => row.id === gridId ?
      {...row, fields: {...row.fields, linkSrcSectionRef: customId, linkSrcColRef: 0, linkTargetColRef: 0}} : row);
    assertThat(JSON.stringify(after) === JSON.stringify(expected), "witness_cursor_pair_native_state_wrong");
    await callTool(bridge, "grist_change_ui", close);
    await callTool(bridge, "grist_change_ui", {
      ...request, widgetId: customId, update: {selectBy: {sourceWidgetId: gridId}}
    });
    assertThat(JSON.stringify(await metadata("_grist_Views_section")) === JSON.stringify(after),
      "witness_cursor_pair_replay_changed_state");
  }
  const linkedSections = await metadata("_grist_Views_section");
  const attached = new Set(first.flatMap(page => page.widgetIds));
  assertThat(linkedSections.filter(row => attached.has(row.id) &&
    Number(row.fields.linkSrcSectionRef) > 0).length === 22, "witness_full_link_count_wrong");
  console.log("from-empty stage topology: 9 base tables, 15 named pages, 46 sections (5 configured Custom), 22 native links including 2 reciprocal Custom pairs, nested page layouts and no-write layout replay: PASS");
  // Publication is deliberately confined to this disposable native fixture.
  // No source share key or URL is used, and no public key enters a tool result.
  const formTarget = (tableId: string) => {
    const index = pages.findIndex(page => page.widgets.some(widget =>
      widget.type === "form" && widget.tableId === tableId));
    assertThat(index >= 0, "stage_topology_form_page_missing");
    const widgetIndex = pages[index]!.widgets.findIndex(widget =>
      widget.type === "form" && widget.tableId === tableId);
    return {pageId: first[index]!.pageId, widgetId: first[index]!.widgetIds[widgetIndex]!};
  };
  const structureForm = formTarget("Structures_de_stage");
  const stageForm = formTarget("Stages");
  for (const [target, spec] of [
    [structureForm, formSpecs.Structures_de_stage!], [stageForm, formSpecs.Stages!]
  ] as const) {
    const preview = await gristApi(context.baseUrl, context.ownerKey,
      path + "/forms/" + target.widgetId) as {
        formFieldsById: Record<string, {colId: string}>;
      };
    const actual = Object.values(preview.formFieldsById).map(field => field.colId);
    assertThat(actual.length === spec.columns.length &&
      spec.columns.every(column => actual.includes(column)),
      "stage_topology_native_form_bindings_wrong");
  }
  const publish = (target: {pageId: number; widgetId: number}) =>
    callTool(bridge, "grist_change_ui", {
      action: "publish_form", documentId, ...target, confirmPublic: true
    }) as Promise<{changed: boolean; persistedPublicationIntentVerified: boolean}>;
  const structurePublished = await publish(structureForm);
  assertThat(structurePublished.changed && structurePublished.persistedPublicationIntentVerified,
    "stage_topology_structure_publication_failed");
  const layout = formLayout(formSpecs.Stages!);
  const linkForms = () => callTool(bridge, "grist_change_ui", {
    action: "update_form_layout", documentId, ...stageForm,
    layout: {...layout, confirmPublicLink: true, children: layout.children.map(node =>
      node.type === "section" ? {...node, children: [
        ...node.children!.slice(0, 2),
        {type: "form_link", label: "formulaire", prefix: "Vous pouvez ajouter votre structure de stage via ce ",
          targetPageId: structureForm.pageId, targetWidgetId: structureForm.widgetId},
        ...node.children!.slice(2)
      ]} : node)}
  }) as Promise<{changed: boolean; persistedLayoutVerified: boolean}>;
  const linked = await linkForms();
  const stagePublished = await publish(stageForm);
  const linkedReplay = await linkForms();
  assertThat(linked.changed && linked.persistedLayoutVerified &&
    stagePublished.changed && stagePublished.persistedPublicationIntentVerified &&
    !linkedReplay.changed && linkedReplay.persistedLayoutVerified &&
    !(await publish(structureForm)).changed && !(await publish(stageForm)).changed,
    "stage_topology_public_forms_not_reconciled");
  const publishedSections = await metadata("_grist_Views_section");
  const source = publishedSections.find(section => section.id === stageForm.widgetId);
  const nativeForm = JSON.parse(String(source?.fields.layoutSpec)) as {
    children: Array<{children?: Array<{text?: string}>}>;
  };
  const link = /^Vous pouvez ajouter votre structure de stage via ce \[formulaire\]\(\/forms\/([a-zA-Z0-9_-]{1,100})\/([1-9]\d*)\)$/
    .exec(nativeForm.children[2]?.children?.[2]?.text ?? "");
  assertThat(link && Number(link[2]) === structureForm.widgetId,
    "stage_topology_public_form_link_wrong");
  assertThat(![linked, linkedReplay, structurePublished, stagePublished]
    .some(result => JSON.stringify(result).includes(link![1]!)),
    "stage_topology_public_form_key_exposed");
  // Native layout, not the Gia response, is the oracle for the exact source text and order.
  for (const [target, spec] of [[structureForm, formSpecs.Structures_de_stage!],
    [stageForm, formSpecs.Stages!]] as const) {
    const section = publishedSections.find(row => row.id === target.widgetId);
    const native = JSON.parse(String(section?.fields.layoutSpec)) as {
      children: Array<{type: string; text?: string; alignment?: string; children?: Array<{type: string; leaf?: number}>}>;
      submitText?: string; successText?: string;
    };
    assertThat(native.children.length === 4 &&
      native.children[0]?.text === spec.title && native.children[0]?.alignment === "center" &&
      native.children[1]?.text === spec.description && native.children[1]?.alignment === "center" &&
      native.children[3]?.type === "Submit" &&
      native.submitText === spec.submitText && native.successText === spec.successText,
      "stage_topology_source_form_prose_wrong");
    const preview = await gristApi(context.baseUrl, context.ownerKey, path + "/forms/" + target.widgetId) as {
      formFieldsById: Record<string, {colId: string}>;
    };
    const order = native.children[2]?.children?.filter(node => node.type === "Field")
      .map(node => preview.formFieldsById[String(node.leaf)]?.colId);
    assertThat(JSON.stringify(order) === JSON.stringify(spec.columns),
      "stage_topology_source_form_field_order_wrong");
  }
  const publicPath = "/api/s/" + link![1]!;
  const anonymous = (targetPath: string, body?: unknown) => fetch(
    new URL(targetPath, context.baseUrl), {
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000),
      ...(body === undefined ? {} : {method: "POST",
        headers: {"content-type": "application/json"}, body: JSON.stringify(body)})
    }).catch(() => {throw new Error("Synthetic anonymous Form request failed.");});
  const publicPreview = await anonymous(publicPath + "/forms/" + structureForm.widgetId);
  assertThat(publicPreview.ok, "stage_topology_structure_form_preview_denied");
  const fields = await publicPreview.json() as {
    formFieldsById: Record<string, {colId: string}>;
  };
  const actual = Object.values(fields.formFieldsById).map(field => field.colId);
  assertThat(actual.length === 8 && formSpecs.Structures_de_stage!.columns
    .every(column => actual.includes(column)), "stage_topology_public_form_bindings_wrong");
  const submitted = "Structure fictive soumise";
  const sent = await anonymous(publicPath + "/tables/Structures_de_stage/records",
    {records: [{fields: {Nom_usuel: submitted, Adresse: "Adresse fictive"}}]});
  await sent.body?.cancel();
  assertThat(sent.ok, "stage_topology_structure_submission_failed");
  const saved = await metadata("Structures_de_stage");
  assertThat(saved.filter(row => row.fields.Nom_usuel === submitted &&
    row.fields.Adresse === "Adresse fictive" && row.fields.Statut === "à vérifier").length === 1,
    "stage_topology_structure_submission_missing_default");
  console.log("from-empty stage topology: 8/3 Form fields, native layout replay, linked public Forms and anonymous structure submission: PASS");
  // Obtain the second disposable native capability without returning it via MCP.
  const pageRows = await metadata("_grist_Pages");
  const shareRows = await metadata("_grist_Shares");
  const stagePages = pageRows.filter(page => page.fields.viewRef === stageForm.pageId);
  const share = shareRows.find(row => row.id === stagePages[0]?.fields.shareRef);
  assertThat(stagePages.length === 1 && typeof share?.fields.linkId === "string",
    "stage_topology_stage_share_missing");
  const doc = await gristApi(context.baseUrl, context.ownerKey, path) as Record<string, unknown>;
  const worker = await gristApi(context.baseUrl, context.ownerKey,
    "/api/worker/" + encodeURIComponent(documentId));
  const stageKey = await readOwnerFormShareKey(context.baseUrl, doc, worker,
    documentId, String(share?.fields.linkId), context.ownerKey);
  assertThat(stageKey !== link![1], "stage_topology_form_shares_not_distinct");
  const stagePublicPath = "/api/s/" + stageKey;
  const stagePreview = await anonymous(stagePublicPath + "/forms/" + stageForm.widgetId);
  assertThat(stagePreview.ok, "stage_topology_stage_form_preview_denied");
  const stageFields = await stagePreview.json() as {formFieldsById: Record<string, {colId: string}>};
  const stageBindings = Object.values(stageFields.formFieldsById).map(field => field.colId);
  assertThat(stageBindings.length === 3 && formSpecs.Stages!.columns.every(id => stageBindings.includes(id)),
    "stage_topology_stage_public_form_bindings_wrong");
  // Seed a second student through Gia and approve the existing synthetic structure.
  const secondStudent = await callTool(bridge, "grist_add_records", {
    action: "ensure_record", documentId, tableId: "Eleves", keyColumnId: "Cle",
    record: {fields: {Cle: "synthetique-form-eleve", Nom: "Test", Prenom: "Second",
      Classe: recordIds.get("Classes")}}
  }) as {recordId: number; persistedRecordVerified: boolean};
  assertThat(secondStudent.persistedRecordVerified, "stage_topology_second_student_missing");
  await callTool(bridge, "grist_change_records", {
    action: "update", documentId, tableId: "Structures_de_stage",
    records: [{id: recordIds.get("Structures_de_stage"), fields: {Statut: "validé"}}]
  });
  const stageFieldsToSubmit = {Eleve: secondStudent.recordId,
    Structure_de_stage: recordIds.get("Structures_de_stage"), Periode: recordIds.get("Periodes_de_stage")};
  const stageSent = await anonymous(stagePublicPath + "/tables/Stages/records",
    {records: [{fields: stageFieldsToSubmit}]});
  await stageSent.body?.cancel();
  assertThat(stageSent.ok, "stage_topology_stage_submission_failed");
  const stageRows = await metadata("Stages");
  const submittedStage = stageRows.filter(row => row.fields.Eleve === secondStudent.recordId);
  assertThat(stageRows.length === 2 && submittedStage.length === 1 &&
    submittedStage[0]?.fields.Structure_de_stage === stageFieldsToSubmit.Structure_de_stage &&
    submittedStage[0]?.fields.Periode === stageFieldsToSubmit.Periode &&
    submittedStage[0]?.fields.Classe === recordIds.get("Classes") &&
    submittedStage[0]?.fields.Structure_de_stage_Statut === "validé",
    "stage_topology_stage_submission_not_persisted");
  for (const [publicBase, tableId, foreignFormId] of [
    [publicPath, "Structures_de_stage", stageForm.widgetId],
    [stagePublicPath, "Stages", structureForm.widgetId]
  ] as const) {
    const response = await anonymous(publicBase + "/tables/" + tableId + "/records");
    if (response.ok) {
      assertThat(recordsFrom(await response.json()).length === 0,
        "stage_topology_public_rows_disclosed");
    } else {
      await response.body?.cancel();
      assertThat(response.status === 403 || response.status === 404,
        "stage_topology_public_row_privacy_unverified");
    }
    const foreign = await anonymous(publicBase + "/forms/" + foreignFormId);
    await foreign.body?.cancel();
    assertThat(foreign.status === 403 || foreign.status === 404,
      "stage_topology_cross_form_share_allowed");
  }
  console.log("from-empty stage topology: locale/timezone, conditional styles, both anonymous submissions and native public-row/cross-form denials: PASS");

  // Reuse the same bounded synthetic role policy on the actual full topology,
  // including its already-published Forms. No source identity or ACL is copied.
  const ensureWitnessRow = async (tableId: string, fields: Record<string, unknown>) => {
    const result = await callTool(bridge, "grist_add_records", {
      action: "ensure_record", documentId, tableId, keyColumnId: "Cle", record: {fields}
    }) as {recordId: number; persistedRecordVerified: boolean};
    assertThat(result.recordId > 0 && result.persistedRecordVerified, "full_witness_role_seed_failed");
    return result.recordId;
  };
  const updateWitnessRow = (tableId: string, id: number, fields: Record<string, unknown>) =>
    callTool(bridge, "grist_change_records", {
      action: "update", documentId, tableId, records: [{id, fields}]
    });
  const teacherA = recordIds.get("Enseignants")!;
  const teacherB = await ensureWitnessRow("Enseignants", {
    Cle: "synthetique-enseignant-b", Nom: "Test", Prenom: "Prof B", Acces_Stages_Actif: true
  });
  const classA = recordIds.get("Classes")!;
  const classB = await ensureWitnessRow("Classes", {
    Cle: "synthetique-classe-b", Classe: "Classe B", Professeur_principal: teacherA
  });
  const periodB = await ensureWitnessRow("Periodes_de_stage", {
    Cle: "synthetique-periode-b", Numero: "1", Classe: classB
  });
  const studentC = await ensureWitnessRow("Eleves", {
    Cle: "synthetique-eleve-c", Nom: "Test", Prenom: "Troisième", Classe: classB
  });
  const stageA = recordIds.get("Stages")!;
  const stageB = submittedStage[0]!.id;
  await updateWitnessRow("Stages", stageB, {Suivi_par: teacherB});
  await configureSyntheticStagePolicy(bridge, documentId);

  // Qualify the native Owner-only schema guard on this same application.
  // The raw native action is only an adversarial authenticated test probe,
  // never a new Gia action or a means of constructing witness schema.
  const schemaProbe = (columnId: string) => gristStatus(context.baseUrl,
    context.teacherAKey, path + "/apply", {
      method: "POST", body: JSON.stringify([
        ["AddColumn", "Verrou", columnId, {type: "Text"}]
      ])
    });
  const beforeProbe = "SchemaProbeBeforeGuard";
  const deniedProbe = "SchemaProbeDenied";
  const ownerProbe = "SchemaProbeOwner";
  const removeProbe = (columnId: string) => callTool(bridge, "grist_change_structure", {
    action: "delete_columns", documentId, tableId: "Verrou", columnIds: [columnId]
  });
  const probeColumns = async () => {
    const tables = await metadata("_grist_Tables");
    const lockTable = tables.find(row => row.fields.tableId === "Verrou");
    assertThat(lockTable, "full_witness_schema_probe_table_missing");
    return (await metadata("_grist_Tables_column"))
      .filter(row => row.fields.parentId === lockTable.id);
  };
  const beforeColumns = await probeColumns();
  assertThat(await schemaProbe(beforeProbe) === 200,
    "full_witness_schema_guard_editor_baseline_denied");
  assertThat((await probeColumns()).some(row => row.fields.colId === beforeProbe),
    "full_witness_schema_guard_editor_baseline_not_persisted");
  await removeProbe(beforeProbe);
  const beforeRules = await metadata("_grist_ACLRules");
  const guard = () => callTool(bridge, "grist_change_structure", {
    action: "ensure_owner_schema_guard", documentId, confirmSchemaRestriction: true
  }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean;
    effectiveEnforcementVerified: boolean}>;
  let guarded: Awaited<ReturnType<typeof guard>>;
  try {
    guarded = await guard();
  } catch (error) {
    const after = await metadata("_grist_ACLRules");
    const resources = await metadata("_grist_ACLResources");
    const defaultIds = resources.filter(row => row.fields.tableId === "*" && row.fields.colIds === "*").map(row => row.id);
    const describe = (row: typeof after[number]) => ({
      id: row.id, resource: row.fields.resource, position: row.fields.rulePos,
      guard: row.fields.aclFormula === "user.Access != OWNER" && row.fields.permissionsText === "-S",
      changedFields: Object.keys(row.fields).filter(key =>
        JSON.stringify(row.fields[key]) !== JSON.stringify(beforeRules.find(previous => previous.id === row.id)?.fields[key]))
    });
    console.error("full_witness_schema_guard_native_diagnostic", JSON.stringify({
      defaultIds, before: beforeRules.map(describe), after: after.map(describe),
      guardParsed: after.filter(row => row.fields.aclFormula === "user.Access != OWNER" && row.fields.permissionsText === "-S")
        .map(row => row.fields.aclFormulaParsed)
    }));
    throw error;
  }
  const guardReplay = await guard();
  assertThat(guarded.changed && guarded.persistedDefinitionVerified &&
    !guarded.effectiveEnforcementVerified && !guardReplay.changed &&
    guardReplay.persistedDefinitionVerified, "full_witness_schema_guard_not_reconciled");
  const afterRules = await metadata("_grist_ACLRules");
  assertThat(afterRules.length === beforeRules.length + 1 &&
    afterRules.filter(row => row.fields.aclFormula === "user.Access != OWNER" &&
      row.fields.permissionsText === "-S").length === 1 &&
    beforeRules.every(original => afterRules.some(row =>
      row.id === original.id && JSON.stringify(row.fields) === JSON.stringify(original.fields))),
    "full_witness_schema_guard_changed_unrelated_policy");
  assertThat(await schemaProbe(deniedProbe) === 403,
    "full_witness_schema_guard_editor_not_denied");
  const ownerColumn = await callTool(bridge, "grist_add_structure", {
    action: "ensure_columns", documentId, tableId: "Verrou",
    columns: [{id: ownerProbe, fields: {type: "Text", isFormula: false}}]
  }) as {changed: boolean; persistedSchemaVerified: boolean};
  assertThat(ownerColumn.changed && ownerColumn.persistedSchemaVerified &&
    (await probeColumns()).some(row => row.fields.colId === ownerProbe),
    "full_witness_schema_guard_owner_write_denied");
  await removeProbe(ownerProbe);
  const afterColumns = await probeColumns();
  assertThat(afterColumns.length === beforeColumns.length &&
    beforeColumns.every(original => afterColumns.some(row =>
      row.id === original.id && JSON.stringify(row.fields) === JSON.stringify(original.fields))),
    "full_witness_schema_guard_probe_not_cleaned");
  console.log("from-empty full witness: Owner-only schema guard replay, editor schema denial, Owner schema write and preservation: PASS");

  // Submit via the same public capability AFTER the ACL installation. The
  // document remains disposable; the owner verifies persistence separately.
  const thirdSubmission = await anonymous(stagePublicPath + "/tables/Stages/records", {
    records: [{fields: {Eleve: studentC, Structure_de_stage: recordIds.get("Structures_de_stage"),
      Periode: periodB}}]
  });
  await thirdSubmission.body?.cancel();
  assertThat(thirdSubmission.ok, "full_witness_form_submission_after_acl_denied");
  const afterAcl = await metadata("Stages");
  const third = afterAcl.filter(row => row.fields.Eleve === studentC);
  assertThat(afterAcl.length === 3 && third.length === 1 &&
    third[0]?.fields.Classe === classB && third[0]?.fields.Periode === periodB,
    "full_witness_form_after_acl_not_persisted");
  const stageC = third[0]!.id;
  await updateWitnessRow("Stages", stageC, {Suivi_par: teacherA});

  const stagePath = path + "/tables/Stages/records";
  const rolePath = path + "/tables/Enseignants/records";
  const roleContext = {...context, stageDocId: documentId};
  const expectStageIds = async (key: string, expected: number[]) => {
    const status = await gristStatus(context.baseUrl, key, stagePath, {method: "GET"});
    if (expected.length === 0 && status === 403) return;
    assertThat(status === 200, "full_witness_role_read_status:" + status);
    const rows = recordsFrom(await gristApi(context.baseUrl, key, stagePath));
    const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);
    assertThat(JSON.stringify(sorted(rows.map(row => row.id))) === JSON.stringify(sorted(expected)),
      "full_witness_role_scope_wrong");
  };
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageB]);
  const ownEdit = await updateStage(roleContext, context.teacherAKey, stageA,
    {Commentaire: "Trace synthétique autorisée"});
  assertThat(ownEdit >= 200 && ownEdit < 300, "full_witness_own_stage_update_denied");
  assertThat(await updateStage(roleContext, context.teacherAKey, stageB,
    {Commentaire: "Écriture interdite"}) === 403, "full_witness_foreign_stage_update_allowed");
  assertThat(await updateStage(roleContext, context.teacherAKey, stageA,
    {Suivi_par: teacherB}) === 403, "full_witness_stage_reassignment_allowed");
  assertThat(await gristStatus(context.baseUrl, context.teacherBKey, rolePath, {
    method: "PATCH", body: JSON.stringify({records: [{id: teacherB, fields: {Acces_Direction: true}}]})
  }) === 403, "full_witness_self_promotion_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Classes_PP: ["L", classA]});
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  assertThat(await updateStage(roleContext, context.teacherBKey, stageA,
    {Commentaire: "PP lecture seulement"}) === 403, "full_witness_pp_foreign_update_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
  await expectStageIds(context.teacherBKey, [stageA, stageB, stageC]);
  await updateWitnessRow("Enseignants", teacherB, {Acces_Stages_Actif: false});
  await expectStageIds(context.teacherBKey, []);
  assertThat(await updateStage(roleContext, context.teacherBKey, stageB,
    {Commentaire: "Accès désactivé"}) === 403, "full_witness_inactive_update_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Acces_Stages_Actif: true, Acces_Direction: false});
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  // Recheck public-row confidentiality under the installed role policy.
  const afterPolicyPublic = await anonymous(stagePublicPath + "/tables/Stages/records");
  if (afterPolicyPublic.ok) {
    assertThat(recordsFrom(await afterPolicyPublic.json()).length === 0,
      "full_witness_public_rows_disclosed_after_acl");
  } else {
    await afterPolicyPublic.body?.cancel();
    assertThat(afterPolicyPublic.status === 403 || afterPolicyPublic.status === 404,
      "full_witness_public_row_privacy_unverified_after_acl");
  }
  console.log("from-empty full witness: native authenticated teacher, class PP, direction, disabled role and public Form coexistence: PASS");

  // The disposable home database supplies an existing org member with no
  // inherited document role. Only Gia changes this member's document access.
  // This identity has no Personnel row and must not bypass stage ACLs.
  const recipient = "test-witness-recipient@example.invalid";
  const recipientKey = await createTestApiKey(context.baseUrl, recipient, "Witness recipient");
  const nativeDoc = await gristApi(context.baseUrl, context.ownerKey, path) as {
    workspace?: {org?: {id?: number}}
  };
  const orgId = nativeDoc.workspace?.org?.id;
  assertThat(Number.isSafeInteger(orgId) && (orgId ?? 0) > 0,
    "full_witness_share_org_missing");
  await gristApi(context.baseUrl, context.ownerKey, "/api/orgs/" + orgId + "/access", {
    method: "PATCH", body: JSON.stringify({delta: {users: {[recipient]: "members"}}})
  });
  type AccessSnapshot = {
    users: Array<{email?: string; id?: number; access?: string | null;
      parentAccess?: string | null; isMember?: boolean}>;
    maxInheritedRole?: string | null
  };
  const access = () => gristApi(context.baseUrl, context.ownerKey, path + "/access") as Promise<AccessSnapshot>;
  const initialAccess = await access();
  const originalRecipient = initialAccess.users.find(user => user.email === recipient);
  assertThat(originalRecipient?.isMember === true && originalRecipient.access === null &&
    originalRecipient.parentAccess == null && Number.isSafeInteger(originalRecipient.id) &&
    (originalRecipient.id ?? 0) > 0, "full_witness_share_recipient_not_eligible");
  const unrelated = (snapshot: AccessSnapshot) => JSON.stringify(snapshot.users
    .filter(user => user.email !== recipient).sort((a, b) => (a.id ?? 0) - (b.id ?? 0)));
  const assertAccess = async (role: "viewers" | "editors" | null) => {
    const snapshot = await access();
    const target = snapshot.users.find(user => user.email === recipient);
    assertThat(role === null && !target || target?.id === originalRecipient.id &&
      target?.access === role && target?.parentAccess == null, "full_witness_share_target_wrong");
    assertThat(snapshot.maxInheritedRole === initialAccess.maxInheritedRole &&
      unrelated(snapshot) === unrelated(initialAccess), "full_witness_share_unrelated_changed");
  };
  const grant = () => callTool(bridge, "grist_change_structure", {
    action: "grant_document_user", documentId, email: recipient, role: "viewers"
  }) as Promise<{changed: boolean; persistedGrantVerified: boolean}>;
  const changeRole = (expectedRole: "viewers" | "editors", role: "viewers" | "editors") =>
    callTool(bridge, "grist_change_structure", {
      action: "change_document_user_role", documentId, email: recipient, expectedRole, role,
      confirmRoleChange: true
    }) as Promise<{changed: boolean; persistedRoleVerified: boolean}>;
  const revoke = () => callTool(bridge, "grist_change_structure", {
    action: "revoke_document_user", documentId, email: recipient, expectedRole: "viewers",
    confirmRevocation: true
  }) as Promise<{changed: boolean; persistedRevocationVerified: boolean}>;
  const structurePath = path + "/tables/Structures_de_stage/records";
  const structureId = recordIds.get("Structures_de_stage")!;
  const writeStructure = (label: string) => gristStatus(context.baseUrl, recipientKey, structurePath, {
    method: "PATCH", body: JSON.stringify({records: [{id: structureId, fields: {Adresse: label}}]})
  });
  const assertNoDocumentRead = async () => {
    const status = await gristStatus(context.baseUrl, recipientKey, structurePath, {method: "GET"});
    assertThat(status === 403 || status === 404, "full_witness_share_ungranted_read_allowed");
  };
  await assertNoDocumentRead();
  const granted = await grant();
  assertThat(granted.changed && granted.persistedGrantVerified && !(await grant()).changed,
    "full_witness_share_grant_not_reconciled");
  await assertAccess("viewers");
  // A fresh direct role may be visible to the home database before a doc
  // worker forgets its earlier negative authorization. Probe only reads;
  // never retry the grant. The disposable fixture's 10 s polling budget
  // is an experimental limit, not a production enforcement guarantee.
  const started = Date.now();
  let workerRead = await gristStatus(context.baseUrl, recipientKey, structurePath, {method: "GET"});
  while (workerRead === 403 && Date.now() - started < 10_000) {
    await new Promise(resolve => setTimeout(resolve, 250));
    workerRead = await gristStatus(context.baseUrl, recipientKey, structurePath, {method: "GET"});
  }
  const homeRead = await gristStatus(context.baseUrl, recipientKey, path, {method: "GET"});
  console.log("full_witness_share_grant_propagation:" + homeRead + ":" + workerRead + ":" +
    (Date.now() - started));
  assertThat(homeRead === 200 && workerRead === 200,
    "full_witness_share_viewer_effect_not_verified");
  const visibleStructures = recordsFrom(await gristApi(context.baseUrl, recipientKey, structurePath));
  assertThat(visibleStructures.some(row => row.id === structureId),
    "full_witness_share_viewer_read_denied");
  await expectStageIds(recipientKey, []);
  assertThat(await writeStructure("Interdit lecteur") === 403, "full_witness_share_viewer_write_allowed");

  const promoted = await changeRole("viewers", "editors");
  assertThat(promoted.changed && promoted.persistedRoleVerified &&
    !(await changeRole("viewers", "editors")).changed, "full_witness_share_role_not_reconciled");
  await assertAccess("editors");
  const editorLabel = "Adresse synthétique modifiée";
  const promotionStarted = Date.now();
  let editorWrite = await writeStructure(editorLabel);
  // The fixture retries only a definitive authorization refusal, never an
  // uncertain write. Stop on the first successful or unexpected response.
  while (editorWrite === 403 && Date.now() - promotionStarted < 10_000) {
    await new Promise(resolve => setTimeout(resolve, 250));
    editorWrite = await writeStructure(editorLabel);
  }
  console.log("full_witness_share_promotion_propagation:" + editorWrite + ":" +
    (Date.now() - promotionStarted));
  assertThat(editorWrite >= 200 && editorWrite < 300, "full_witness_share_editor_write_denied");
  await expectStageIds(recipientKey, []);
  assertThat(await updateStage(roleContext, recipientKey, stageA,
    {Commentaire: "Interdit sans attribut"}) === 403, "full_witness_share_editor_bypassed_acl");
  const restored = await changeRole("editors", "viewers");
  assertThat(restored.changed && restored.persistedRoleVerified &&
    !(await changeRole("editors", "viewers")).changed, "full_witness_share_downgrade_not_reconciled");
  await assertAccess("viewers");
  // Grist 1.7.19 caches effective authorization for a nominal 5000 ms
  // (HomeDBManager.getDocAuthCached), independently of persisted shares.
  // The owner explicitly selected delayed native enforcement qualification.
  // Preserve the immediate probe as evidence, not an instant-revocation PASS.
  // The fixed 6 s interval is fixture-only, not a Gia runtime delay or SLA.
  const staleMarker = "Modification synthétique pendant propagation";
  const downgradeStarted = Date.now();
  const downgradeStatus = await writeStructure(staleMarker);
  const staleWriteAccepted = downgradeStatus >= 200 && downgradeStatus < 300;
  console.log("full_witness_share_immediate_downgrade_status:" + downgradeStatus +
    ":" + (Date.now() - downgradeStarted));
  assertThat(staleWriteAccepted || downgradeStatus === 403,
    "full_witness_share_unexpected_downgrade_status");
  const readAddress = async () => (await metadata("Structures_de_stage"))
    .find(row => row.id === structureId)?.fields.Adresse;
  assertThat(await readAddress() === (staleWriteAccepted ? staleMarker : editorLabel),
    "full_witness_share_immediate_write_effect_wrong");
  await new Promise(resolve => setTimeout(resolve, 6_000));
  const settledDowngrade = await writeStructure("Interdit après propagation");
  console.log("full_witness_share_settled_downgrade_status:" + settledDowngrade +
    ":" + (Date.now() - downgradeStarted));
  assertThat(settledDowngrade === 403, "full_witness_share_downgrade_not_enforced_after_propagation");
  assertThat(await readAddress() === (staleWriteAccepted ? staleMarker : editorLabel),
    "full_witness_share_denied_write_changed_state");
  if (staleWriteAccepted) {
    await updateWitnessRow("Structures_de_stage", structureId, {Adresse: editorLabel});
  }
  // Prove the downgraded identity still has viewer access (and no protected
  // stage access); this also warms the native authorization cache for revoke.
  const downgradedRows = recordsFrom(await gristApi(context.baseUrl, recipientKey, structurePath));
  assertThat(downgradedRows.some(row => row.id === structureId),
    "full_witness_share_downgraded_viewer_read_denied");
  await expectStageIds(recipientKey, []);

  const revoked = await revoke();
  assertThat(revoked.changed && revoked.persistedRevocationVerified,
    "full_witness_share_revocation_not_verified");
  await assertAccess(null);
  const revocationStarted = Date.now();
  const immediateRevocation = await gristStatus(context.baseUrl, recipientKey, structurePath, {method: "GET"});
  console.log("full_witness_share_immediate_revocation_status:" + immediateRevocation +
    ":" + (Date.now() - revocationStarted));
  assertThat([200, 403, 404].includes(immediateRevocation),
    "full_witness_share_unexpected_revocation_status");
  await new Promise(resolve => setTimeout(resolve, 6_000));
  const settledRevocation = await gristStatus(context.baseUrl, recipientKey, structurePath, {method: "GET"});
  console.log("full_witness_share_settled_revocation_status:" + settledRevocation +
    ":" + (Date.now() - revocationStarted));
  assertThat(settledRevocation === 403 || settledRevocation === 404,
    "full_witness_share_revocation_not_enforced_after_propagation");
  const revokedWrite = await writeStructure("Interdit après révocation");
  assertThat(revokedWrite === 403 || revokedWrite === 404,
    "full_witness_share_revoked_write_allowed");
  await assertAccess(null);
  const persistedStructures = await metadata("Structures_de_stage");
  assertThat(persistedStructures.find(row => row.id === structureId)?.fields.Adresse === editorLabel,
    "full_witness_share_denied_write_changed_state");
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  console.log("from-empty full witness: persisted direct sharing, authenticated access/ACL isolation and delayed native restrictions: PASS; immediate enforcement NOT QUALIFIED");

  // Apply three source-derived ordinary table policies only after the
  // independent document-share propagation experiment, whose editor probe
  // deliberately required an otherwise writable table. The final witness
  // uses the stricter policies. The synthetic Personnel lookup remains Email.
  const owner = {kind: "user_access", operator: "equals", role: "owner"};
  const direction = {kind: "all", conditions: [
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"},
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Direction"}
  ]};
  const everyone = {kind: "everyone"};
  const all = {read: "allow", create: "allow", update: "allow", delete: "allow"};
  const readOnly = {read: "allow", create: "deny", update: "deny", delete: "deny"};
  const none = {read: "deny", create: "deny", update: "deny", delete: "deny"};
  const referencePolicies = ["Structures_de_stage", "Activites", "Verrou"].map(tableId => ({
    tableId, rules: [
      {condition: owner, permissions: all},
      {condition: direction, permissions: tableId === "Verrou" ? readOnly : all},
      {condition: everyone, permissions: tableId === "Verrou" ? none : readOnly}
    ]
  }));
  const compactFormula = (value: unknown) => String(value).replace(/[\s()]/g, "");
  for (const {tableId, rules} of referencePolicies) {
    const ensure = () => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "ensure", target: {tableId}, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const applied = await ensure();
    const replay = await ensure();
    assertThat(applied.changed && applied.persistedDefinitionVerified &&
      !replay.changed && replay.persistedDefinitionVerified, "witness_reference_acl_not_reconciled:" + tableId);
    const resources = (await metadata("_grist_ACLResources"))
      .filter(row => row.fields.tableId === tableId && row.fields.colIds === "*");
    assertThat(resources.length === 1, "witness_reference_acl_resource_wrong:" + tableId);
    const native = (await metadata("_grist_ACLRules"))
      .filter(row => row.fields.resource === resources[0]!.id)
      .sort((a, b) => Number(a.fields.rulePos) - Number(b.fields.rulePos));
    const expected = [
      ["user.Access==OWNER", "+CRUD"],
      ["user.Personnel.Acces_Stages_Actif and user.Personnel.Acces_Direction",
        tableId === "Verrou" ? "+R-CUD" : "+CRUD"],
      ["", tableId === "Verrou" ? "-CRUD" : "+R-CUD"]
    ];
    assertThat(native.length === expected.length && native.every((rule, i) =>
      compactFormula(rule.fields.aclFormula) === compactFormula(expected[i]![0]) &&
      rule.fields.permissionsText === expected[i]![1]), "witness_reference_acl_native_wrong:" + tableId);
  }
  const readTable = async (key: string, tableId: string) => {
    const endpoint = path + "/tables/" + tableId + "/records";
    const status = await gristStatus(context.baseUrl, key, endpoint, {method: "GET"});
    if (status === 403) return [];
    assertThat(status === 200, "witness_reference_acl_read_status:" + tableId + ":" + status);
    return recordsFrom(await gristApi(context.baseUrl, key, endpoint));
  };
  const patchTable = (key: string, tableId: string, columnId: string, value: string) =>
    gristStatus(context.baseUrl, key, path + "/tables/" + tableId + "/records", {
      method: "PATCH", body: JSON.stringify({records: [{
        id: recordIds.get(tableId), fields: {[columnId]: value}
      }]})
    });

  // Source-derived student policy: table reads and narrow direction edits
  // are separate native resource groups. No source student data is used.
  const studentPP = {kind: "all", conditions: [
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"},
    {kind: "record_in_user_attribute_ref_list", operator: "in", columnId: "Classe",
      attributeName: "Personnel", attributeColumnId: "Classes_PP"}
  ]};
  const studentDirFormula = "user.Personnel.Acces_Stages_Actif and user.Personnel.Acces_Direction";
  const studentPolicies = [
    {target: {tableId: "Eleves"}, rules: [
      {condition: owner, permissions: all}, {condition: direction, permissions: readOnly},
      {condition: studentPP, permissions: readOnly}, {condition: everyone, permissions: none}
    ], expected: [["user.Access==OWNER", "+CRUD"], [studentDirFormula, "+R-CUD"],
      ["user.Personnel.Acces_Stages_Actif and rec.Classe in user.Personnel.Classes_PP", "+R-CUD"], ["", "-CRUD"]]},
    {target: {tableId: "Eleves", columnIds: ["Identite"]},
      rules: [{condition: direction, permissions: {read: "unspecified", update: "deny"}}],
      expected: [[studentDirFormula, "-U"]]},
    {target: {tableId: "Eleves", columnIds: ["Nom", "Prenom", "Sexe", "Date_de_naissance", "Classe"]},
      rules: [{condition: direction, permissions: {read: "unspecified", update: "allow"}}],
      expected: [[studentDirFormula, "+U"]]}
  ];
  for (const {target, rules, expected} of studentPolicies) {
    const ensure = () => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "ensure", target, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const first = await ensure(), replay = await ensure();
    assertThat(first.changed && first.persistedDefinitionVerified &&
      !replay.changed && replay.persistedDefinitionVerified, "witness_student_acl_not_reconciled");
    const resources = (await metadata("_grist_ACLResources")).filter(row =>
      row.fields.tableId === "Eleves" && (target.columnIds === undefined ?
        row.fields.colIds === "*" : typeof row.fields.colIds === "string" &&
        JSON.stringify(row.fields.colIds.split(",").sort()) === JSON.stringify([...target.columnIds].sort())));
    assertThat(resources.length === 1, "witness_student_acl_resource_wrong");
    const native = (await metadata("_grist_ACLRules"))
      .filter(row => row.fields.resource === resources[0]!.id)
      .sort((a, b) => Number(a.fields.rulePos) - Number(b.fields.rulePos));
    assertThat(native.length === expected.length && native.every((rule, i) =>
      compactFormula(rule.fields.aclFormula) === compactFormula(expected[i]![0]) &&
      rule.fields.permissionsText === expected[i]![1]), "witness_student_acl_native_wrong");
  }
  await updateWitnessRow("Enseignants", teacherA, {Classes_PP: ["L"]});
  await updateWitnessRow("Enseignants", teacherB, {Classes_PP: ["L", classA]});
  const studentA = recordIds.get("Eleves")!;
  const allStudents = await metadata("Eleves");
  const idsOf = (rows: Array<{id: number}>) => rows.map(row => row.id).sort((a,b) => a-b);
  const ppStudentIds = allStudents.filter(row => row.fields.Classe === classA).map(row => row.id).sort((a,b) => a-b);
  assertThat(ppStudentIds.includes(studentA) && allStudents.some(row => row.id === studentC) &&
    !ppStudentIds.includes(studentC), "witness_student_acl_seed_not_discriminating");
  assertThat((await readTable(context.teacherAKey, "Eleves")).length === 0,
    "witness_student_acl_ordinary_teacher_read_allowed");
  assertThat(JSON.stringify(idsOf(await readTable(context.teacherBKey, "Eleves"))) === JSON.stringify(ppStudentIds),
    "witness_student_acl_pp_scope_wrong");
  const beforeStudent = allStudents.find(row => row.id === studentA)!.fields;
  const readStudent = async () => (await metadata("Eleves")).find(row => row.id === studentA)!.fields;
  assertThat(await patchTable(context.teacherBKey, "Eleves", "Nom", "Interdit PP") === 403 &&
    JSON.stringify(await readStudent()) === JSON.stringify(beforeStudent),
    "witness_student_acl_pp_write_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
  assertThat(JSON.stringify(idsOf(await readTable(context.teacherBKey, "Eleves"))) === JSON.stringify(idsOf(allStudents)),
    "witness_student_acl_direction_scope_wrong");
  const studentMarker = "Nom synthétique direction";
  const studentWrite = await patchTable(context.teacherBKey, "Eleves", "Nom", studentMarker);
  const afterStudent = await readStudent();
  assertThat(studentWrite >= 200 && studentWrite < 300 && afterStudent.Nom === studentMarker,
    "witness_student_acl_direction_field_write_denied");
  assertThat(await patchTable(context.teacherBKey, "Eleves", "Cle", "cle-interdite") === 403 &&
    JSON.stringify(await readStudent()) === JSON.stringify(afterStudent),
    "witness_student_acl_direction_unlisted_field_write_allowed");
  await updateWitnessRow("Eleves", studentA, {Nom: beforeStudent.Nom});
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: false});
  assertThat(JSON.stringify(idsOf(await readTable(context.teacherBKey, "Eleves"))) === JSON.stringify(ppStudentIds),
    "witness_student_acl_direction_restriction_not_restored");
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  console.log("from-empty witness: three student ACL groups, authenticated PP/direction row scope, narrow field updates, denial preservation and replay: PASS");

  for (const [tableId, columnId] of [
    ["Structures_de_stage", "Adresse"], ["Activites", "Nom"], ["Verrou", "A"]
  ] as const) {
    const id = recordIds.get(tableId)!;
    const original = (await metadata(tableId)).find(row => row.id === id)!.fields[columnId];
    const teacherRows = await readTable(context.teacherAKey, tableId);
    assertThat(tableId === "Verrou" ? teacherRows.length === 0 : teacherRows.some(row => row.id === id),
      "witness_reference_acl_teacher_read_wrong:" + tableId);
    assertThat(await patchTable(context.teacherAKey, tableId, columnId, "Modification interdite") === 403,
      "witness_reference_acl_teacher_write_allowed:" + tableId);
    assertThat(JSON.stringify((await metadata(tableId)).find(row => row.id === id)!.fields[columnId]) ===
      JSON.stringify(original), "witness_reference_acl_denial_changed_data:" + tableId);
    await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
    assertThat((await readTable(context.teacherBKey, tableId)).some(row => row.id === id),
      "witness_reference_acl_direction_read_denied:" + tableId);
    const marker = "Modification synthétique direction";
    const changed = await patchTable(context.teacherBKey, tableId, columnId, marker);
    assertThat(tableId === "Verrou" ? changed === 403 : changed >= 200 && changed < 300,
      "witness_reference_acl_direction_write_wrong:" + tableId);
    const actual = (await metadata(tableId)).find(row => row.id === id)!.fields[columnId];
    assertThat(JSON.stringify(actual) === JSON.stringify(tableId === "Verrou" ? original : marker),
      "witness_reference_acl_direction_state_wrong:" + tableId);
    if (tableId !== "Verrou") await updateWitnessRow(tableId, id, {[columnId]: original});
    await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: false});
  }
  const finalFormName = "Structure fictive après politique";
  const finalSubmission = await anonymous(publicPath + "/tables/Structures_de_stage/records", {
    records: [{fields: {Nom_usuel: finalFormName, Adresse: "Adresse fictive"}}]
  });
  await finalSubmission.body?.cancel();
  assertThat(finalSubmission.ok && (await metadata("Structures_de_stage")).filter(row =>
    row.fields.Nom_usuel === finalFormName && row.fields.Statut === "à vérifier").length === 1,
    "witness_reference_acl_public_form_submission_failed");
  const finalPublicRows = await anonymous(publicPath + "/tables/Structures_de_stage/records");
  if (finalPublicRows.ok) {
    assertThat(recordsFrom(await finalPublicRows.json()).length === 0, "witness_reference_acl_public_rows_disclosed");
  } else {
    await finalPublicRows.body?.cancel();
    assertThat(finalPublicRows.status === 403 || finalPublicRows.status === 404,
      "witness_reference_acl_public_privacy_unverified");
  }
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  console.log("from-empty witness: three source-derived table ACL groups, no-write replay, teacher/direction native permissions and public Form coexistence: PASS");

  // Source-derived allocation policy: PP reads only its class allocations;
  // direction edits the four input columns, not computed counts.
  const assignmentA = recordIds.get("Affectation")!;
  const assignmentB = await ensureWitnessRow("Affectation", {
    Cle: "synthetique-affectation-b", Classe: classB, Periode: periodB,
    Enseignant: teacherB, Stage_a_suivre: 1
  });
  const assignmentDirFormula = "user.Personnel.Acces_Stages_Actif and user.Personnel.Acces_Direction";
  const assignmentPP = {kind: "all", conditions: [
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"},
    {kind: "record_in_user_attribute_ref_list", operator: "in", columnId: "Classe",
      attributeName: "Personnel", attributeColumnId: "Classes_PP"}
  ]};
  const allocationPolicies = [
    {target: {tableId: "Affectation"}, rules: [
      {condition: owner, permissions: all},
      {condition: direction, permissions: readOnly},
      {condition: {kind: "not", condition: {kind: "user_attribute_flag",
        attributeName: "Personnel", attributeColumnId: "Est_PP"}}, permissions: none},
      {condition: assignmentPP, permissions: readOnly},
      {condition: everyone, permissions: none}
    ], expected: [["user.Access==OWNER", "+CRUD"], [assignmentDirFormula, "+R-CUD"],
      ["not user.Personnel.Est_PP", "-CRUD"],
      ["user.Personnel.Acces_Stages_Actif and rec.Classe in user.Personnel.Classes_PP", "+R-CUD"], ["", "-CRUD"]]},
    {target: {tableId: "Affectation", columnIds: ["Classe", "Stage_a_suivre", "Enseignant", "Periode"]},
      rules: [{condition: direction, permissions: {read: "unspecified", update: "allow"}}],
      expected: [[assignmentDirFormula, "+U"]]},
    {target: {tableId: "Affectation", columnIds: ["Stages_attribues", "Reste_a_attribuer"]},
      rules: [{condition: direction, permissions: {read: "unspecified", update: "deny"}}],
      expected: [[assignmentDirFormula, "-U"]]}
  ];
  for (const {target, rules, expected} of allocationPolicies) {
    const ensure = () => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "ensure", target, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const first = await ensure(), replay = await ensure();
    assertThat(first.changed && first.persistedDefinitionVerified &&
      !replay.changed && replay.persistedDefinitionVerified, "witness_allocation_acl_not_reconciled");
    const resources = (await metadata("_grist_ACLResources")).filter(row =>
      row.fields.tableId === target.tableId && (target.columnIds === undefined ?
        row.fields.colIds === "*" : typeof row.fields.colIds === "string" &&
        JSON.stringify(row.fields.colIds.split(",").sort()) === JSON.stringify([...target.columnIds].sort())));
    assertThat(resources.length === 1, "witness_allocation_acl_resource_wrong");
    const native = (await metadata("_grist_ACLRules"))
      .filter(row => row.fields.resource === resources[0]!.id)
      .sort((a, b) => Number(a.fields.rulePos) - Number(b.fields.rulePos));
    assertThat(native.length === expected.length && native.every((rule, i) =>
      compactFormula(rule.fields.aclFormula) === compactFormula(expected[i]![0]) &&
      rule.fields.permissionsText === expected[i]![1]), "witness_allocation_acl_native_wrong");
  }
  await updateWitnessRow("Enseignants", teacherA, {Classes_PP: ["L"]});
  await updateWitnessRow("Enseignants", teacherB, {Classes_PP: ["L", classA]});
  const assignmentIds = async (key: string) =>
    (await readTable(key, "Affectation")).map(row => row.id).sort((a,b) => a-b);
  assertThat((await assignmentIds(context.teacherAKey)).length === 0,
    "witness_allocation_ordinary_teacher_read_allowed");
  assertThat(JSON.stringify(await assignmentIds(context.teacherBKey)) === JSON.stringify([assignmentA]),
    "witness_allocation_pp_scope_wrong");
  const allocationRecord = async () => (await metadata("Affectation")).find(row => row.id === assignmentA)!.fields;
  const initialAllocation = await allocationRecord();
  const patchAllocation = (key: string, fields: Record<string, unknown>) =>
    gristStatus(context.baseUrl, key, path + "/tables/Affectation/records", {
      method: "PATCH", body: JSON.stringify({records: [{id: assignmentA, fields}]})
    });
  const updatedCount = Number(initialAllocation.Stage_a_suivre) + 1;
  assertThat(await patchAllocation(context.teacherBKey, {Stage_a_suivre: updatedCount}) === 403 &&
    JSON.stringify(await allocationRecord()) === JSON.stringify(initialAllocation),
    "witness_allocation_pp_write_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
  assertThat(JSON.stringify(await assignmentIds(context.teacherBKey)) ===
    JSON.stringify([assignmentA, assignmentB].sort((a,b) => a-b)), "witness_allocation_direction_scope_wrong");
  const assignmentWrite = await patchAllocation(context.teacherBKey, {Stage_a_suivre: updatedCount});
  const afterAllocation = await allocationRecord();
  assertThat(assignmentWrite >= 200 && assignmentWrite < 300 && afterAllocation.Stage_a_suivre === updatedCount &&
    afterAllocation.Stages_attribues === initialAllocation.Stages_attribues,
    "witness_allocation_direction_write_wrong");
  assertThat(await patchAllocation(context.teacherBKey, {Cle: "cle-interdite"}) === 403 &&
    JSON.stringify(await allocationRecord()) === JSON.stringify(afterAllocation),
    "witness_allocation_unlisted_write_allowed");
  await updateWitnessRow("Affectation", assignmentA, {Stage_a_suivre: initialAllocation.Stage_a_suivre});
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: false});
  assertThat(JSON.stringify(await assignmentIds(context.teacherBKey)) === JSON.stringify([assignmentA]),
    "witness_allocation_direction_restriction_not_restored");
  console.log("from-empty witness: three allocation ACL groups, PP isolation, narrow direction updates, denial preservation and replay: PASS");

  // Source-derived Classes and Periodes_de_stage table policies, and the
  // separate ordered column rule that prevents leaking class statistics.
  const ppFor = (columnId: string) => ({kind: "all", conditions: [
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"},
    {kind: "record_in_user_attribute_ref_list", operator: "in", columnId,
      attributeName: "Personnel", attributeColumnId: "Classes_PP"}
  ]});
  const metrics = ["Effectif", "Sans_stage", "Stages_attribues", "Stages_declares", "Stages_sans_enseignants"];
  const read = {read: "allow", update: "unspecified"}, noRead = {read: "deny", update: "unspecified"};
  const dirFormula = "user.Personnel.Acces_Stages_Actif and user.Personnel.Acces_Direction";
  const ppFormula = (columnId: string) =>
    "user.Personnel.Acces_Stages_Actif and rec." + columnId + " in user.Personnel.Classes_PP";
  const classPeriodPolicies = [
    {target: {tableId: "Classes"}, rules: [
      {condition: owner, permissions: all},
      {condition: direction, permissions: all},
      {condition: ppFor("id"), permissions: readOnly},
      {condition: everyone, permissions: none}
    ], expected: [["user.Access==OWNER", "+CRUD"], [dirFormula, "+CRUD"],
      [ppFormula("id"), "+R-CUD"], ["", "-CRUD"]]},
    {target: {tableId: "Periodes_de_stage"}, rules: [
      {condition: owner, permissions: all},
      {condition: direction, permissions: all},
      {condition: everyone, permissions: readOnly}
    ], expected: [["user.Access==OWNER", "+CRUD"], [dirFormula, "+CRUD"], ["", "+R-CUD"]]},
    {target: {tableId: "Periodes_de_stage", columnIds: metrics}, rules: [
      {condition: owner, permissions: read},
      {condition: direction, permissions: read},
      {condition: ppFor("Classe"), permissions: read},
      {condition: everyone, permissions: noRead}
    ], expected: [["user.Access==OWNER", "+R"], [dirFormula, "+R"],
      [ppFormula("Classe"), "+R"], ["", "-R"]]}
  ];
  for (const {target, rules, expected} of classPeriodPolicies) {
    const ensure = () => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: "ensure", target, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const first = await ensure(), replay = await ensure();
    assertThat(first.changed && first.persistedDefinitionVerified &&
      !replay.changed && replay.persistedDefinitionVerified, "witness_class_period_acl_not_reconciled");
    const sameColumns = (value: unknown) => target.columnIds === undefined ? value === "*" :
      typeof value === "string" &&
      JSON.stringify(value.split(",").sort()) === JSON.stringify([...target.columnIds].sort());
    const resources = (await metadata("_grist_ACLResources")).filter(row =>
      row.fields.tableId === target.tableId && sameColumns(row.fields.colIds));
    assertThat(resources.length === 1, "witness_class_period_acl_resource_wrong");
    const native = (await metadata("_grist_ACLRules"))
      .filter(row => row.fields.resource === resources[0]!.id)
      .sort((a, b) => Number(a.fields.rulePos) - Number(b.fields.rulePos));
    assertThat(native.length === expected.length && native.every((rule, i) =>
      compactFormula(rule.fields.aclFormula) === compactFormula(expected[i]![0]) &&
      rule.fields.permissionsText === expected[i]![1]), "witness_class_period_acl_native_wrong");
  }
  await updateWitnessRow("Enseignants", teacherA, {Classes_PP: ["L"]});
  await updateWitnessRow("Enseignants", teacherB, {Classes_PP: ["L", classA]});
  const classRows = (key: string) => readTable(key, "Classes");
  assertThat((await classRows(context.teacherAKey)).length === 0,
    "witness_class_acl_ordinary_teacher_read_allowed");
  const ppClasses = await classRows(context.teacherBKey);
  assertThat(ppClasses.length === 1 && ppClasses[0]?.id === classA,
    "witness_class_acl_pp_scope_wrong");
  const periods = (key: string) => readTable(key, "Periodes_de_stage");
  const nativePeriods = await metadata("Periodes_de_stage");
  const periodA = recordIds.get("Periodes_de_stage")!;
  const checkPeriods = async (key: string, allowed: number[]) => {
    const visible = await periods(key);
    for (const id of [periodA, periodB]) {
      const row = visible.find(item => item.id === id);
      const actual = nativePeriods.find(item => item.id === id);
      assertThat(row && actual && row.fields.Numero === actual.fields.Numero,
        "witness_period_acl_public_columns_unavailable");
      for (const col of metrics) {
        const value = row.fields[col];
        assertThat(allowed.includes(id) ? JSON.stringify(value) === JSON.stringify(actual.fields[col]) :
          value === undefined || JSON.stringify(value) === '["C"]',
          "witness_period_acl_metric_visibility_wrong:" + col);
      }
    }
  };
  await checkPeriods(context.teacherAKey, []);
  await checkPeriods(context.teacherBKey, [periodA]);
  const classOriginal = (await metadata("Classes")).find(row => row.id === classA)!.fields.Classe;
  const patchClass = (key: string, value: string) => gristStatus(context.baseUrl, key,
    path + "/tables/Classes/records", {method: "PATCH", body: JSON.stringify({
      records: [{id: classA, fields: {Classe: value}}]
    })});
  assertThat(await patchClass(context.teacherBKey, "Classe interdite") === 403 &&
    (await metadata("Classes")).find(row => row.id === classA)!.fields.Classe === classOriginal,
    "witness_class_acl_pp_write_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
  const directionClasses = await classRows(context.teacherBKey);
  assertThat(directionClasses.some(row => row.id === classA) && directionClasses.some(row => row.id === classB),
    "witness_class_acl_direction_scope_wrong");
  await checkPeriods(context.teacherBKey, [periodA, periodB]);
  const classMarker = "Classe synthétique direction";
  const classWrite = await patchClass(context.teacherBKey, classMarker);
  assertThat(classWrite >= 200 && classWrite < 300 &&
    (await metadata("Classes")).find(row => row.id === classA)!.fields.Classe === classMarker,
    "witness_class_acl_direction_write_denied");
  await updateWitnessRow("Classes", classA, {Classe: classOriginal});
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: false});
  await checkPeriods(context.teacherBKey, [periodA]);
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  // Replace the provisional Stages policy with the four source-derived
  // ordinary groups. The same synthetic role identities remain in use.
  const stageActive = {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"};
  const assignedStage = {kind: "all", conditions: [
    stageActive, {kind: "match_user_attribute", operator: "equals", columnId: "Suivi_par",
      attributeName: "Personnel", attributeColumnId: "id"}
  ]};
  const ppStage = ppFor("Classe");
  const notDirection = {kind: "all", conditions: [
    {kind: "user_access", operator: "not_equals", role: "owner"},
    {kind: "any", conditions: [
      {kind: "not", condition: stageActive},
      {kind: "not", condition: {kind: "user_attribute_flag", attributeName: "Personnel",
        attributeColumnId: "Acces_Direction"}}
    ]}
  ]};
  const assignedFormula = "user.Personnel.Acces_Stages_Actif and rec.Suivi_par == user.Personnel.id";
  const restrictionFormula = "user.Access != OWNER and (not user.Personnel.Acces_Stages_Actif or not user.Personnel.Acces_Direction)";
  const stageSourcePolicies = [
    {mode: "replace", target: {tableId: "Stages"}, rules: [
      {condition: owner, permissions: all}, {condition: direction, permissions: all},
      {condition: ppStage, permissions: readOnly}, {condition: assignedStage, permissions: readOnly},
      {condition: everyone, permissions: none}
    ], expected: [["user.Access==OWNER", "+CRUD"], [dirFormula, "+CRUD"],
      [ppFormula("Classe"), "+R-CUD"], [assignedFormula, "+R-CUD"], ["", "-CRUD"]]},
    {mode: "ensure", target: {tableId: "Stages", columnIds: ["Type_de_contact", "Ponctualite", "Implication", "Commentaire"]},
      rules: [{condition: assignedStage, permissions: {read: "unspecified", update: "allow"}}],
      expected: [[assignedFormula, "+U"]]},
    {mode: "ensure", target: {tableId: "Stages", columnIds: ["Classe", "Structure_de_stage_Statut", "Commune"]},
      rules: [{condition: ppStage, permissions: read}, {condition: assignedStage, permissions: read},
        {condition: notDirection, permissions: {read: "deny", update: "deny"}}],
      expected: [[ppFormula("Classe"), "+R"], [assignedFormula, "+R"], [restrictionFormula, "-RU"]]},
    {mode: "replace", target: {tableId: "Stages", columnIds: ["Suivi_par"]}, rules: [
      {condition: ppStage, permissions: {read: "allow", update: "allow"}},
      {condition: assignedStage, permissions: read},
      {condition: notDirection, permissions: {read: "deny", update: "deny"}}
    ], expected: [[ppFormula("Classe"), "+RU"], [assignedFormula, "+R"], [restrictionFormula, "-RU"]]}
  ];
  for (const {mode, target, rules, expected} of stageSourcePolicies) {
    const mutate = (intent: string) => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: intent, target, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const first = await mutate(mode), replay = await mutate("ensure");
    assertThat(first.changed && first.persistedDefinitionVerified &&
      !replay.changed && replay.persistedDefinitionVerified, "witness_stage_source_acl_not_reconciled");
    const resources = (await metadata("_grist_ACLResources")).filter(row =>
      row.fields.tableId === target.tableId && (target.columnIds === undefined ?
        row.fields.colIds === "*" : typeof row.fields.colIds === "string" &&
        JSON.stringify(row.fields.colIds.split(",").sort()) === JSON.stringify([...target.columnIds].sort())));
    assertThat(resources.length === 1, "witness_stage_source_acl_resource_wrong");
    const native = (await metadata("_grist_ACLRules"))
      .filter(row => row.fields.resource === resources[0]!.id)
      .sort((a,b) => Number(a.fields.rulePos) - Number(b.fields.rulePos));
    assertThat(native.length === expected.length && native.every((rule, i) =>
      compactFormula(rule.fields.aclFormula) === compactFormula(expected[i]![0]) &&
      rule.fields.permissionsText === expected[i]![1]), "witness_stage_source_acl_native_wrong");
  }
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  const stageRecord = async (id: number) => (await metadata("Stages")).find(row => row.id === id)!.fields;
  const originalStage = await stageRecord(stageA);
  const ownContact = await updateStage(roleContext, context.teacherAKey, stageA, {Commentaire: "Contact synthétique"});
  const afterContact = await stageRecord(stageA);
  assertThat(ownContact >= 200 && ownContact < 300 && afterContact.Commentaire === "Contact synthétique",
    "witness_stage_source_acl_contact_denied");
  // Exercise a local change of a source-derived compositional policy while
  // a native, deliberately unsupported sibling is present. Raw actions only
  // seed/remove the synthetic opaque fixture; Gia performs both policy patches.
  const contactTarget = {tableId: "Stages",
    columnIds: ["Type_de_contact", "Ponctualite", "Implication", "Commentaire"]};
  const contactResources = await metadata("_grist_ACLResources");
  const contactRules = await metadata("_grist_ACLRules");
  const contactResource = contactResources.filter(row => row.fields.tableId === "Stages" &&
    typeof row.fields.colIds === "string" &&
    isDeepStrictEqual(row.fields.colIds.split(",").sort(), [...contactTarget.columnIds].sort()));
  assertThat(contactResource.length === 1, "witness_mixed_contact_resource_missing");
  const contactRule = contactRules.filter(row => row.fields.resource === contactResource[0]!.id &&
    compactFormula(row.fields.aclFormula) === compactFormula(assignedFormula) &&
    row.fields.permissionsText === "+U");
  assertThat(contactRule.length === 1, "witness_mixed_contact_rule_missing");
  const opaqueFormula = "rec.Commentaire == 'synthetic-never-matches'";
  const opaquePosition = Math.floor(Math.max(0, ...contactRules.map(row => Number(row.fields.rulePos) || 0))) + 1;
  const nativeContactFixture = (actions: unknown[]) => gristApi(context.baseUrl, context.ownerKey,
    path + "/apply", {method: "POST", body: JSON.stringify(actions)});
  await nativeContactFixture([["AddRecord", "_grist_ACLRules", null, {
    resource: contactResource[0]!.id, rulePos: opaquePosition, aclFormula: opaqueFormula,
    permissionsText: "-U", memo: "synthetic-opaque-contact"
  }]]);
  const mixedContactRules = await metadata("_grist_ACLRules");
  const opaqueContact = mixedContactRules.filter(row => row.fields.resource === contactResource[0]!.id &&
    row.fields.aclFormula === opaqueFormula);
  const aclById = (rows: typeof contactRules) => [...rows].sort((a,b) => a.id-b.id);
  const sameAcl = (left: typeof contactRules, right: typeof contactRules) =>
    isDeepStrictEqual(aclById(left), aclById(right));
  assertThat(opaqueContact.length === 1 &&
    sameAcl(mixedContactRules.filter(row => row.id !== opaqueContact[0]!.id), contactRules),
    "witness_mixed_contact_fixture_changed_policy");
  const contactInspection = await callTool(bridge, "grist_inspect", {
    action: "access_rules", documentId
  }) as {groups: Array<{target: AccessRuleTarget; editable: boolean}>};
  assertThat(contactInspection.groups.some(group => group.target.tableId === "Stages" &&
    isDeepStrictEqual([...(group.target.columnIds ?? [])].sort(), [...contactTarget.columnIds].sort()) &&
    !group.editable) && !JSON.stringify(contactInspection).includes("synthetic-never-matches") &&
    !JSON.stringify(contactInspection).includes("synthetic-opaque-contact"),
    "witness_mixed_contact_projection_unsafe");
  const patchContact = async (from: "allow" | "deny", to: "allow" | "deny") => {
    const result = await callTool(bridge, "grist_change_structure", {
      action: "patch_access_rule_permissions", documentId, target: contactTarget,
      expected: {condition: assignedStage, permissions: {read: "unspecified", update: from}},
      permissions: {read: "unspecified", update: to}
    }) as {changed: boolean; persistedDefinitionVerified: boolean; effectiveEnforcementVerified: boolean};
    assertThat(result.changed && result.persistedDefinitionVerified && !result.effectiveEnforcementVerified,
      "witness_mixed_contact_patch_unverified");
    assertThat(sameAcl(await metadata("_grist_ACLRules"), mixedContactRules.map(row =>
      row.id === contactRule[0]!.id ? {...row, fields: {...row.fields,
        permissionsText: to === "allow" ? "+U" : "-U"}} : row)) &&
      sameAcl(await metadata("_grist_ACLResources"), contactResources),
      "witness_mixed_contact_patch_changed_neighbors");
  };
  await patchContact("allow", "deny");
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  const contactMarker = "Contact après modification synthétique";
  assertThat(await updateStage(roleContext, context.teacherAKey, stageA, {Commentaire: contactMarker}) === 403 &&
    isDeepStrictEqual(await stageRecord(stageA), afterContact),
    "witness_mixed_contact_patch_native_denial_failed");
  await patchContact("deny", "allow");
  const restoredContact = await updateStage(roleContext, context.teacherAKey, stageA, {Commentaire: contactMarker});
  assertThat(restoredContact >= 200 && restoredContact < 300 &&
    (await stageRecord(stageA)).Commentaire === contactMarker,
    "witness_mixed_contact_patch_native_restore_failed");
  await updateWitnessRow("Stages", stageA, {Commentaire: afterContact.Commentaire});
  await nativeContactFixture([["RemoveRecord", "_grist_ACLRules", opaqueContact[0]!.id]]);
  assertThat(sameAcl(await metadata("_grist_ACLRules"), contactRules) &&
    sameAcl(await metadata("_grist_ACLResources"), contactResources) &&
    isDeepStrictEqual(await stageRecord(stageA), afterContact),
    "witness_mixed_contact_fixture_not_restored");
  console.log("from-empty witness: local compositional ACL permission patch, opaque sibling preservation and native denial/restoration: PASS");
  // Exercise the actual model-facing native read observation with the PP's
  // separately configured synthetic credential, never an identity override.
  const ppObservationBridge = await startBridge({
    baseUrl: context.baseUrl, apiKey: context.teacherBKey, documentIds: [documentId]
  });
  try {
    const observePair = (tableId: string, recordId: number, controlRecordId: number, columnId: string) =>
      callTool(ppObservationBridge.baseUrl, "grist_query", {
        action: "observe_record_access", documentId, tableId, recordId, controlRecordId, columnId
      });
    const scope = (tableId: string, recordId: number, columnId: string) => ({
      documentId, tableId, recordId, columnId, operation: "read", channel: "native_rest_api",
      identity: "current_grist_credential", policyAttested: false
    });
    // Owner existence and separately observed PP scope establish the fixture.
    await stageRecord(stageC);
    await expectStageIds(context.teacherBKey, [stageA, stageB]);
    assertThat(isDeepStrictEqual(await observePair("Stages", stageC, stageA, "Commentaire"), {
      ...scope("Stages", stageC, "Commentaire"), observation: "not_returned", fieldObservation: "unknown",
      control: {recordId: stageA, observation: "visible", fieldObservation: "returned"}
    }), "witness_client_stage_observation_wrong");
    await checkPeriods(context.teacherBKey, [periodA]);
    const periodRows = await periods(context.teacherBKey);
    const protectedPeriod = periodRows.find(row => row.id === periodB)!;
    const expectedField = protectedPeriod.fields.Effectif === undefined ? "not_returned" : "censored";
    assertThat(isDeepStrictEqual(await observePair("Periodes_de_stage", periodB, periodA, "Effectif"), {
      ...scope("Periodes_de_stage", periodB, "Effectif"), observation: "visible", fieldObservation: expectedField,
      control: {recordId: periodA, observation: "visible", fieldObservation: "returned"}
    }), "witness_client_period_observation_wrong");
    console.log("from-empty witness: client-facing PP row and field observations with native controls and no cell values: PASS");
    // The existing bounded update tool is also a native experiment when
    // called on this disposable fixture under the same restricted credential.
    const updateViaClient = (id: number, fields: Record<string, unknown>) =>
      callTool(ppObservationBridge.baseUrl, "grist_change_records", {
        action: "update", documentId, tableId: "Stages", records: [{id, fields}]
      });
    const updateContact = (id: number, comment: unknown) =>
      updateViaClient(id, {Commentaire: comment});
    const refusedUpdate = async (id: number, fields: Record<string, unknown>) => {
      try {
        await updateViaClient(id, fields);
        return false;
      } catch (error) {
        const prefix = "grist_change_records_tool_error:";
        if (!(error instanceof Error) || !error.message.startsWith(prefix)) throw error;
        const result = JSON.parse(error.message.slice(prefix.length));
        const body = JSON.parse(result.content[0].text);
        return result.isError === true && body.code === "uncertain_write" &&
          body.status === 403 && body.effectState === "UNCERTAIN" &&
          body.retryWholeOperation === false && body.completedItems === 0;
      }
    };
    const ownBefore = await stageRecord(stageB);
    const otherBefore = await stageRecord(stageA);
    assertThat(await refusedUpdate(stageA, {Commentaire: "Contact PP interdit"}) &&
      isDeepStrictEqual(await stageRecord(stageA), otherBefore),
      "witness_client_pp_foreign_contact_not_denied");
    assertThat(isDeepStrictEqual(await updateContact(stageB, "Contact PP autorisé"), {
      tableId: "Stages", recordIds: [stageB], updated: true
    }) && (await stageRecord(stageB)).Commentaire === "Contact PP autorisé",
      "witness_client_pp_own_contact_not_updated");
    await updateContact(stageB, ownBefore.Commentaire);
    assertThat(isDeepStrictEqual(await stageRecord(stageB), ownBefore) &&
      isDeepStrictEqual(await stageRecord(stageA), otherBefore),
      "witness_client_pp_contact_not_restored");
    console.log("from-empty witness: client-facing PP native denied and allowed contact update with Owner readback and restoration: PASS");

    // Exercise the distinct PP assignment privilege through the same MCP
    // credential: out-of-class refusal, in-class success, changed native
    // visibility for the previous supervisor, and Owner-verified restoration.
    const foreignBefore = await stageRecord(stageC);
    assertThat(await refusedUpdate(stageC, {Suivi_par: teacherB}) &&
      isDeepStrictEqual(await stageRecord(stageC), foreignBefore),
      "witness_client_pp_outside_class_reassignment_not_denied");
    assertThat(isDeepStrictEqual(await updateViaClient(stageA, {Suivi_par: teacherB}), {
      tableId: "Stages", recordIds: [stageA], updated: true
    }) && (await stageRecord(stageA)).Suivi_par === teacherB,
      "witness_client_pp_reassignment_not_applied");
    await expectStageIds(context.teacherAKey, [stageC]);
    await expectStageIds(context.teacherBKey, [stageA, stageB]);
    // The PP could see this row before reassignment, but could not edit its
    // contact fields. Verify that the assignment also transfers write access.
    const reassignedStage = await stageRecord(stageA);
    assertThat(await updateStage(roleContext, context.teacherAKey, stageA, {Commentaire: "Ancien suivi interdit"}) === 403 &&
      isDeepStrictEqual(await stageRecord(stageA), reassignedStage),
      "witness_client_pp_previous_supervisor_contact_not_denied");
    const transferredContact = "Contact après réaffectation synthétique";
    assertThat(isDeepStrictEqual(await updateContact(stageA, transferredContact), {
      tableId: "Stages", recordIds: [stageA], updated: true
    }) && (await stageRecord(stageA)).Commentaire === transferredContact &&
      (await stageRecord(stageA)).Suivi_par === teacherB,
      "witness_client_pp_new_supervisor_contact_not_allowed");
    await updateWitnessRow("Stages", stageA, {Suivi_par: teacherA, Commentaire: otherBefore.Commentaire});
    assertThat(isDeepStrictEqual(await stageRecord(stageA), otherBefore) &&
      isDeepStrictEqual(await stageRecord(stageC), foreignBefore),
      "witness_client_pp_assignment_not_restored");
    await expectStageIds(context.teacherAKey, [stageA, stageC]);
    console.log("from-empty witness: client-facing PP scoped reassignment, native visibility/contact authority transition and Owner restoration: PASS");
  } finally {
    await stopBridge(ppObservationBridge.child);
  }
  assertThat(await updateStage(roleContext, context.teacherAKey, stageA, {Cle: "cle-interdite"}) === 403 &&
    JSON.stringify(await stageRecord(stageA)) === JSON.stringify(afterContact),
    "witness_stage_source_acl_unlisted_update_allowed");
  assertThat(await updateStage(roleContext, context.teacherAKey, stageA, {Suivi_par: teacherB}) === 403 &&
    JSON.stringify(await stageRecord(stageA)) === JSON.stringify(afterContact),
    "witness_stage_source_acl_ordinary_reassignment_allowed");
  const foreignStage = await stageRecord(stageC);
  await updateWitnessRow("Stages", stageA, {Commentaire: originalStage.Commentaire});
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
  await expectStageIds(context.teacherBKey, [stageA, stageB, stageC]);
  const directionStage = await updateStage(roleContext, context.teacherBKey, stageC, {Commentaire: "Direction synthétique"});
  assertThat(directionStage >= 200 && directionStage < 300 && (await stageRecord(stageC)).Commentaire === "Direction synthétique",
    "witness_stage_source_acl_direction_write_denied");
  await updateWitnessRow("Stages", stageC, {Commentaire: foreignStage.Commentaire});
  await updateWitnessRow("Enseignants", teacherB, {Acces_Stages_Actif: false});
  await expectStageIds(context.teacherBKey, []);
  await updateWitnessRow("Enseignants", teacherB, {Acces_Stages_Actif: true, Acces_Direction: false});
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  const stageFormPrivacy = await anonymous(stagePublicPath + "/tables/Stages/records");
  if (stageFormPrivacy.ok) {
    assertThat(recordsFrom(await stageFormPrivacy.json()).length === 0, "witness_stage_source_acl_public_rows_disclosed");
  } else {
    await stageFormPrivacy.body?.cancel();
    assertThat(stageFormPrivacy.status === 403 || stageFormPrivacy.status === 404,
      "witness_stage_source_acl_public_privacy_unverified");
  }
  const finalStageSubmit = await anonymous(stagePublicPath + "/tables/Stages/records", {
    records: [{fields: {Eleve: studentC, Structure_de_stage: recordIds.get("Structures_de_stage"), Periode: periodB}}]
  });
  await finalStageSubmit.body?.cancel();
  const finalStageRows = await metadata("Stages");
  assertThat(finalStageSubmit.ok && finalStageRows.length === 4 &&
    finalStageRows.some(row => row.id !== stageC && row.fields.Eleve === studentC && row.fields.Periode === periodB),
    "witness_stage_source_acl_public_submit_denied");
  console.log("from-empty witness: four stage ACL groups, scoped PP assignment, narrow contact writes, public Form and replay: PASS");

  console.log("from-empty witness: Classes and Periodes_de_stage policies, class-statistic column confidentiality, native PP/direction permissions and replay: PASS");
  // Reconstruct the four source Enseignants groups at the end of the witness.
  // The earlier synthetic Email identity binding stays in place for API probes.
  const teacherOwn = {kind: "all", conditions: [
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"},
    {kind: "match_user_attribute", operator: "equals", columnId: "id",
      attributeName: "Personnel", attributeColumnId: "id"}
  ]};
  const teacherPP = {kind: "all", conditions: [
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Acces_Stages_Actif"},
    {kind: "user_attribute_flag", attributeName: "Personnel", attributeColumnId: "Est_PP"}
  ]};
  const ownFormula = "user.Personnel.Acces_Stages_Actif and rec.id == user.Personnel.id";
  const confidential = ["Token_Stages", "Id_Envoi_Stages", "Expediteur_Lien_Stages",
    "Sujet_Lien_Stages", "Corps_Lien_Stages", "Envoyer_Lien_Stages", "Lien_Stages", "Est_PP", "Classes_PP"];
  const teacherPolicies = [
    {mode: "replace", target: {tableId: "Enseignants"}, rules: [
      {condition: owner, permissions: all},
      {condition: direction, permissions: {read: "allow", create: "allow", update: "deny", delete: "allow"}},
      {condition: teacherOwn, permissions: readOnly}, {condition: everyone, permissions: none}
    ], expected: [["user.Access==OWNER", "+CRUD"], [dirFormula, "+CRD-U"],
      [ownFormula, "+R-CUD"], ["", "-CRUD"]]},
    {mode: "ensure", target: {tableId: "Enseignants",
      columnIds: ["Titre", "Nom", "Prenom", "Adresse", "Acces_Stages_Actif", "Acces_Direction"]},
      rules: [{condition: direction, permissions: {read: "unspecified", update: "allow"}}],
      expected: [[dirFormula, "+U"]]},
    {mode: "ensure", target: {tableId: "Enseignants", columnIds: confidential}, rules: [
      {condition: direction, permissions: {read: "deny", update: "deny"}},
      {condition: teacherOwn, permissions: {read: "deny", update: "deny"}}
    ], expected: [[dirFormula, "-RU"], [ownFormula, "-RU"]]},
    {mode: "ensure", target: {tableId: "Enseignants", columnIds: ["Identite"]},
      rules: [{condition: teacherPP, permissions: {read: "allow", update: "unspecified"}}],
      expected: [["user.Personnel.Acces_Stages_Actif and user.Personnel.Est_PP", "+R"]]}
  ];
  for (const {mode, target, rules, expected} of teacherPolicies) {
    const mutate = (intent: string) => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode: intent, target, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const first = await mutate(mode), replay = await mutate("ensure");
    assertThat(first.changed && first.persistedDefinitionVerified &&
      !replay.changed && replay.persistedDefinitionVerified, "witness_teacher_source_acl_not_reconciled");
    const resources = (await metadata("_grist_ACLResources")).filter(row =>
      row.fields.tableId === target.tableId && (target.columnIds === undefined ?
        row.fields.colIds === "*" : typeof row.fields.colIds === "string" &&
        JSON.stringify(row.fields.colIds.split(",").sort()) === JSON.stringify([...target.columnIds].sort())));
    assertThat(resources.length === 1, "witness_teacher_source_acl_resource_wrong");
    const native = (await metadata("_grist_ACLRules"))
      .filter(row => row.fields.resource === resources[0]!.id)
      .sort((a,b) => Number(a.fields.rulePos) - Number(b.fields.rulePos));
    assertThat(native.length === expected.length && native.every((rule, i) =>
      compactFormula(rule.fields.aclFormula) === compactFormula(expected[i]![0]) &&
      rule.fields.permissionsText === expected[i]![1]), "witness_teacher_source_acl_native_wrong");
  }
  const teacherRecord = async (id: number) => (await metadata("Enseignants")).find(row => row.id === id)!.fields;
  const ordinaryTeachers = await readTable(context.teacherAKey, "Enseignants");
  assertThat(ordinaryTeachers.length === 1 && ordinaryTeachers[0]?.id === teacherA,
    "witness_teacher_source_acl_own_scope_wrong");
  const isCensored = (value: unknown) => value === undefined || JSON.stringify(value) === '["C"]';
  assertThat(confidential.every(columnId => isCensored(ordinaryTeachers[0]!.fields[columnId])),
    "witness_teacher_source_acl_own_confidentiality_wrong");
  const ppTeachers = await readTable(context.teacherBKey, "Enseignants");
  const ppOther = ppTeachers.find(row => row.id === teacherA);
  assertThat(ppOther && ppOther.fields.Identite === (await teacherRecord(teacherA)).Identite &&
    isCensored(ppOther.fields.Nom) && confidential.every(columnId => isCensored(ppOther.fields[columnId])),
    "witness_teacher_source_acl_pp_identity_scope_wrong");
  const patchTeacher = (key: string, fields: Record<string, unknown>) =>
    gristStatus(context.baseUrl, key, path + "/tables/Enseignants/records", {
      method: "PATCH", body: JSON.stringify({records: [{id: teacherA, fields}]})
    });
  const initialTeacher = await teacherRecord(teacherA);
  assertThat(await patchTeacher(context.teacherAKey, {Nom: "Interdit enseignant"}) === 403 &&
    JSON.stringify(await teacherRecord(teacherA)) === JSON.stringify(initialTeacher),
    "witness_teacher_source_acl_self_write_allowed");
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: true});
  const directionTeachers = await readTable(context.teacherBKey, "Enseignants");
  const directionOther = directionTeachers.find(row => row.id === teacherA);
  assertThat(directionOther && directionOther.fields.Nom === initialTeacher.Nom &&
    directionTeachers.every(row => confidential.every(columnId => isCensored(row.fields[columnId]))),
    "witness_teacher_source_acl_direction_scope_wrong");
  const allowedTeacherWrite = await patchTeacher(context.teacherBKey, {Nom: "Nom synthétique direction"});
  const changedTeacher = await teacherRecord(teacherA);
  assertThat(allowedTeacherWrite >= 200 && allowedTeacherWrite < 300 &&
    changedTeacher.Nom === "Nom synthétique direction", "witness_teacher_source_acl_direction_write_denied");
  assertThat(await patchTeacher(context.teacherBKey, {Token_Stages: "synthetic-denied-marker"}) === 403 &&
    JSON.stringify(await teacherRecord(teacherA)) === JSON.stringify(changedTeacher),
    "witness_teacher_source_acl_confidential_write_allowed");
  await updateWitnessRow("Enseignants", teacherA, {Nom: initialTeacher.Nom});
  await updateWitnessRow("Enseignants", teacherB, {Acces_Direction: false});
  const restoredPP = (await readTable(context.teacherBKey, "Enseignants")).find(row => row.id === teacherA);
  assertThat(restoredPP && isCensored(restoredPP.fields.Nom),
    "witness_teacher_source_acl_direction_restriction_not_restored");
  await expectStageIds(context.teacherAKey, [stageA, stageC]);
  await expectStageIds(context.teacherBKey, [stageA, stageB]);
  console.log("from-empty witness: four teacher ACL groups, native identity visibility, confidentiality, narrow updates and replay: PASS");

  // The API fixtures first use an Email attribute. Stage a LinkKey attribute
  // alongside it and rebind the typed rules before retiring the Email lookup.
  const tokenA = randomUUID(), tokenB = randomUUID();
  await updateWitnessRow("Enseignants", teacherA, {Token_Stages: tokenA});
  await updateWitnessRow("Enseignants", teacherB, {Token_Stages: tokenB});
  const labels = ["LINKKEY_STAGE_A", "LINKKEY_STAGE_B", "LINKKEY_STAGE_C"] as const;
  for (const [stageId, label] of [[stageA, labels[0]], [stageB, labels[1]], [stageC, labels[2]]] as const) {
    await updateWitnessRow("Stages", stageId, {Cle: label});
  }
  const linkAttribute = "PersonnelLinkKey";
  const setPersonnelLookup = () => callTool(bridge, "grist_change_structure", {
    action: "access_rule_group", documentId, mode: "ensure", target: {userAttributeName: linkAttribute},
    definition: {tableId: "Enseignants", lookupColId: "Token_Stages", source: {kind: "link_key", name: "Token"}}
  }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
  const added = await setPersonnelLookup();
  const replay = await setPersonnelLookup();
  assertThat(added.changed && added.persistedDefinitionVerified &&
    !replay.changed && replay.persistedDefinitionVerified, "witness_link_key_attribute_not_reconciled");
  const currentPolicy = await callTool(bridge, "grist_inspect", {action: "access_rules", documentId}) as {
    groups: Array<{
      target: AccessRuleTarget;
      editable: boolean;
      dependencies: {userAttributeFields?: Array<{attributeName: string}>};
      rules?: NormalizedAccessRule[];
    }>;
  };
  const rebind = (condition: AccessRuleCondition): AccessRuleCondition => {
    if (condition.kind === "all" || condition.kind === "any") {
      return {...condition, conditions: condition.conditions.map(rebind)};
    }
    if (condition.kind === "not") return {...condition, condition: rebind(condition.condition)};
    if ("attributeName" in condition && condition.attributeName === "Personnel") {
      return {...condition, attributeName: linkAttribute};
    }
    return condition;
  };
  const dependent = currentPolicy.groups.filter(group =>
    group.dependencies.userAttributeFields?.some(field => field.attributeName === "Personnel"));
  assertThat(dependent.some(group => group.target.tableId === "Stages"), "witness_link_key_dependent_rules_missing");
  for (const group of dependent) {
    assertThat(group.editable && group.rules, "witness_link_key_dependent_rule_protected");
    const rules = group.rules.map(rule => ({...rule, condition: rebind(rule.condition)}));
    const persist = (mode: "replace" | "ensure") => callTool(bridge, "grist_change_structure", {
      action: "access_rule_group", documentId, mode, target: group.target, rules
    }) as Promise<{changed: boolean; persistedDefinitionVerified: boolean}>;
    const replaced = await persist("replace");
    const repeated = await persist("ensure");
    assertThat(replaced.changed && replaced.persistedDefinitionVerified &&
      !repeated.changed && repeated.persistedDefinitionVerified, "witness_link_key_group_not_reconciled");
  }
  const retired = await callTool(bridge, "grist_change_structure", {
    action: "access_rule_group", documentId, mode: "delete", target: {userAttributeName: "Personnel"}
  }) as {changed: boolean; persistedDefinitionVerified: boolean};
  assertThat(retired.changed && retired.persistedDefinitionVerified, "witness_link_key_email_attribute_not_retired");
  // A successful earlier Email lookup must no longer convey access.
  await expectStageIds(context.teacherAKey, []);
  await expectStageIds(context.teacherBKey, []);
  const document = await gristApi(context.baseUrl, context.ownerKey, path) as {id: string; urlId?: string | null};
  assertThat(document.id === documentId || document.urlId === documentId, "witness_link_key_document_mismatch");
  const documentRoutes = new Set([document.id, document.urlId].filter(
    (value): value is string => typeof value === "string").map(encodeURIComponent));
  const orgs = await gristApi(context.baseUrl, context.ownerKey, "/api/orgs") as Array<{domain?: string}>;
  const orgDomain = orgs[0]?.domain ?? "docs";
  const pageId = first[pages.findIndex(page => page.name === "Partenaires")]?.pageId;
  assertThat(pageId, "witness_link_key_page_missing");
  const route = new URL("/o/" + encodeURIComponent(orgDomain) + "/doc/" + encodeURIComponent(documentId) +
    "/p/" + pageId, context.baseUrl);
  // Bind the calculated personal link to the newly created native page, never
  // the source document. Only the disposable fixture's random tokens are used.
  const replacePersonalLink = () => callTool(bridge, "grist_change_structure", {
    action: "replace_column_formula", documentId, tableId: "Enseignants",
    columnId: "Lien_Stages",
    formula: JSON.stringify(route.href + "?Token_=") + ' + $Token_Stages if $Token_Stages else ""'
  }) as Promise<{changed: boolean; persistedFormulaVerified: boolean}>;
  const changedLink = await replacePersonalLink();
  const replayedLink = await replacePersonalLink();
  assertThat(changedLink.changed && changedLink.persistedFormulaVerified &&
    !replayedLink.changed && replayedLink.persistedFormulaVerified, "witness_personal_link_formula_replay");
  const readPersonalLink = async (teacherId: number, key: string) => {
    const expected = new URL(route);
    expected.searchParams.set("Token_", key);
    const actual = (await teacherRecord(teacherId)).Lien_Stages;
    assertThat(typeof actual === "string" && actual === expected.href, "witness_personal_link_wrong");
    return actual as string;
  };
  const linkA = await readPersonalLink(teacherA, tokenA);
  const linkB = await readPersonalLink(teacherB, tokenB);
  assertThat(linkA !== linkB, "witness_personal_links_not_distinct");
  const {driver, driverBase, sessionId} = await startBrowser();
  try {
    const login = new URL("/test/login", context.baseUrl);
    login.searchParams.set("username", TEACHER_A_EMAIL);
    login.searchParams.set("name", "Teacher A");
    await navigate(driverBase, sessionId, login.toString());
    const checkBrowser = async (name: string, key: string | undefined, expected: readonly string[]) => {
      const url = new URL(key === tokenA ? linkA : key === tokenB ? linkB : route.href);
      if (key && key !== tokenA && key !== tokenB) url.searchParams.set("Token_", key);
      await navigate(driverBase, sessionId, url.toString());
      let matchingReads = 0;
      let observed: {origin: boolean; document: boolean; page: boolean;
        key: boolean; control: boolean; labels: string[]} | undefined;
      for (let attempt = 0; attempt < 40; attempt++) {
        const result = await inspectPage(driverBase, sessionId);
        const current = new URL(result.url);
        const found = labels.filter(label => result.text.includes(label));
        observed = {
          origin: current.origin === route.origin,
          document: current.pathname.split("/").some(segment => documentRoutes.has(segment)),
          page: current.pathname.endsWith("/p/" + pageId),
          key: current.searchParams.get("Token_") === (key ?? null),
          control: result.text.includes("synthetique-Structures_de_stage"),
          labels: found
        };
        const loaded = observed.origin && observed.document && observed.page && observed.key && observed.control;
        assertThat(![tokenA, tokenB].some(token => result.text.includes(token)),
          "witness_link_key_token_visible:" + name);
        if (loaded && JSON.stringify(found) === JSON.stringify(expected)) {
          if (++matchingReads === 3) return;
        } else {
          matchingReads = 0;
        }
        await delay(500);
      }
      throw new Error("witness_link_key_browser_scope_unverified:" + name + ":" + JSON.stringify(observed));
    };
    await checkBrowser("ordinary", tokenA, [labels[0], labels[2]]);
    await checkBrowser("principal", tokenB, [labels[0], labels[1]]);
    await checkBrowser("absent", undefined, []);
    await checkBrowser("wrong", randomUUID(), []);
    await updateWitnessRow("Enseignants", teacherB, {Acces_Stages_Actif: false});
    await checkBrowser("disabled", tokenB, []);
    await updateWitnessRow("Enseignants", teacherB, {Acces_Stages_Actif: true});
    await checkBrowser("reactivated", tokenB, [labels[0], labels[1]]);
  } finally {
    await driverRequest(driverBase, "DELETE", "/session/" + sessionId).catch(() => {});
    driver.kill("SIGTERM");
  }
  console.log("from-empty witness: generated personal links to the new page, source-shaped LinkKey lookup, browser PP and ordinary visibility, missing/wrong/disabled keys: PASS");
  if (qualifyLiveWidgets) {
    const alternateStructure = (await metadata("Structures_de_stage"))
      .find(row => row.fields.Nom_usuel === finalFormName);
    assertThat(alternateStructure, "witness_live_alternate_structure_missing");
    await updateWitnessRow("Structures_de_stage", recordIds.get("Structures_de_stage")!, {
      Latitude: 47.218, Longitude: -1.553
    });
    await updateWitnessRow("Structures_de_stage", alternateStructure.id, {
      Latitude: 45.764, Longitude: 4.835
    });
    // This civic address can be sent to the geocoding service with synthetic data.
    await updateWitnessRow("Enseignants", teacherA, {
      Adresse: "1 place du Capitole 31000 Toulouse", Localisation_validee: true
    });
    await callTool(bridge, "grist_change_records", {
      action: "update", documentId, tableId: "Stages",
      records: [stageA, stageB].map(id => ({id, fields: {Suivi_par: 0}}))
    });
    const unassignedStages = await metadata("Stages");
    assertThat(unassignedStages.filter(row => [stageA, stageB].includes(row.id) && row.fields.Suivi_par === 0)
      .length === 2, "witness_live_assignment_seed_wrong");
    const browser = await startBrowser();
    const session = "/session/" + browser.sessionId;
    const request = (method: string, endpoint: string, payload?: unknown) =>
      driverRequest(browser.driverBase, method, session + endpoint, payload);
    const go = (url: URL) => navigate(browser.driverBase, browser.sessionId, url.href);
    const execute = (script: string, args: unknown[]) =>
      request("POST", "/execute/sync", {script, args});
    const click = (selector: string) => execute(`
      const node = document.querySelector(arguments[0]);
      if (!node || node.disabled || !node.getClientRects().length) return false;
      node.click();
      return true;`, [selector]);
    const waitFor = async (check: () => Promise<unknown>, label: string) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        if (await check()) return;
        await delay(500);
      }
      throw new Error(label);
    };
    const behavior: Readonly<Record<string, {selector: string; text?: string}>> = {
      "structures-map": {selector: '#map .leaflet-marker-icon[title="Structure fictive"]'},
      "teacher-geocoder": {selector: ".menu .centered-column:last-child button.primary"},
      "teacher-mail": {selector: "#recipientValue", text: TEACHER_A_EMAIL},
      "structure-assistant": {selector: "#selected-summary .selected-title", text: "Structure fictive"},
      "assignment-assistant": {selector: "#analysis .analysis-grid"}
    };
    try {
      const ownerLogin = new URL("/test/login", context.baseUrl);
      ownerLogin.searchParams.set("username", OWNER_EMAIL);
      ownerLogin.searchParams.set("name", "Owner");
      await go(ownerLogin);
      for (const spec of witnessWidgets) {
        const pageIndex = pages.findIndex(page => page.name === spec.page);
        const {pageId, widgetIds} = first[pageIndex]!;
        const widgets = pages[pageIndex]!.widgets;
        const customId = widgetIds[widgets.findIndex(widget => widget.key === spec.section)];
        const gridId = widgetIds[widgets.findIndex(widget => widget.tableId === spec.tableId && widget.type === "record")];
        const rowId = recordIds.get(spec.tableId);
        assertThat(customId && gridId && rowId, "witness_live_widget_target_missing:" + spec.key);
        const url = new URL("/o/" + encodeURIComponent(orgDomain) + "/doc/" +
          encodeURIComponent(documentId) + "/p/" + pageId, context.baseUrl);
        url.hash = `a1.s${gridId}.r${rowId}`;
        await go(url);
        let observed: {asset: boolean; access: boolean; behavior: boolean} | undefined;
        const wanted = behavior[spec.key]!;
        const expected = new URL(widgetFixtureUrl(spec.key));
        for (let attempt = 0; attempt < 40; attempt++) {
          const frames = await request("POST", "/elements", {using: "css selector",
            value: `.test-viewlayout-section-${customId} iframe.test-custom-widget-ready`
          }) as unknown[];
          if (frames.length === 1) {
            await request("POST", "/frame", {id: frames[0]});
            try {
              observed = await request("POST", "/execute/sync", {
                script: `const node = document.querySelector(arguments[0]);
                  const path = value => value.endsWith('/') ? value.slice(0, -1) : value;
                  return {
                    asset: location.origin === arguments[2] &&
                      path(location.pathname) === path(arguments[3]),
                    access: new URLSearchParams(location.search).get('access') === arguments[4],
                    behavior: Boolean(node && (!arguments[1] || node.textContent.trim() === arguments[1]) &&
                      (arguments[5] !== 'teacher-mail' || (() => {
                        const draft = document.querySelector('#openOutlook[href][aria-disabled="false"]');
                        const body = document.querySelector('#bodyPreview');
                        return Boolean(draft && body?.textContent.includes(arguments[6]) &&
                          new URL(draft.href).searchParams.get('body')?.includes(arguments[6]));
                      })()))
                  };`,
                args: [wanted.selector, wanted.text ?? "", expected.origin, expected.pathname, spec.access, spec.key,
                  spec.key === "teacher-mail" ? linkA : ""]
              }) as typeof observed;
              if (spec.key === "teacher-geocoder" && observed?.asset && observed.access && observed.behavior) {
                assertThat(await click(wanted.selector), "witness_live_geocode_click_failed");
              }
              if (observed?.asset && observed.access && observed.behavior) {
                if (spec.key === "structures-map") {
                  await waitFor(() => click(`#map .leaflet-marker-icon[title="${finalFormName}"]`),
                    "witness_live_map_alternate_marker_unavailable");
                } else if (spec.key === "structure-assistant") {
                  await execute(`const input = document.querySelector('#search');
                    input.value = arguments[0];
                    input.dispatchEvent(new Event('input', {bubbles: true}));`, [finalFormName]);
                  await waitFor(() => click("#local-results .result-card button"),
                    "witness_live_structure_alternate_result_unavailable");
                } else if (spec.key === "assignment-assistant") {
                  await waitFor(() => click("#generate"), "witness_live_generate_unavailable");
                  await waitFor(() => click("#apply"), "witness_live_apply_unavailable");
                }
              }
            } finally {
              await request("POST", "/frame", {id: null});
            }
            if (observed?.asset && observed.access && observed.behavior) break;
          }
          await delay(500);
        }
        assertThat(observed?.asset && observed.access && observed.behavior,
          "witness_live_widget_unqualified:" + spec.key + ":" + JSON.stringify(observed ?? "no-ready-frame"));
        if (spec.reciprocal) {
          await waitFor(() => execute(`const cursor = document.querySelector(arguments[0]);
            return cursor?.closest('.gridview_row')?.textContent.includes(arguments[1]) === true;`,
          [`.test-viewlayout-section-${gridId} .selected_cursor`, finalFormName]),
          "witness_live_reciprocal_grid_cursor_unverified:" + spec.key);
          console.log("from-empty Chromium widget: " + spec.key + " moves the native linked grid cursor: PASS");
        }
        if (spec.key === "teacher-geocoder") {
          for (let attempt = 0; attempt < 40; attempt++) {
            const geocoded = await teacherRecord(teacherA);
            if (typeof geocoded.Latitude === "number" && geocoded.Latitude > 43 && geocoded.Latitude < 44 &&
                typeof geocoded.Longitude === "number" && geocoded.Longitude > 1 && geocoded.Longitude < 2 &&
                typeof geocoded.Adresse_normalisee === "string" && geocoded.Adresse_normalisee.includes("Toulouse")) break;
            assertThat(attempt < 39, "witness_live_geocode_native_write_unverified");
            await delay(500);
          }
          console.log("from-empty Chromium widget: geocoding wrote the mapped fields of the synthetic native row: PASS");
        }
        if (spec.key === "assignment-assistant") {
          await waitFor(async () => (await metadata("Stages"))
            .filter(row => [stageA, stageB].includes(row.id) && row.fields.Suivi_par === teacherA).length === 2,
          "witness_live_assignment_native_write_unverified");
          const assigned = await metadata("Stages");
          const displayId = nativeColumn("Stages", "Suivi_par").fields.displayCol;
          const displayColumn = columns.find(column => column.id === displayId)?.fields.colId;
          const identity = (await teacherRecord(teacherA)).Identite;
          assertThat(typeof displayColumn === "string" && typeof identity === "string",
            "witness_live_assignment_display_helper_missing");
          assertThat(assigned.length === unassignedStages.length, "witness_live_assignment_row_count_changed");
          for (const before of unassignedStages) {
            const after = assigned.find(row => row.id === before.id);
            const expected = [stageA, stageB].includes(before.id)
              ? {...before.fields, Suivi_par: teacherA, [displayColumn]: identity} : before.fields;
            const changedFields = [...new Set([...Object.keys(expected), ...Object.keys(after?.fields ?? {})])]
              .filter(column => !isDeepStrictEqual(after?.fields[column], expected[column]));
            assertThat(after && changedFields.length === 0,
              "witness_live_assignment_changed_untargeted_data:" + changedFields.join(","));
          }
          console.log("from-empty Chromium widget: allocation wrote only the two intended assignments: PASS");
        }
        console.log("from-empty Chromium widget: " + spec.key + " ready and mapped data behavior: PASS");
      }
    } finally {
      await request("DELETE", "").catch(() => {});
      browser.driver.kill("SIGTERM");
    }
  }
}

async function run(): Promise<void> {
  const version = process.env.GRIST_TEST_VERSION?.trim();
  assertThat(version, "missing_grist_test_version");
  const baseUrl = qualifyLiveWidgets
    ? (await openDisposableGrist(process.env.GIA_QUALIFICATION_CONTAINER ?? "", version)).baseUrl
    : process.env.GRIST_TEST_BASE_URL?.trim().replace(/\/$/, "");
  assertThat(baseUrl, "missing_grist_test_base_url");
  await waitForUrl(`${baseUrl}/api/orgs`);
  const context = await setupFixtures(baseUrl);
  const bridge = await startBridge({
    baseUrl,
    apiKey: context.ownerKey,
    documentIds: [context.genericDocId, context.stageDocId, context.ccfDocId],
    workspaceIds: [context.workspaceId],
    trustedWidgetsJson: widgetFixtureRegistry
  });

  try {
    await validateExistingGeneric(bridge.baseUrl, context);
    await validateStageTracking(bridge.baseUrl, context);
    await validateCcf(bridge.baseUrl, context);
    await validateFromEmptyStageSkeleton(bridge.baseUrl, context);
    await validateFromEmptyStageTopology(bridge.baseUrl, context);
    console.log("semantic rerun/idempotence: PASS");
    console.log(`application validation on Grist Community ${version}: PASS`);
  } finally {
    await stopBridge(bridge.child);
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
