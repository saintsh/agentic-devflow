import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type QueryKey = readonly unknown[];

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface QueryOptions<T> {
  staleTime?: number;
  retry?: number;
  retryDelayMs?: number;
  refetchOnWindowFocus?: boolean;
}

export interface QueryState<T> {
  data: T | undefined;
  error: Error | null;
  status: "pending" | "success" | "error";
  fetching: boolean;
  updatedAt: number;
}

const PENDING_STATE: QueryState<never> = Object.freeze({
  data: undefined,
  error: null,
  status: "pending",
  fetching: false,
  updatedAt: 0,
});

export function hashKey(key: QueryKey): string {
  return JSON.stringify(key);
}

interface Entry {
  key: string;
  state: QueryState<unknown>;
  fn?: () => Promise<unknown>;
  options: QueryOptions<unknown>;
  promise?: Promise<unknown>;
  listeners: Set<() => void>;
}

function errorMessage(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : "请求未完成，请重试");
}

function shouldRetry(error: unknown, attempt: number, retries: number): boolean {
  if (attempt >= retries) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return true;
}

export class QueryClient {
  private entries = new Map<string, Entry>();

  private entry(key: QueryKey): Entry {
    const id = hashKey(key);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {
        key: id,
        state: PENDING_STATE as QueryState<unknown>,
        options: {},
        listeners: new Set(),
      };
      this.entries.set(id, entry);
    }
    return entry;
  }

  private emit(entry: Entry) {
    for (const listener of entry.listeners) listener();
  }

  private update(entry: Entry, patch: Partial<QueryState<unknown>>) {
    entry.state = { ...entry.state, ...patch };
    this.emit(entry);
  }

  peek<T>(key: QueryKey): QueryState<T> {
    return (this.entries.get(hashKey(key))?.state ?? PENDING_STATE) as QueryState<T>;
  }

  getData<T>(key: QueryKey): T | undefined {
    return this.peek<T>(key).data;
  }

  subscribe(key: QueryKey, listener: () => void): () => void {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  setData<T>(key: QueryKey, updater: T | ((previous: T | undefined) => T | undefined)): T | undefined {
    const entry = this.entry(key);
    const previous = entry.state.data as T | undefined;
    const next = typeof updater === "function" ? (updater as (prev: T | undefined) => T | undefined)(previous) : updater;
    if (next === undefined) {
      this.update(entry, { data: undefined, status: "pending", error: null });
      return undefined;
    }
    this.update(entry, { data: next, status: "success", error: null, updatedAt: Date.now() });
    return next;
  }

  async fetch<T>(
    key: QueryKey,
    fn: () => Promise<T>,
    options: QueryOptions<T> = {},
    force = false,
  ): Promise<T> {
    const entry = this.entry(key);
    entry.fn = fn as () => Promise<unknown>;
    entry.options = options as QueryOptions<unknown>;
    const staleTime = options.staleTime ?? 15_000;
    const fresh =
      entry.state.data !== undefined &&
      Date.now() - entry.state.updatedAt < staleTime &&
      entry.state.error === null;
    if (!force && fresh) return entry.state.data as T;
    if (entry.promise) return entry.promise as Promise<T>;

    const retries = options.retry ?? 1;
    const retryDelay = options.retryDelayMs ?? 350;
    this.update(entry, { fetching: true, status: entry.state.data === undefined ? "pending" : entry.state.status });

    const run = async (): Promise<T> => {
      let attempt = 0;
      for (;;) {
        try {
          const data = await fn();
          entry.promise = undefined;
          this.update(entry, { data, status: "success", error: null, fetching: false, updatedAt: Date.now() });
          return data;
        } catch (raw) {
          const error = errorMessage(raw);
          if (shouldRetry(error, attempt, retries)) {
            attempt += 1;
            await new Promise((resolve) => window.setTimeout(resolve, retryDelay * attempt));
            continue;
          }
          entry.promise = undefined;
          this.update(entry, {
            error,
            status: entry.state.data === undefined ? "error" : entry.state.status,
            fetching: false,
          });
          throw error;
        }
      }
    };

    entry.promise = run();
    return entry.promise as Promise<T>;
  }

  invalidate(predicate: (key: QueryKey, serialized: string) => boolean) {
    for (const entry of this.entries.values()) {
      let key: QueryKey;
      try {
        key = JSON.parse(entry.key) as QueryKey;
      } catch {
        continue;
      }
      if (!predicate(key, entry.key)) continue;
      const hadData = entry.state.data !== undefined;
      this.update(entry, { updatedAt: 0 });
      if (entry.listeners.size > 0 && entry.fn) {
        void this.fetch(key, entry.fn as () => Promise<unknown>, entry.options, true).catch(() => undefined);
      } else if (!hadData) {
        // Nothing active; the next subscriber will fetch from scratch.
      }
    }
  }

  invalidatePrefix(prefix: QueryKey) {
    const serialized = hashKey(prefix).slice(0, -1);
    this.invalidate((_, key) => key.startsWith(serialized));
  }

  invalidateAll() {
    this.invalidate(() => true);
  }
}

const QueryContext = createContext<QueryClient | null>(null);

export function QueryProvider({ client, children }: { client: QueryClient; children: ReactNode }) {
  return <QueryContext.Provider value={client}>{children}</QueryContext.Provider>;
}

