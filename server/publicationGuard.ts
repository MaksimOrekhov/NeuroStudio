import { createHash } from "node:crypto";
export const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
// Changed revokes consent. Stop retains evidence for a retry of the same operation.
export class Changed extends Error {}
export class MainChanged extends Changed {}
export class Closed extends Changed {}
export class Stop extends Error {}
