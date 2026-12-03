/**
 * Lane V: the Space navigation's output parse on the live lists (contract-v-nav.mts), and the app
 * `bootstrap` composite.
 */
import type { Case } from "./contract.mts";
import { navCases } from "./contract-v-nav.mts";

type System = any;

export function laneVCases(system: System): Case[] {
  return [...navCases(system)];
}
