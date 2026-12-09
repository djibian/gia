import {
  GristApiError,
  GristTransportError,
  isUncertainGristEffect
} from "../grist/client.js";
import { DocumentBootstrapVerificationError } from "../grist/authorizedService.js";
import {
  PartialBatchError,
  SchemaWriteVerificationError,
  UncertainWriteError
} from "../grist/service.js";
import { UiWriteVerificationError } from "../grist/uiActionsAdapter.js";
import { RecordReconciliationVerificationError, NativeRecordMatchConflictError, NativeRecordBatchMatchError } from "../grist/recordReconcile.js";

export type McpErrorCode =
  | "partial_write"
  | "uncertain_write"
  | "write_verification_failed"
  | "record_match_conflict"
  | "grist_upstream"
  | "operation_failed";

type McpErrorBody = Record<string, unknown> & {
  code: McpErrorCode;
  error: string;
};

export function textResult(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

export function errorResult(error: unknown) {
  let body: McpErrorBody;

  if (error instanceof UncertainWriteError) {
    body = {
      code: "uncertain_write",
      error: "Uncertain Grist write outcome",
      operation: error.operation,
      effectState: "UNCERTAIN",
      ...(error.cause instanceof GristApiError && error.cause.status >= 400 && error.cause.status <= 599
        ? { status: error.cause.status } : {}),
      completedBatches: error.completedBatches,
      completedItems: error.completedItems,
      uncertainBatch: error.uncertainBatch,
      uncertainItems: error.uncertainItems,
      confirmedEffects: error.confirmedResults,
      ...(error.attemptedRecordIds!==undefined?{attemptedRecordIds:error.attemptedRecordIds}:{}),
      ...(error.keyedRecovery !== undefined ? {
        recoveryObservations: error.keyedRecovery.recoveryObservations,
        notAppliedItems: error.keyedRecovery.notAppliedItems
      } : {}),
      remainingBatches: error.remainingBatches,
      remainingItems: error.remainingItems,
      retryWholeOperation: false
    };
  } else if (error instanceof PartialBatchError) {
    body = {
      code: "partial_write",
      error: "Partial Grist operation",
      operation: error.operation,
      effectState: "PARTIALLY_APPLIED",
      completedBatches: error.completedBatches,
      completedItems: error.completedItems,
      confirmedEffects: error.confirmedResults,
      failedBatch: error.failedBatch,
      failedItems: error.failedItems,
      remainingBatches: error.remainingBatches,
      remainingItems: error.remainingItems,
      retryWholeOperation: false
    };
  } else if (error instanceof NativeRecordBatchMatchError) {
    const matched=error.acknowledgedRecordIds.length>0,skipped=error.skippedRecordIds.length>0;
    body = {
      code:!matched?"record_match_conflict":skipped?"partial_write":"write_verification_failed",
      error:"Native conditional batch did not fully reconcile",operation:"reconcile_records",
      effectState:!matched?"NOT_APPLIED":skipped?"PARTIALLY_APPLIED":"APPLIED",
      acknowledgedRecordIds:error.acknowledgedRecordIds,skippedRecordIds:error.skippedRecordIds,
      verifiedRecordIds:error.verifiedRecordIds,unverifiedRecordIds:error.unverifiedRecordIds,
      notDispatchedRecordIds:error.notDispatchedRecordIds,
      postconditionVerified:false,retryWholeOperation:false
    };
  } else if (error instanceof NativeRecordMatchConflictError) {
    body = {
      code:"record_match_conflict",error:"Native conditional record match failed",
      operation:"reconcile_record",recordId:error.recordId,effectState:"NOT_APPLIED",
      retryWholeOperation:false
    };
  } else if (error instanceof RecordReconciliationVerificationError) {
    body = {
      code:"write_verification_failed",error:"Grist record write verification failed",
      operation:error.operation,effectState:"APPLIED",postconditionVerified:false,
      ...(error.acknowledgedRecordIds!==undefined?{acknowledgedRecordIds:error.acknowledgedRecordIds}:{}),
      retryWholeOperation:false
    };
  } else if (error instanceof SchemaWriteVerificationError) {
    body = {
      code: "write_verification_failed",
      error: "Grist schema write verification failed",
      operation: error.operation,
      effectState: error.effectState,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.confirmedResults !== undefined ? { confirmedEffects: error.confirmedResults } : {}),
      ...(error.batchProgress ?? {}),
      postconditionVerified: false,
      retryWholeOperation: false
    };
  } else if (error instanceof UiWriteVerificationError) {
    body = {
      code: "write_verification_failed",
      error: "Grist UI write verification failed",
      operation: error.operation,
      ...(error.createdId !== undefined ? { createdId: error.createdId } : {}),
      ...(error.createdIds !== undefined ? { createdIds: error.createdIds } : {}),
      effectState: error.effectState,
      postconditionVerified: false,
      retryWholeOperation: false
    };
  } else if (error instanceof DocumentBootstrapVerificationError) {
    body = {
      code: "write_verification_failed",
      error: "Grist document bootstrap verification failed",
      operation: "document_bootstrap",
      effectState: "APPLIED",
      postconditionVerified: false,
      createdDocumentId: error.createdDocumentId,
      retryWholeOperation: false
    };
  } else if (isUncertainGristEffect(error)) {
    body = {
      code: "uncertain_write",
      error: "Uncertain Grist write outcome",
      effectState: "UNCERTAIN",
      ...(error instanceof GristApiError && error.status >= 400 && error.status <= 599
        ? { status: error.status } : {}),
      retryWholeOperation: false
    };
  } else if (error instanceof GristApiError) {
    body = {
      code: "grist_upstream",
      error: error.message,
      status: error.status
    };
  } else if (error instanceof GristTransportError) {
    body = {
      code: "grist_upstream",
      error: error.message
    };
  } else {
    body = {
      code: "operation_failed",
      error: error instanceof Error ? error.message : String(error)
    };
  }

  // Keep typed errors in text content only. Some MCP clients validate any
  // structuredContent against a tool's success outputSchema even when isError
  // is true, which can turn a useful tool error into a protocol-level failure.
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(body)
      }
    ]
  };
}
