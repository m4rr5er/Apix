import { createHash } from "node:crypto";

/** Exact fingerprints of retired JSONL tags. Never rewrite a user's session or match unrelated tags by suffix. */
const previous = new Map<string, string>(Object.entries({
  "apix-goal-mode": "3f70d675f19a83ba2eda3db03f29d902f2efc94483b09ba9015b57ff06c51b44",
  "apix-goal-context": "5012969de31fb87175d13e94714767d9e963ba3661fa220bed24e1aa4103a45a",
  "apix-plan-mode": "f3d99ad9ec597370d4fc6e73ceefa0cc2a12ee9dffacaa2f4062fb53286b2b46",
  "apix-plan-mode-context": "e01d2f43bdbe243985c014c039b0901811dc5ca40e1de745f689e13e2c5f0033",
  "apix-plan-execution-context": "14914b4d62a4efe9ee937b50cbc9486aaf5bd05ae00da97f67aceb25adce47f0",
  "apix-todo": "a1966c5b155c3a7b648ecc5bbb27790527f8101eef63707bbf8041149c91bd64",
  "apix-todo-context": "6d25cb1e7986be19a1eb0a078fc4e979970b264e83b42e5ebfca62d66eef30d4",
  "apix-todo-brief": "c2a02a9d8596cb193556d847c36e7cfd075133e151642016328e1b77d22f1491"
}));

/** Accept the canonical type and its one historical alias on reads. All writers emit canonical tags. */
export function isEntryType(value: unknown, canonical: string) {
 if(value===canonical) return true;
 if(typeof value!=="string" || value.length>80 || !previous.has(canonical))return false;
 return createHash("sha256").update(value).digest("hex")===previous.get(canonical);
}
