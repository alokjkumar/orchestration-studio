/**
 * The public API of the simulation engine, as published in the `orchestration-studio`
 * package. Workspaces and system tests import from here (`import { simulate } from
 * "orchestration-studio"`), never from individual engine files.
 *
 * This file only re-exports. It adds no behaviour.
 */
export {
  FUNCTIONS,
  FUNCTION_NAMES,
  MAX_VALUE_DEPTH,
  DEFAULT_MAX_STEPS,
  ERROR_CODES,
  INPUT_TYPES,
  NODE_TYPES,
  OPERATORS,
  REFERENCE_SCOPES,
  VALUE_TYPES,
  checkFieldValue,
  checkMock,
  checkResponse,
  findResponseField,
  nodeTransitions,
  responseFields,
  responseStatuses,
  validateScenarioFile,
  validateSystem,
  type ScenarioValidationResult,
  type SystemValidationResult,
} from "./schema";
export { checkExpectations, isNodeVisit, resume, simulate } from "./simulator";
export type * from "./types";
