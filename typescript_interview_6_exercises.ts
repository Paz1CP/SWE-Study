
// ============================================================================
// EXERCISE 1 — TYPED PICK (TypeScript generics; typical interview utility)
// ============================================================================
/**
 * A backend needs to construct small public DTOs from larger database records.
 *
 * REQUIREMENTS:
 * 1. Return a NEW object containing only the properties listed in `keys`.
 * 2. Preserve each property's original value and its TypeScript type.
 * 3. The compiler must reject keys that are not part of T.
 * 4. Do not modify source or keys.
 * 5. Work with any object T, including keys whose values are undefined.
 * 6. When keys is empty, return an empty object.
 *
 * EXPECTED:
 * pickFields(employee, ["id", "name"]) -> { id: "e-1", name: "Sam" }
 * pickFields(employee, ["active"])     -> { active: true }
 * pickFields(employee, [])             -> {}
 */
function pickFields<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): Pick<T, K> {
  let picked = {} as Pick<T, K>
  for (const key of keys) {
    picked[key] = source[key]

  }
  return picked;
}

// ============================================================================
// EXERCISE 2 — GENERIC GROUP BY (backend data aggregation)
// ============================================================================
/**
 * A reporting backend groups arbitrary records using a caller-supplied key.
 *
 * REQUIREMENTS:
 * 1. Return Map<K, T[]> using the provided generic signature.
 * 2. Each record is placed in exactly one group, selected by getKey(record).
 * 3. Preserve the original order of records inside each group.
 * 4. Preserve the order in which groups first appear.
 * 5. Return a new Map and new arrays; do not mutate items.
 * 6. Return an empty Map for an empty input.
 * 7. Support both string and number keys; preserve their types.
 *
 * EXPECTED FOR THE DATA BELOW:
 * groupBy(logs, item => item.level).get("error") -> ids ["l-2", "l-4"]
 * groupBy(logs, item => item.service).get("api") -> ids ["l-1", "l-2", "l-4"]
 */
function groupBy<T, K extends string | number>(
  items: readonly T[],
  getKey: (item: T) => K,
): Map<K, T[]> {
  const grouped = new Map<K, T[]>();

  for (const item of items) {
    const key = getKey(item);
    const group = grouped.get(key);

    if (group) {
      group.push(item);
    } else {
      grouped.set(key, [item]);
    }
  }

  return grouped;
}

// ============================================================================
// EXERCISE 3 — SAFE JSON PARSE WITH RESULT<T> (backend data boundaries)
// ============================================================================
/**
 * A service receives JSON strings and validates their decoded content through
 * a supplied type guard. The parser must never throw to its caller.
 *
 * REQUIREMENTS:
 * 1. Decode `raw` using JSON.parse.
 * 2. If JSON is malformed, return { ok: false, error: "INVALID_JSON" }.
 * 3. If JSON parses but `isValid(decoded)` returns false, return
 *    { ok: false, error: "INVALID_DATA" }.
 * 4. Otherwise return { ok: true, value: decoded } with value typed as T.
 * 5. Handle errors thrown by JSON.parse; do not silently turn them into success.
 * 6. Do not use `any`; preserve generic type T in the successful result.
 * 7. If the validator itself throws, return INVALID_DATA.
 * 8. Do not implement a second validator; use the provided guard.
 *
 * EXPECTED:
 * valid valid JSON -> success with typed data
 * invalid field types -> INVALID_DATA
 * invalid JSON syntax -> INVALID_JSON
 */
type ParseResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; error: "INVALID_JSON" | "INVALID_DATA" }>;

function parseJsonWith<T>(
  raw: string,
  isValid: (value: unknown) => value is T,
): ParseResult<T> {
  let decoded: unknown;

  try {
    decoded = JSON.parse(raw);
  } catch {
    return { ok: false, error: "INVALID_JSON" };
  }

  try {
    if (!isValid(decoded)) {
      return { ok: false, error: "INVALID_DATA" };
    }

    return { ok: true, value: decoded };
  } catch {
    return { ok: false, error: "INVALID_DATA" };
  }
}

