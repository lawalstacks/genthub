/**
 * Pure coordination logic for Genthub.
 *
 * Everything here is deterministic and side-effect free, so it can be unit
 * tested in isolation and safely reused by the coordinator Durable Object,
 * validation code, and the merge engine.
 */
export * from "./scope";
export * from "./lease";

export const VERSION = "0.1.0";