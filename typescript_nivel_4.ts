// /**
//  * TYPESCRIPT PRACTICE — LEVEL 4/10
//  *
//  * Complete the five TODO functions in this single file.
//  * Write all implementation code yourself.
//  * Do not change the types, requirements, test data, or check calls.
//  * Use TypeScript; do not use `any` or type assertions (`as`).
//  */

// // -----------------------------------------------------------------------------
// // EXERCISE 1 — Support queue
// // -----------------------------------------------------------------------------
// /**
//  * A support dashboard needs a compact list of unresolved, high-severity tickets.
//  *
//  * REQUIREMENTS:
//  * 1. Return only tickets with severity "high" and resolved === false.
//  * 2. Preserve the original order.
//  * 3. Format each result as: "<id> | <subject> | <assignee>".
//  * 4. Use assignedTo.trim() when it contains non-whitespace text.
//  * 5. Otherwise use "UNASSIGNED" as the assignee.
//  * 6. Do not mutate the input array or any ticket.
//  *
//  * EXPECTED FOR PROVIDED DATA:
//  * [
//  *   "T-10 | Login loop | Mara",
//  *   "T-12 | Data export stalled | UNASSIGNED",
//  *   "T-14 | Slow dashboard | UNASSIGNED"
//  * ]
//  */

// type Severity = "low" | "medium" | "high";

// type SupportTicket = Readonly<{
//   id: string;
//   subject: string;
//   severity: Severity;
//   resolved: boolean;
//   assignedTo?: string;
// }>;

// function getPendingEscalations(
//   tickets: readonly SupportTicket[],
// ): string[] {
//   return tickets
//     .filter(ticket => ticket.severity === "high" && ticket.resolved === false)
//     .map(ticket => {
//       const assignedTo = ticket.assignedTo?.trim() || "UNASSIGNED";
//       return `${ticket.id} | ${ticket.subject} | ${assignedTo}`;
//     });
// }

// // -----------------------------------------------------------------------------
// // EXERCISE 2 — Data import outcomes
// // -----------------------------------------------------------------------------
// /**
//  * A data-import service reports one of three possible results.
//  *
//  * REQUIREMENTS:
//  * 1. Use the `kind` discriminant to handle every variant.
//  * 2. For "success", return:
//  *    "<source>: imported <imported>, skipped <skipped>"
//  * 3. For "partial", return:
//  *    "<source>: imported <imported>, <N> errors"
//  *    where N is errors.length.
//  * 4. For "failure", return:
//  *    "<source>: failed (<code>), retryable=<retryable>"
//  * 5. Make the switch exhaustive using `never` in the final branch.
//  * 6. Do not use `any` or type assertions.
//  *
//  * EXPECTED:
//  * "accounts.csv: imported 8, skipped 2"
//  * "visits.csv: imported 3, 2 errors"
//  * "archive.csv: failed (TIMEOUT), retryable=true"
//  */

// type ImportOutcome =
//   | Readonly<{
//     kind: "success";
//     source: string;
//     imported: number;
//     skipped: number;
//   }>
//   | Readonly<{
//     kind: "partial";
//     source: string;
//     imported: number;
//     errors: readonly string[];
//   }>
//   | Readonly<{
//     kind: "failure";
//     source: string;
//     code: "TIMEOUT" | "BAD_FORMAT";
//     retryable: boolean;
//   }>;

// function describeImportOutcome(outcome: ImportOutcome): string {
//   switch (outcome.kind) {
//     case "success":
//       return `${outcome.source}: imported ${outcome.imported}, skipped ${outcome.skipped}`;
//     case "partial":
//       return `${outcome.source}: imported ${outcome.imported}, ${outcome.errors.length} errors`;
//     case "failure":
//       return `${outcome.source}: failed (${outcome.code}), retryable=${outcome.retryable}`;
//     default:
//       const exhaustive: never = outcome;
//       return exhaustive;
//   }
// }

