// Feature flags: every Tabby feature that can be switched on or off has exactly one flag here, and the
// flag is that feature's default for anyone who has not chosen in Settings. Everything else is derived
// from this registry automatically:
//   - the settings defaults (src/core.ts DEFAULTS),
//   - build overrides: TABBY_FLAGS="dedupeOnNavigate=true,focusLimitEnabled=true" bun run build,
//   - the browser test that a build with every flag flipped starts with every feature flipped,
//   - the flags table in PRODUCT.md (bun run flags:docs; bun run check fails when it is stale).
// To add a feature: add its flag here, then read it through FLAGS (never hard-code the default).
// The build bakes the result in: no runtime fetch, nothing leaves the machine.

export const FLAG_REGISTRY = {
  autoOrganize: { default: true, feature: "Group existing and newly opened tabs into site groups automatically" },
  useSiteIcons: { default: true, feature: "Compact symbols as group titles for recognized sites (𝕏, ▶, 👽…)" },
  collapseOnLeave: { default: true, feature: "Collapse the group you leave and expand the one you enter" },
  collapseInactive: { default: true, feature: "Collapse groups no tab has used for the inactive period" },
  dedupeOnNavigate: { default: false, feature: "Close duplicate tabs automatically whenever a tab navigates (Organize still removes duplicates)" },
  stripTracking: { default: true, feature: "Ignore tracking parameters (utm_*, fbclid, gclid…) when matching duplicates" },
  protectPinned: { default: true, feature: "Never close or regroup pinned tabs" },
  protectAudible: { default: true, feature: "Never close or regroup tabs playing audio" },
  focusLimitEnabled: { default: false, feature: "Focus tab limits: at most 3 tabs per limited domain during focus hours" }
} as const satisfies Record<string, { default: boolean; feature: string }>;

export type FlagName = keyof typeof FLAG_REGISTRY;
export type Flags = Record<FlagName, boolean>;
export const FLAG_NAMES = Object.keys(FLAG_REGISTRY) as FlagName[];
export const FLAG_DEFAULTS: Flags = Object.fromEntries(FLAG_NAMES.map((name) => [name, FLAG_REGISTRY[name].default])) as Flags;

// Parses "name=true,other=false". Unknown names and values other than true/false are errors, so a
// typo in a release build fails the build instead of silently shipping the default.
export function parseFlags(spec: string | undefined): Partial<Flags> {
  const flags: Partial<Flags> = {};
  for (const part of (spec || "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const [name, value] = part.split("=").map((s) => s.trim());
    if (!name || !(name in FLAG_REGISTRY)) throw new Error(`Unknown feature flag "${name}". Known: ${FLAG_NAMES.join(", ")}`);
    if (value !== "true" && value !== "false") throw new Error(`Feature flag ${name} must be true or false, got "${value}"`);
    flags[name as FlagName] = value === "true";
  }
  return flags;
}

/** The flags table in PRODUCT.md, generated from the registry. */
export function flagsTable(): string {
  const rows = FLAG_NAMES.map((name) => `| \`${name}\` | ${FLAG_REGISTRY[name].default ? "on" : "**off**"} | ${FLAG_REGISTRY[name].feature} |`);
  return ["| Flag | Default | Feature |", "|---|---|---|", ...rows].join("\n");
}

// Replaced by the build (Bun.build define); undefined when the source runs directly (unit tests).
declare const TABBY_BUILD_FLAGS: Partial<Flags> | undefined;
export const FLAGS: Flags = { ...FLAG_DEFAULTS, ...(typeof TABBY_BUILD_FLAGS === "undefined" ? {} : TABBY_BUILD_FLAGS) };