export function useQueryClient(): QueryClient {
  const client = useContext(QueryContext);
  if (!client) throw new Error("useQueryClient must be used inside QueryProvider");
  return client;
}

export interface UseQueryOptions<T> extends QueryOptions<T> {
  enabled?: boolean;
}

export function useQuery<T>(options: {
  queryKey: QueryKey;
  queryFn: () => Promise<T>;
  enabled?: boolean;
} & UseQueryOptions<T>) {
  const client = useQueryClient();
  const { queryKey, queryFn, enabled = true } = options;
  const serialized = hashKey(queryKey);
  const keyRef = useRef(queryKey);
  keyRef.current = queryKey;
  const fnRef = useRef(queryFn);
  fnRef.current = queryFn;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const subscribe = useCallback((listener: () => void) => client.subscribe(queryKey, listener), [client, serialized]);
  const getSnapshot = useCallback(() => client.peek<T>(queryKey), [client, serialized]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!enabled) return;
    void client
      .fetch(keyRef.current, () => fnRef.current(), {
        staleTime: optionsRef.current.staleTime,
        retry: optionsRef.current.retry,
        retryDelayMs: optionsRef.current.retryDelayMs,
        refetchOnWindowFocus: optionsRef.current.refetchOnWindowFocus,
      })
      .catch(() => undefined);
  }, [client, serialized, enabled]);

  useEffect(() => {
    if (!enabled || options.refetchOnWindowFocus === false) return;
    const onFocus = () => {
      const current = client.peek<T>(keyRef.current);
      const staleTime = optionsRef.current.staleTime ?? 15_000;
      if (current.data === undefined || Date.now() - current.updatedAt >= staleTime) {
        void client.fetch(keyRef.current, () => fnRef.current(), optionsRef.current, true).catch(() => undefined);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [client, serialized, enabled]);

  const refetch = useCallback(
    () => client.fetch(keyRef.current, () => fnRef.current(), optionsRef.current, true),
    [client, serialized],
  );

  return {
    ...state,
    isPending: state.status === "pending" && state.data === undefined,
    isError: state.error !== null && state.data === undefined,
    isFetching: state.fetching,
    refetch,
  };
}

export interface MutationCallbacks<TData, TVars, TContext> {
  onMutate?: (variables: TVars) => Promise<TContext> | TContext;
  onSuccess?: (data: TData, variables: TVars, context: TContext | undefined) => Promise<void> | void;
  onError?: (error: Error, variables: TVars, context: TContext | undefined) => Promise<void> | void;
  onSettled?: (
    data: TData | undefined,
    error: Error | null,
    variables: TVars,
    context: TContext | undefined,
  ) => Promise<void> | void;
}

export function useMutation<TData, TVars = void, TContext = unknown>(options: {
  mutationFn: (variables: TVars) => Promise<TData>;
} & MutationCallbacks<TData, TVars, TContext>) {
  const [state, setState] = useState<{ pending: boolean; error: Error | null; data?: TData }>({
    pending: false,
    error: null,
  });
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const mutateAsync = useCallback(async (variables: TVars): Promise<TData> => {
    setState((previous) => ({ ...previous, pending: true, error: null }));
    let context: TContext | undefined;
    try {
      context = await optionsRef.current.onMutate?.(variables);
      const data = await optionsRef.current.mutationFn(variables);
      await optionsRef.current.onSuccess?.(data, variables, context);
      await optionsRef.current.onSettled?.(data, null, variables, context);
      setState({ pending: false, error: null, data });
      return data;
    } catch (raw) {
      const error = errorMessage(raw);
      await optionsRef.current.onError?.(error, variables, context);
      await optionsRef.current.onSettled?.(undefined, error, variables, context);
      setState((previous) => ({ ...previous, pending: false, error }));
      throw error;
    }
  }, []);

  const mutate = useCallback(
    (variables: TVars) => {
      void mutateAsync(variables).catch(() => undefined);
    },
    [mutateAsync],
  );

  const reset = useCallback(() => setState({ pending: false, error: null }), []);

  return { mutate, mutateAsync, reset, isPending: state.pending, error: state.error, data: state.data };
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("无法连接到控制面，请确认服务正在运行", 0);
  }
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message =
      typeof body === "object" && body && "error" in body
        ? String((body as { error: unknown }).error)
        : `请求失败（${response.status}）`;
    throw new ApiError(message, response.status, body);
  }
  return body as T;
}

export async function apiPost<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("无法连接到控制面，请确认服务正在运行", 0);
  }
  const contentType = response.headers.get("content-type") ?? "";
  const data = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message =
      typeof data === "object" && data && "error" in data
        ? String((data as { error: unknown }).error)
        : `操作失败（${response.status}）`;
    throw new ApiError(message, response.status, data);
  }
  return data as T;
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function usePersistentState<T>(key: string, initial: T | (() => T)) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) return JSON.parse(raw) as T;
    } catch {
      // Private mode / corrupted JSON falls back to the default.
    }
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage can be unavailable; the in-memory value still works.
    }
  }, [key, value]);
  return [value, setValue] as const;
}

export function useMountedRef() {
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  return mounted;
}

export function createQueryClient() {
  return new QueryClient();
}

export function useQueryContext() {
  return useMemo(() => ({}), []);
}