type SensorSample = Readonly<{
  device: string;
  temperature: number;
}>;

// This is PROVIDED validation code; do not modify it.
function isSensorSample(value: unknown): value is SensorSample {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return (
    "device" in value &&
    typeof value.device === "string" &&
    "temperature" in value &&
    typeof value.temperature === "number" &&
    Number.isFinite(value.temperature)
  );
}

// ============================================================================
// EXERCISE 4 — STATE REDUCER (discriminated unions + generic data)
// ============================================================================
/**
 * A client displays the state of a background data request. Requests can be
 * superseded; responses from an older request must not overwrite a newer one.
 *
 * REQUIREMENTS:
 * 1. "start": return loading with the action's requestId, from ANY state.
 * 2. "resolve": only when current state is loading AND requestId matches;
 *    return success with the same requestId and the supplied data.
 * 3. "reject": same condition; return error with requestId and message.
 * 4. "reset": return idle from ANY state.
 * 5. For ignored actions, return the SAME state object (same reference).
 * 6. Preserve generic T from the action through the resulting success state.
 * 7. Handle every action type explicitly; do not use `any` or type assertions.
 *
 * EXPECTED:
 * idle + start("r1")           -> loading("r1")
 * loading("r1") + resolve("r0") -> SAME loading object
 * loading("r1") + resolve("r1") -> success(data)
 */
type RemoteState<T> =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "loading"; requestId: string }>
  | Readonly<{ status: "success"; requestId: string; data: T }>
  | Readonly<{ status: "error"; requestId: string; message: string }>;

type RemoteAction<T> =
  | Readonly<{ type: "start"; requestId: string }>
  | Readonly<{ type: "resolve"; requestId: string; data: T }>
  | Readonly<{ type: "reject"; requestId: string; message: string }>
  | Readonly<{ type: "reset" }>;

function reduceRemoteState<T>(
  state: RemoteState<T>,
  action: RemoteAction<T>,
): RemoteState<T> {
  switch (action.type) {
    case "start":
      return { status: "loading", requestId: action.requestId };
    case "resolve":
      if (state.status === "loading" && state.requestId === action.requestId) {
        return { status: "success", requestId: action.requestId, data: action.data };
      }
      return state;
    case "reject":
      if (state.status === "loading" && state.requestId === action.requestId) {
        return { status: "error", requestId: action.requestId, message: action.message };
      }
      return state;
    case "reset":
      return { status: "idle" };
  }
}

// ============================================================================
// EXERCISE 5 — TYPED EVENT BUS (pub/sub; backend and full-stack)
// ============================================================================
/**
 * A system coordinates document lifecycle events between unrelated services.
 *
 * REQUIREMENTS:
 * 1. Implement both on and emit without changing their signatures.
 * 2. on(event, listener) registers the callback and returns an unsubscribe fn.
 * 3. emit(event, payload) calls current listeners in registration order.
 * 4. emit returns the NUMBER of listeners invoked; return 0 if there are none.
 * 5. Unsubscribe removes only the specific registration; calling it twice is safe.
 * 6. Registering the same callback twice is TWO subscriptions.
 * 7. During emit, use a snapshot of current listeners: subscribe/unsubscribe
 *    inside a callback must NOT change which listeners run in that emission.
 * 8. Each event name restricts the allowed payload type at compile time.
 * 9. Do not use `any` or disable compiler checks.
 *
 * EXPECTED:
 * const stop = bus.on("document.saved", handler)
 * bus.emit("document.saved", { documentId: "d1", version: 2 }) -> 1
 * stop(); bus.emit("document.saved", { documentId: "d2", version: 3 }) -> 0
 */
type SystemEvents = {
  "document.saved": Readonly<{ documentId: string; version: number }>;
  "session.expired": Readonly<{
    userId: string;
    reason: "timeout" | "revoked";
  }>;
};

