import { z } from "zod";
const moduleName = z.string().regex(/^reference\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/);
const alias = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{1,62}$/)
  .refine((id) => !["agent", "local", "system"].includes(id));
const text = z.string().min(1).max(256).regex(/^\S+$/);
const requiredRoles = ["requester", "rd", "owner", "auditor", "admin"] as const;
const access = z.enum([...requiredRoles, "designer", "qa"]);
const person = z
  .object({ id: alias, subject: text, role: access, modules: z.array(moduleName).min(1).max(100) })
  .strict();
const EnterpriseKeys = z
  .array(
    z
      .object({
        kty: z.literal("RSA"),
        kid: text,
        alg: z.literal("RS256"),
        use: z.literal("sig"),
        n: z.string().regex(/^[\w-]{342,1366}$/),
        e: z.literal("AQAB"),
      })
      .strict()
  )
  .min(1)
  .max(8)
  .refine(
    (keys) => new Set(keys.map((k) => k.kid)).size === keys.length && new Set(keys.map((k) => k.n)).size === keys.length
  );
const login = z
  .object({
    authorizeUrl: z.string().url(),
    tokenUrl: z.string().url(),
    redirectUri: z
      .string()
      .url()
      .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/enterprise\/callback$/),
  })
  .strict();
export const FederationClaimsSchema = z
  .object({
    iss: text,
    aud: text,
    tid: text,
    client_id: text,
    directoryId: z.string().uuid(),
    revision: z.number().int().positive().safe(),
    iat: z.number().int().nonnegative().safe(),
    exp: z.number().int().positive().safe(),
    keys: EnterpriseKeys,
    members: z
      .array(z.object({ sub: text, active: z.boolean() }).strict())
      .min(5)
      .max(5000),
  })
  .strict();
export const EnterpriseTrustSchema = z
  .object({
    version: z.enum(["reference.identity.v1", "reference.identity.v2"]),
    project: z.literal("reference"),
    issuer: z
      .string()
      .url()
      .startsWith("https://")
      .refine((v) => {
        const u = new URL(v);
        return !u.search && !u.hash && !u.username && !u.password;
      }),
    tenant: text,
    audience: text,
    clientId: text,
    directory: z.string().startsWith("/").max(1024),
    directoryId: z.string().uuid(),
    keys: EnterpriseKeys,
    login: login.optional(),
    members: z.array(person).min(5).max(5000),
  })
  .strict()
  .refine(
    (t) =>
      new Set(t.members.map((p) => p.id)).size === t.members.length &&
      new Set(t.members.map((p) => p.subject)).size === t.members.length &&
      requiredRoles.every(role => t.members.some(p => p.role === role)) &&
      (!t.login ||
        (t.version === "reference.identity.v2" &&
          [t.login.authorizeUrl, t.login.tokenUrl].every((value) => {
            try {
              const u = new URL(value);
              return (
                u.origin === new URL(t.issuer).origin &&
                u.protocol === "https:" &&
                !u.username &&
                !u.password &&
                !u.search &&
                !u.hash
              );
            } catch {
              return false;
            }
          }) &&
          t.login.authorizeUrl !== t.login.tokenUrl))
  );
export const DirectoryActionSchema = z
  .object({
    action: z.enum(["revoke", "reinstate", "pause", "resume"]),
    target: z.union([alias, moduleName]),
    sequence: z.number().int().min(0).safe(),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((v) => !/(bearer|eyJ|https?:|[\x00-\x1f])/i.test(v)),
  })
  .strict();
export type EnterpriseTrust = z.infer<typeof EnterpriseTrustSchema>;
export type DirectoryAction = z.infer<typeof DirectoryActionSchema>;
export type EmployeeRole = z.infer<typeof access>;
// These acknowledgements concern handoff material only. They confer no QA or release permission.
export const HandoffCommandSchema = z.object({
  action: z.enum(["submit", "receive", "return"]),
  revision: z.number().int().positive(),
  receipt: z.string().regex(/^[a-f0-9]{64}$/),
  patch: z.string().regex(/^[a-f0-9]{64}$/),
  cursor: z.number().int().safe().nonnegative(),
  reason: DirectoryActionSchema.shape.reason,
}).strict();
export const TeamObservationSchema = HandoffCommandSchema.omit({ reason: true, action: true }).extend({
  action: z.literal("observe"),
  jobId: z.string().min(1).max(128),
  cursor: z.number().int().safe().positive(),
  note: HandoffCommandSchema.shape.reason,
}).strict();
export type HandoffCommand = z.infer<typeof HandoffCommandSchema>;
export type HandoffEvent = Pick<HandoffCommand, "action" | "reason"> & {
  actor: string; role: "rd" | "designer" | "qa"; at: string; seq: number; active: boolean;
};
export type Handoff = {
  cursor: number;
  phase: "development" | "waiting" | "returned" | "received";
  pending: HandoffEvent["role"][];
  events: HandoffEvent[];
};
// This principal only exists after token and directory verification. No raw
// subject, token, email or bearer secret is written to a workbench record.
export type EnterprisePrincipal = {
  id: string;
  role: EmployeeRole;
  epoch: number;
  expires: number;
  credential: string;
  signer?: string;
};
export type EnterpriseAuthority = {
  pin: string;
  state(module: string): { epoch: number; suspended: boolean };
  active(module: string, actor: string, role: EmployeeRole, epoch: number): boolean;
  principal(): EnterprisePrincipal | undefined;
};