// // -----------------------------------------------------------------------------
// // EXERCISE 3 — Generic deduplication
// // -----------------------------------------------------------------------------
// /**
//  * A reporting tool needs to remove repeated records using a chosen property.
//  *
//  * REQUIREMENTS:
//  * 1. Implement the function using its existing generic signature.
//  * 2. Keep the FIRST record for each distinct value of `key`.
//  * 3. Preserve the order of the retained records.
//  * 4. Return a new array, even when there are no duplicates.
//  * 5. Do not mutate the input array or its objects.
//  * 6. Preserve the original entity type in the result (do not return object[]).
//  * 7. Use normal JavaScript equality semantics for a Set of property values.
//  *
//  * EXPECTED:
//  * distinctBy(records, "category") -> ids ["r-1", "r-2", "r-4"]
//  * distinctBy(records, "owner")    -> ids ["r-1", "r-3", "r-4"]
//  * distinctBy([], "id")            -> []
//  */

// function distinctBy<T, K extends keyof T>(
//   records: readonly T[],
//   key: K,
// ): T[] {
//   const seen = new Set<T[K]>();
//   return records.filter(record => {
//     const value = record[key];
//     if (seen.has(value)) return false;
//     seen.add(value);
//     return true;
//   });
// }

// // -----------------------------------------------------------------------------
// // EXERCISE 4 — Immutable settings merge
// // -----------------------------------------------------------------------------
// /**
//  * A desktop app applies partial preference changes.
//  *
//  * REQUIREMENTS:
//  * 1. Return a new AppSettings object with values from `patch` applied.
//  * 2. Keep the original values for top-level fields omitted in `patch`.
//  * 3. Merge `playback` by property: an update to volume must preserve autoplay.
//  * 4. Return a NEW top-level object AND a NEW nested playback object.
//  * 5. Do not mutate `current`, `patch`, or their nested objects.
//  * 6. Respect the existing AppSettings and SettingsPatch types.
//  *
//  * EXPECTED FOR PROVIDED DATA:
//  * mergeSettings(original, { theme: "dark", playback: { volume: 35 } })
//  * -> {
//  *      theme: "dark",
//  *      locale: "es",
//  *      playback: { autoplay: true, volume: 35 }
//  *    }
//  *
//  * mergeSettings(original, {}) -> same VALUES as original, but new objects.
//  */

// type AppSettings = Readonly<{
//   theme: "light" | "dark";
//   locale: "en" | "es";
//   playback: Readonly<{
//     autoplay: boolean;
//     volume: number;
//   }>;
// }>;

// type SettingsPatch = Partial<Omit<AppSettings, "playback">> & {
//   playback?: Partial<AppSettings["playback"]>;
// };

// function mergeSettings(
//   current: AppSettings,
//   patch: SettingsPatch,
// ): AppSettings {
//   return {
//     theme: patch.theme ?? current.theme,
//     locale: patch.locale ?? current.locale,
//     playback: {
//       ...current.playback,
//       ...patch.playback,
//     },
//   };
// }

// // -----------------------------------------------------------------------------
// // EXERCISE 5 — Parse unknown editor commands
// // -----------------------------------------------------------------------------
// /**
//  * An application receives command data from an unknown source.
//  *
//  * REQUIREMENTS:
//  * 1. Accept a value of type `unknown` and return EditorCommand | null.
//  * 2. For "rename", require a non-empty string `title` after trimming.
//  *    Return a new command with the TRIMMED title.
//  * 3. For "resize", require width and height to be POSITIVE SAFE INTEGERS.
//  * 4. For all invalid inputs, return null. Do not throw intentionally.
//  * 5. Reject null, arrays, primitives, unknown actions, and invalid fields.
//  * 6. Construct and return a NEW object; do not return the original value.
//  * 7. Use narrowing (`typeof`, `in`, Array.isArray, etc.). No `any` or `as`.
//  *
//  * EXPECTED:
//  * { action: "rename", title: "  Draft  " } -> { action: "rename", title: "Draft" }
//  * { action: "resize", width: 640, height: 480 } -> same values in new object
//  * { action: "resize", width: 0, height: 480 } -> null
//  * { action: "rename", title: "   " } -> null
//  * null -> null
//  */

// type EditorCommand =
//   | Readonly<{ action: "rename"; title: string }>
//   | Readonly<{ action: "resize"; width: number; height: number }>;