class TypedEventBus<Events extends object> {
  // You may add private fields or helper methods inside this class.
  private listeners: {
    [K in keyof Events]?: Array<(payload: Events[K]) => void>;
  } = {};

  on<K extends keyof Events>(
    event: K,
    listener: (payload: Events[K]) => void,
  ): () => void {
    const listeners = this.listeners[event] ?? [];
    listeners.push(listener);
    this.listeners[event] = listeners;

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;

      const current = this.listeners[event];
      if (!current) {
        return;
      }

      const index = current.indexOf(listener);
      if (index >= 0) {
        current.splice(index, 1);
      }
    };
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): number {
    const listeners = this.listeners[event];
    if (!listeners) {
      return 0;
    }

    for (const listener of [...listeners]) {
      listener(payload);
    }

    return listeners.length;
  }
}

// ============================================================================
// EXERCISE 6 — DEEP READONLY (type-level coding interview)
// ============================================================================
/**
 * A shared configuration package needs a utility that recursively marks
 * nested object properties as readonly, including properties inside arrays.
 *
 * REQUIREMENTS:
 * 1. Implement DeepReadonly<T> AS A TYPE, not a runtime function.
 * 2. Primitive values (string, number, boolean, null, undefined) are unchanged.
 * 3. For ordinary objects, every property becomes readonly recursively.
 * 4. Arrays become readonly arrays; their element types are transformed too.
 * 5. Preserve optional properties and literal unions.
 * 6. The exact compile-time assertions below must pass.
 * 7. For this exercise, assume T does not include functions, Date, Map or Set.
 *
 * EXPECTED EXAMPLE:
 * { region: { id: string }, tags: string[] }
 *     -> { readonly region: { readonly id: string }, readonly tags: readonly string[] }
 *
 * TEST NOTE: `tsc --noEmit` will report the assertions as errors UNTIL
 * your DeepReadonly<T> implementation is correct.
 */
type DeepReadonly<T> = T extends readonly unknown[]
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;

// ============================================================================
// PROVIDED TESTS — DO NOT MODIFY
// ============================================================================

function check(title: string, execute: () => unknown): void {
  try {
    console.log(title, execute());
  } catch (error) {
    console.log(title, error instanceof Error ? error.message : error);
  }
}

