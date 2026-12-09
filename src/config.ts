import { isAbsolute } from "node:path";

import {
  BASE_GRIST_CAPABILITIES,
  GRIST_CAPABILITIES,
  type GristCapability
} from "./auth/principal.js";

export type McpAuthConfig =
  | {
      mode: "static";
      bearerToken: string;
    }
  | {
      mode: "oauth";
      issuer: string;
      jwksUri: string;
      resourceUri: string;
    };

export type GristCredentialConfig =
  | {
      mode: "static";
      apiKey: string;
    }
  | {
      mode: "principal-map";
      mappingFile: string;
    };

export interface Config {
  gristBaseUrl: string;
  nativeLookupQualified: boolean;
  gristCredentials: GristCredentialConfig;
  allowedDocumentIds: readonly string[];
  allowedWorkspaceIds: readonly string[];
  maxReadRecords: number;
  maxWriteRecords: number;
  writeBatchRecords: number;
  maxSchemaItems: number;
  mcpAuth: McpAuthConfig;
  mcpCapabilities: readonly GristCapability[];
  mcpAllowedHosts: readonly string[];
  mcpPrincipalRateLimitPerMinute: number;
  host: string;
  port: number;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("GRIST_BASE_URL must be a valid Grist base URL.");
  }
  if (
    !(url.protocol === "https:" ||
      (url.protocol === "http:" &&
        (url.hostname === "127.0.0.1" || url.hostname === "localhost"))) ||
    url.username !== "" || url.password !== "" ||
    url.href.includes("?") || url.href.includes("#")
  ) {
    throw new Error(
      "GRIST_BASE_URL must use HTTPS or localhost HTTP, without credentials, query or fragment."
    );
  }
  url.pathname = url.pathname.replace(/\/$/, "");
  return url.toString().replace(/\/$/, "");
}

function requiredHttpsUrl(name: string): string {
  const value = required(name);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTPS URL.`);
  }

  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.href.includes("#")
  ) {
    throw new Error(
      `${name} must use HTTPS without embedded credentials or a fragment.`
    );
  }
  return value;
}

function parseCsv(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
}

function parseAllowedDocumentIds(value: string | undefined): string[] {
  const ids = parseCsv(value);
  for (const id of ids) {
    if (/^https?:\/\//i.test(id)) {
      throw new Error(
        "GRIST_ALLOWED_DOCUMENT_IDS must contain document IDs, not URLs."
      );
    }
  }
  return ids;
}

function parseCapabilities(
  name: string,
  value: string | undefined
): GristCapability[] {
  // Introducing a sensitive capability must never widen existing default principals.
  const configured = value?.trim()
    ? parseCsv(value)
    : [...BASE_GRIST_CAPABILITIES];
  const allowed = new Set<string>(GRIST_CAPABILITIES);
  for (const capability of configured) {
    if (!allowed.has(capability)) {
      throw new Error(
        `${name} contains unsupported capability "${capability}". Allowed: ${GRIST_CAPABILITIES.join(", ")}.`
      );
    }
  }
  return configured as GristCapability[];
}

function parseLimit(name: string, defaultValue: number): number {
  const raw = process.env[name]?.trim();
  const value = raw === undefined || raw === "" ? defaultValue : Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer (0 means unlimited).`);
  }
  return value;
}