// function parseEditorCommand(input: unknown): EditorCommand | null {
//   if (
//     typeof input !== "object" ||
//     input === null ||
//     Array.isArray(input) ||
//     !("action" in input)
//   ) {
//     return null;
//   }

//   if (input.action === "rename") {
//     if (!("title" in input) || typeof input.title !== "string") {
//       return null;
//     }

//     const title = input.title.trim();
//     return title.length > 0 ? { action: "rename", title } : null;
//   }

//   if (input.action === "resize") {
//     if (
//       !("width" in input) ||
//       !("height" in input) ||
//       typeof input.width !== "number" ||
//       typeof input.height !== "number" ||
//       !Number.isSafeInteger(input.width) ||
//       !Number.isSafeInteger(input.height) ||
//       input.width <= 0 ||
//       input.height <= 0
//     ) {
//       return null;
//     }

//     return { action: "resize", width: input.width, height: input.height };
//   }

//   return null;
// }

// // -----------------------------------------------------------------------------
// // TEST DATA AND CALLS — DO NOT MODIFY
// // -----------------------------------------------------------------------------

// function check(title: string, execute: () => unknown): void {
//   try {
//     console.log(title, execute());
//   } catch (error) {
//     console.log(title, error instanceof Error ? error.message : error);
//   }
// }

// const tickets: readonly SupportTicket[] = [
//   { id: "T-10", subject: "Login loop", severity: "high", resolved: false, assignedTo: "  Mara  " },
//   { id: "T-11", subject: "Copy tweak", severity: "low", resolved: false },
//   { id: "T-12", subject: "Data export stalled", severity: "high", resolved: false },
//   { id: "T-13", subject: "Old outage", severity: "high", resolved: true },
//   { id: "T-14", subject: "Slow dashboard", severity: "high", resolved: false, assignedTo: "  " },
// ];
// check("1A", () => getPendingEscalations(tickets));
// check("1B", () => getPendingEscalations([]));

// check("2A", () => describeImportOutcome({
//   kind: "success", source: "accounts.csv", imported: 8, skipped: 2,
// }));
// check("2B", () => describeImportOutcome({
//   kind: "partial", source: "visits.csv", imported: 3, errors: ["row 2", "row 7"],
// }));
// check("2C", () => describeImportOutcome({
//   kind: "failure", source: "archive.csv", code: "TIMEOUT", retryable: true,
// }));

// type ReportRecord = Readonly<{
//   id: string;
//   category: string;
//   owner: string;
// }>;
// const records: readonly ReportRecord[] = [
//   { id: "r-1", category: "news", owner: "Ana" },
//   { id: "r-2", category: "finance", owner: "Ana" },
//   { id: "r-3", category: "news", owner: "Leo" },
//   { id: "r-4", category: "travel", owner: "Mia" },
// ];
// check("3A", () => distinctBy(records, "category").map(record => record.id));
// check("3B", () => distinctBy(records, "owner").map(record => record.id));
// const emptyRecords: readonly ReportRecord[] = [];
// check("3C", () => distinctBy(emptyRecords, "id"));

// const original: AppSettings = {
//   theme: "light",
//   locale: "es",
//   playback: { autoplay: true, volume: 70 },
// };
// const settingsPatch: SettingsPatch = {
//   theme: "dark",
//   playback: { volume: 35 },
// };
// check("4A", () => mergeSettings(original, settingsPatch));
// check("4B", () => mergeSettings(original, {}));
// check("4C immutable", () => original);
// check("4D fresh objects", () => {
//   const result = mergeSettings(original, {});
//   return result !== original && result.playback !== original.playback;
// });

// check("5A", () => parseEditorCommand({ action: "rename", title: "  Draft  " }));
// check("5B", () => parseEditorCommand({ action: "resize", width: 640, height: 480 }));
// check("5C", () => parseEditorCommand({ action: "resize", width: 0, height: 480 }));
// check("5D", () => parseEditorCommand({ action: "rename", title: "   " }));
// check("5E", () => parseEditorCommand(null));
// check("5F", () => parseEditorCommand(["rename", "Draft"]));
// check("5G", () => parseEditorCommand({ action: "rotate", degrees: 90 }));
// check("5H", () => parseEditorCommand({ action: "resize", width: 10.5, height: 200 }));
