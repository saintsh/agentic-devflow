import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { z } from "zod";

export const ROLES = ["all", "pm", "designer", "qa", "rd"] as const;
export type Role = (typeof ROLES)[number];

export const REQUIREMENT_TABS = [
  "overview",
  "prd",
  "design",
  "walkthrough",
  "qa",
  "builds",
  "readiness",
] as const;
export type RequirementTab = (typeof REQUIREMENT_TABS)[number];

export const RELEASE_TABS = ["overview", "guard", "quality", "incidents", "feedback"] as const;
export type ReleaseTab = (typeof RELEASE_TABS)[number];

export const INSIGHT_TABS = ["efficiency", "replays", "knowledge", "benefit", "cycle"] as const;
export type InsightTab = (typeof INSIGHT_TABS)[number];

export const SETTINGS_TABS = ["engine", "diagnostics", "routing", "governance"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const REQUIREMENT_VIEWS = ["board", "list", "tasks", "walkthrough", "qa", "builds"] as const;
export type RequirementView = (typeof REQUIREMENT_VIEWS)[number];

export interface RequirementFilters {
  owner: string;
  version: string;
  epic: string;
  platform: string;
  risk: boolean;
  dependency: boolean;
}

export type AppRoute =
  | { name: "inbox"; item?: string }
  | { name: "requirements"; view: RequirementView; filters: RequirementFilters }
  | { name: "requirement"; reqId: string; tab: RequirementTab; focus?: string }
  | { name: "release"; tab: ReleaseTab; version?: string }
  | { name: "insights"; tab: InsightTab }
  | { name: "settings"; tab: SettingsTab }
  | { name: "not-found"; path: string };

const roleSchema = z.enum(ROLES);
const requirementTabSchema = z.enum(REQUIREMENT_TABS);
const releaseTabSchema = z.enum(RELEASE_TABS);
const insightTabSchema = z.enum(INSIGHT_TABS);
const settingsTabSchema = z.enum(SETTINGS_TABS);
const requirementViewSchema = z.enum(REQUIREMENT_VIEWS);
const reqIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,80}$/);
const optionalText = (max = 80) =>
  z
    .string()
    .trim()
    .max(max)
    .catch("")
    .optional()
    .default("");
const boolParam = z
  .union([z.literal("1"), z.literal("true"), z.literal("")])
  .transform((value) => value !== "")
  .catch(false);

const searchSchema = z.object({
  role: roleSchema.optional().catch(undefined),
  layout: z.enum(["board", "list"]).optional().catch(undefined),
  view: requirementViewSchema.optional().catch(undefined),
  taskStatus: z.enum(["all", "manual", "active", "blocked", "history"]).catch("all"),
  q: z.string().max(120).catch(""),
  queue: z.enum(["urgent", "decision", "running"]).optional().catch(undefined),
  stage: optionalText(32),
  revision: optionalText(20),
  candidate: optionalText(320),
  attempt: optionalText(320),
  owner: optionalText(),
  version: optionalText(),
  epic: optionalText(),
  platform: optionalText(24),
  risk: boolParam,
  dependency: boolParam,
  item: optionalText(320).optional(),
  focus: optionalText(320).optional(),
  versionName: optionalText(80).optional(),
});

type SearchState = z.infer<typeof searchSchema>;

export interface AppLocation {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  route: AppRoute;
  role?: Role;
  searchState: SearchState;
}

export function parseRoute(pathname: string, rawSearch: string): { route: AppRoute; search: SearchState; role?: Role } {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  const raw = Object.fromEntries(new URLSearchParams(rawSearch).entries());
  const parsed = searchSchema.safeParse(raw);
  const search = parsed.success ? parsed.data : searchSchema.parse({});
  let segments: string[];
  try {
    segments = normalized.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { route: { name: "not-found", path: normalized }, search, role: search.role };
  }

  if ((raw.item && !search.item) || (raw.focus && !search.focus)) {
    return { route: { name: "not-found", path: normalized }, search, role: search.role };
  }
  if (normalized === "/" || normalized === "/inbox") {
    return {
      route: { name: "inbox", item: search.item || undefined },
      search,
      role: search.role,
    };
  }

  if (segments[0] === "requirements") {
    if (segments.length === 1) {
      const view: RequirementView =
        search.view ?? (search.layout === "list" ? "list" : "board");
      return {
        route: {
          name: "requirements",
          view,
          filters: {
            owner: search.owner,
            version: search.version,
            epic: search.epic,
            platform: search.platform,
            risk: search.risk,
            dependency: search.dependency,
          },
        },
        search,
        role: search.role,
      };
    }
    if (segments.length === 2 && requirementViewSchema.safeParse(segments[1]).success) {
      return {
        route: {
          name: "requirements",
          view: segments[1] as RequirementView,
          filters: {
            owner: search.owner,
            version: search.version,
            epic: search.epic,
            platform: search.platform,
            risk: search.risk,
            dependency: search.dependency,
          },
        },
        search,
        role: search.role,
      };
    }
    if (segments.length <= 3 && reqIdSchema.safeParse(segments[1]).success) {
      const reqId = segments[1]!;
      const tabCandidate = segments[2] ? requirementTabSchema.safeParse(segments[2]) : undefined;
      return {
        route: {
          name: "requirement",
          reqId,
          tab: tabCandidate?.success ? tabCandidate.data : "overview",
          focus: search.item || search.focus || undefined,
        },
        search,
        role: search.role,
      };
    }
  }

  if (segments[0] === "release") {
    const tab = segments[1] ? releaseTabSchema.safeParse(segments[1]) : undefined;
    return {
      route: {
        name: "release",
        tab: tab?.success ? tab.data : "overview",
        version: search.versionName || undefined,
      },
      search,
      role: search.role,
    };
  }

  if (segments[0] === "insights") {
    const tab = segments[1] ? insightTabSchema.safeParse(segments[1]) : undefined;
    return {
      route: { name: "insights", tab: tab?.success ? tab.data : "efficiency" },
      search,
      role: search.role,
    };
  }

  if (segments[0] === "settings") {
    const tab = segments[1] ? settingsTabSchema.safeParse(segments[1]) : undefined;
    return {
      route: { name: "settings", tab: tab?.success ? tab.data : "engine" },
      search,
      role: search.role,
    };
  }

  return { route: { name: "not-found", path: normalized }, search, role: search.role };
}