function parsePositiveInt(name: string, defaultValue: number): number {
  const raw = process.env[name]?.trim();
  const value = raw === undefined || raw === "" ? defaultValue : Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function parseAllowedHosts(value: string | undefined): string[] {
  const hosts = ["127.0.0.1", "localhost", "[::1]"];

  if (value?.trim()) {
    hosts.push(...parseCsv(value));
  }

  for (const host of hosts) {
    if (/^https?:\/\//i.test(host) || host.includes("/")) {
      throw new Error(
        "MCP_ALLOWED_HOSTS must contain hostnames only, not URLs or paths."
      );
    }
  }

  return [...new Set(hosts)];
}

function requiredToken(name: string): string {
  const token = required(name);
  if (token.length < 32) {
    throw new Error(`${name} must be at least 32 characters long.`);
  }
  return token;
}

function parseMcpAuth(): McpAuthConfig {
  const mode = process.env.MCP_AUTH_MODE?.trim() || "static";

  if (mode === "static") {
    return {
      mode,
      bearerToken: requiredToken("MCP_BEARER_TOKEN")
    };
  }

  if (mode === "oauth") {
    if (process.env.MCP_BEARER_TOKEN?.trim()) {
      throw new Error(
        "MCP_BEARER_TOKEN must not be configured when MCP_AUTH_MODE=oauth."
      );
    }
    return {
      mode,
      issuer: requiredHttpsUrl("OAUTH_ISSUER"),
      jwksUri: requiredHttpsUrl("OAUTH_JWKS_URI"),
      resourceUri: requiredHttpsUrl("MCP_RESOURCE_URI")
    };
  }

  throw new Error('MCP_AUTH_MODE must be either "static" or "oauth".');
}

function parseGristCredentials(): GristCredentialConfig {
  const mode = process.env.GRIST_CREDENTIAL_MODE?.trim() || "static";

  if (mode === "static") {
    if (process.env.GRIST_PRINCIPAL_CREDENTIALS_FILE?.trim()) {
      throw new Error(
        "GRIST_PRINCIPAL_CREDENTIALS_FILE must not be configured when GRIST_CREDENTIAL_MODE=static."
      );
    }
    return {
      mode,
      apiKey: required("GRIST_API_KEY")
    };
  }

  if (mode === "principal-map") {
    if (process.env.GRIST_API_KEY?.trim()) {
      throw new Error(
        "GRIST_API_KEY must not be configured when GRIST_CREDENTIAL_MODE=principal-map."
      );
    }
    const mappingFile = required("GRIST_PRINCIPAL_CREDENTIALS_FILE");
    if (!isAbsolute(mappingFile)) {
      throw new Error("GRIST_PRINCIPAL_CREDENTIALS_FILE must be an absolute path.");
    }
    return {
      mode,
      mappingFile
    };
  }

  throw new Error(
    'GRIST_CREDENTIAL_MODE must be either "static" or "principal-map".'
  );
}

export function loadConfig(): Config {
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  const host = process.env.HOST?.trim() || "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(
      "The bridge intentionally binds only to localhost. Use a reverse proxy for remote access."
    );
  }

  const allowedDocumentIds = parseAllowedDocumentIds(
    process.env.GRIST_ALLOWED_DOCUMENT_IDS
  );
  const allowedWorkspaceIds = parseCsv(process.env.GRIST_ALLOWED_WORKSPACE_IDS);
  if (allowedDocumentIds.length === 0 && allowedWorkspaceIds.length === 0) {
    throw new Error(
      "Configure at least one GRIST_ALLOWED_DOCUMENT_IDS or GRIST_ALLOWED_WORKSPACE_IDS entry."
    );
  }

  return {
    gristBaseUrl: normalizeBaseUrl(required("GRIST_BASE_URL")),
    // Operator attestation of the exact deployed engine, not auto-detection.
    // Unknown or refuted releases cannot authorize native lookup-based writes.
    nativeLookupQualified: ["1.7.18","1.7.19","1.7.20"].includes(process.env.GRIST_NATIVE_LOOKUP_VERSION?.trim()??""),
    gristCredentials: parseGristCredentials(),
    allowedDocumentIds,
    allowedWorkspaceIds,
    maxReadRecords: parseLimit("GRIST_MAX_READ_RECORDS", 5000),
    maxWriteRecords: parseLimit("GRIST_MAX_WRITE_RECORDS", 500),
    writeBatchRecords: parsePositiveInt("GRIST_WRITE_BATCH_RECORDS", 200),
    maxSchemaItems: parseLimit("GRIST_MAX_SCHEMA_ITEMS", 100),
    mcpAuth: parseMcpAuth(),
    mcpCapabilities: parseCapabilities(
      "MCP_CAPABILITIES",
      process.env.MCP_CAPABILITIES
    ),
    mcpAllowedHosts: parseAllowedHosts(process.env.MCP_ALLOWED_HOSTS),
    mcpPrincipalRateLimitPerMinute: parsePositiveInt(
      "MCP_PRINCIPAL_RATE_LIMIT_PER_MINUTE",
      120
    ),
    host,
    port
  };
}
