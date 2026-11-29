import type { LabFeature } from "@rakazo/contracts";
import { LAB_FEATURES } from "@rakazo/contracts";

const BOARD_ENV = "TICKET_BOARD_ENABLED";
const CODE_ENV = "CODE_MODE_ENABLED";
const CODE_FIRST_ENV = "CODE_FIRST_ENABLED";
const DOC_ENV = "DOC_MODE_ENABLED";
const DATA_ENV = "DATA_MODE_ENABLED";

/** The setting that turns each Labs feature on for every account; Labs then hides it. */
const DEPLOYMENT_LAB_ENV: Record<LabFeature, string> = {
  board: BOARD_ENV,
  code: CODE_ENV,
  codeFirst: CODE_FIRST_ENV,
  doc: DOC_ENV,
  data: DATA_ENV,
};

export function deploymentLabsFromEnv(source: Record<string, string | undefined>): LabFeature[] {
  return LAB_FEATURES.filter((feature) => source[DEPLOYMENT_LAB_ENV[feature]] === "true");
}