function readLocation(): AppLocation {
  const { pathname, search, hash } = window.location;
  const { search: searchState, route, role } = parseRoute(pathname, search);
  return { pathname, search, hash, state: window.history.state, route, role, searchState };
}

interface RouterValue {
  location: AppLocation;
  navigate: (
    to: string,
    options?: { replace?: boolean; state?: unknown; keepRole?: boolean },
  ) => void;
  back: () => void;
  role: Role | undefined;
}

const RouterContext = createContext<RouterValue | null>(null);

function withRole(to: string, role: Role | undefined, keepRole: boolean | undefined): string {
  if (!role || keepRole === false) return to;
  const url = new URL(to, window.location.origin);
  if (!url.searchParams.has("role") && role !== "all") url.searchParams.set("role", role);
  return url.pathname + url.search + url.hash;
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<AppLocation>(() => readLocation());

  useEffect(() => {
    const onPop = () => setLocation(readLocation());
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, []);

  const navigate = useCallback<RouterValue["navigate"]>(
    (to, options) => {
      const current = readLocation();
      const target = withRole(to, current.role, options?.keepRole);
      if (options?.replace) window.history.replaceState(options.state ?? null, "", target);
      else {
        window.history.replaceState({ ...window.history.state, scrollY: window.scrollY }, "");
        window.history.pushState(options?.state ?? null, "", target);
      }
      setLocation(readLocation());
    },
    [],
  );

  const back = useCallback(() => window.history.back(), []);

  const value = useMemo<RouterValue>(
    () => ({ location, navigate, back, role: location.role }),
    [location, navigate, back],
  );

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterValue {
  const value = useContext(RouterContext);
  if (!value) throw new Error("useRouter must be used inside RouterProvider");
  return value;
}

export function useOptionalRouter(): RouterValue | null {
  return useContext(RouterContext);
}

export function searchParams(
  values: Record<string, string | number | boolean | undefined | null>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === "" || value === false) continue;
    params.set(key, value === true ? "1" : String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function inboxPath(role: Role, item?: string, q?: string, queue?: SearchState["queue"]): string {
  return "/inbox" + searchParams({ role: role === "all" ? undefined : role, item, q, queue });
}

export function requirementsPath(
  role: Role,
  options: {
    view?: RequirementView;
    filters?: Partial<RequirementFilters>;
    stage?: string;
    q?: string;
    taskStatus?: SearchState["taskStatus"];
  } = {},
): string {
  const view = options.view ?? "board";
  const base = view === "board" ? "/requirements" : `/requirements/${view}`;
  const f = options.filters ?? {};
  return (
    base +
    searchParams({
      role: role === "all" ? undefined : role,
      q: options.q,
      stage: options.stage,
      taskStatus: options.taskStatus === "all" ? undefined : options.taskStatus,
      owner: f.owner,
      version: f.version,
      epic: f.epic,
      platform: f.platform,
      risk: f.risk ? "1" : undefined,
      dependency: f.dependency ? "1" : undefined,
    })
  );
}

export function requirementPath(
  role: Role,
  reqId: string,
  tab: RequirementTab = "overview",
  focus?: string,
): string {
  return (
    `/requirements/${encodeURIComponent(reqId)}/${tab}` +
    searchParams({ role: role === "all" ? undefined : role, item: focus })
  );
}

export function releasePath(role: Role, tab: ReleaseTab = "overview", version?: string): string {
  return `/release/${tab}` + searchParams({ role: role === "all" ? undefined : role, versionName: version });
}

export function insightsPath(role: Role, tab: InsightTab = "efficiency"): string {
  return `/insights/${tab}` + searchParams({ role: role === "all" ? undefined : role });
}

export function settingsPath(role: Role, tab: SettingsTab = "engine"): string {
  return `/settings/${tab}` + searchParams({ role: role === "all" ? undefined : role });
}

export function Link({
  to,
  onClick,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string }) {
  const router = useOptionalRouter();
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      !router ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      rest.target === "_blank"
    )
      return;
    event.preventDefault();
    router.navigate(to);
  };
  return <a href={to} onClick={handleClick} {...rest} />;
}