function equal(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

const employee = {
  id: "e-1",
  name: "Sam",
  department: "design",
  active: true,
};
check("1A", () => equal(pickFields(employee, ["id", "name"]), { id: "e-1", name: "Sam" }));
check("1B", () => equal(pickFields(employee, ["active"]), { active: true }));
check("1C", () => equal(pickFields(employee, []), {}));
check("1D unchanged", () => employee);

const logs = [
  { id: "l-1", service: "api", level: "info" },
  { id: "l-2", service: "api", level: "error" },
  { id: "l-3", service: "worker", level: "info" },
  { id: "l-4", service: "api", level: "error" },
] as const;
check("2A", () => groupBy(logs, (item) => item.level).get("error")?.map((item) => item.id));
check("2B", () => groupBy(logs, (item) => item.service).get("api")?.map((item) => item.id));
check("2C numeric", () => [...groupBy([12, 15, 22], (n) => Math.floor(n / 10)).entries()]);
check("2D empty", () => [...groupBy([] as number[], (n) => n).entries()]);

check("3A", () => parseJsonWith('{"device":"s-1","temperature":22.5}', isSensorSample));
check("3B", () => parseJsonWith('{"device":"s-1","temperature":"warm"}', isSensorSample));
check("3C", () => parseJsonWith('{bad json}', isSensorSample));
check("3D", () => parseJsonWith('null', isSensorSample));
check("3E guard throws", () => parseJsonWith('{}', (_value): _value is SensorSample => { throw new Error("validator failed"); }));

const initial: RemoteState<string[]> = { status: "idle" };
const loading = reduceRemoteState(initial, { type: "start", requestId: "r1" });
const stale = reduceRemoteState(loading, { type: "resolve", requestId: "r0", data: ["old"] });
const success = reduceRemoteState(loading, { type: "resolve", requestId: "r1", data: ["fresh"] });
check("4A", () => loading);
check("4B stale identity", () => stale === loading);
check("4C", () => success);
check("4D reset", () => reduceRemoteState(success, { type: "reset" }));
check("4E ignored reject", () =>
  reduceRemoteState(success, { type: "reject", requestId: "r1", message: "late" }) === success,
);
check("4F reject while loading", () =>
  reduceRemoteState(loading, { type: "reject", requestId: "r1", message: "offline" }),
);

const bus = new TypedEventBus<SystemEvents>();
const messages: string[] = [];
const sameListener = (payload: SystemEvents["document.saved"]) => {
  messages.push(`saved:${payload.documentId}:${payload.version}`);
};
const stopFirst = bus.on("document.saved", sameListener);
const stopSecond = bus.on("document.saved", sameListener);
check("5A emit twice", () => bus.emit("document.saved", { documentId: "d1", version: 2 }));
stopFirst();
check("5B emit once", () => bus.emit("document.saved", { documentId: "d2", version: 3 }));
stopFirst();
stopSecond();
check("5C emit none", () => bus.emit("document.saved", { documentId: "d3", version: 4 }));
check("5D messages", () => messages);

const snapshotBus = new TypedEventBus<SystemEvents>();
const snapshotCalls: string[] = [];
let stopLate = () => { };
snapshotBus.on("session.expired", () => {
  snapshotCalls.push("first");
  stopLate();
  snapshotBus.on("session.expired", () => snapshotCalls.push("new"));
});
stopLate = snapshotBus.on("session.expired", () => snapshotCalls.push("second"));
check("5E snapshot count", () =>
  snapshotBus.emit("session.expired", { userId: "u1", reason: "timeout" }),
);
check("5F snapshot calls", () => snapshotCalls);

// Compile-time only assertions for exercises 1, 3, 5 and 6.
// The function below is never called, but tsc checks its body.
function compileTimeChecks(): void {
  const picked = pickFields(employee, ["id", "active"]);
  const typedId: string = picked.id;
  const typedActive: boolean = picked.active;
  void typedId;
  void typedActive;

  // @ts-expect-error: unsupported property must fail to compile
  pickFields(employee, ["missing"]);

  const parsed = parseJsonWith('{"device":"x","temperature":1}', isSensorSample);
  if (parsed.ok) {
    const value: SensorSample = parsed.value;
    void value;
  } else {
    const error: "INVALID_JSON" | "INVALID_DATA" = parsed.error;
    void error;
  }

  // @ts-expect-error: wrong payload for document.saved
  bus.emit("document.saved", { documentId: 123, version: "2" });
  // @ts-expect-error: unsupported event name
  bus.emit("document.deleted", { documentId: "d1" });
  // @ts-expect-error: invalid session reason
  bus.emit("session.expired", { userId: "u1", reason: "expired" });
}

type Equal<A, B> =
  (<X>() => X extends A ? 1 : 2) extends
  (<X>() => X extends B ? 1 : 2) ? true : false;
type Expect<T extends true> = T;

type ExampleConfig = {
  server: { host: string; ports: number[] };
  options?: { enabled: boolean; tags: { id: string }[] };
  region: "eu" | "us";
};
type ExpectedReadonlyConfig = {
  readonly server: { readonly host: string; readonly ports: readonly number[] };
  readonly options?: {
    readonly enabled: boolean;
    readonly tags: readonly { readonly id: string }[];
  };
  readonly region: "eu" | "us";
};
type _Case6A = Expect<Equal<DeepReadonly<ExampleConfig>, ExpectedReadonlyConfig>>;
type _Case6B = Expect<Equal<DeepReadonly<readonly [1, { name: string }]>, readonly [1, { readonly name: string }]>>;
type _Case6C = Expect<Equal<DeepReadonly<string | null>, string | null>>;

console.log("Type checks for exercise 6 are compile-time only.");
