export const FLAG_REGISTRY = {
  autoOrganize: { default: true, feature: "Group existing and newly opened tabs into site groups automatically" },
  useSiteIcons: { default: true, feature: "Compact symbols as group titles for recognized sites (𝕏, ▶, 👽…)" },
  collapseOnLeave: { default: true, feature: "Collapse the group you leave and expand the one you enter" },
  collapseInactive: { default: true, feature: "Collapse groups no tab has used for the inactive period" },
  dedupeOnNavigate: { default: false, feature: "Close duplicate tabs automatically whenever a tab navigates (Organize still removes duplicates)" },
  stripTracking: { default: true, feature: "Ignore tracking parameters (utm_*, fbclid, gclid…) when matching duplicates" },
  protectPinned: { default: true, feature: "Never close or regroup pinned tabs" },
  protectAudible: { default: true, feature: "Never close or regroup tabs playing audio" },
  focusLimitEnabled: { default: false, feature: "Focus tab limits: a capped number of tabs (default 3) per limited domain during focus hours" }
} as const satisfies Record<string, { default: boolean; feature: string }>;

export type FlagName = keyof typeof FLAG_REGISTRY;
export type Flags = Record<FlagName, boolean>;
export const FLAG_NAMES = Object.keys(FLAG_REGISTRY) as FlagName[];
export const FLAG_DEFAULTS: Flags = Object.fromEntries(FLAG_NAMES.map((name) => [name, FLAG_REGISTRY[name].default])) as Flags;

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

export function flagsTable(): string {
  const rows = FLAG_NAMES.map((name) => `| \`${name}\` | ${FLAG_REGISTRY[name].default ? "on" : "**off**"} | ${FLAG_REGISTRY[name].feature} |`);
  return ["| Flag | Default | Feature |", "|---|---|---|", ...rows].join("\n");
}

declare const TABBY_BUILD_FLAGS: Partial<Flags> | undefined;
export const FLAGS: Flags = { ...FLAG_DEFAULTS, ...(typeof TABBY_BUILD_FLAGS === "undefined" ? {} : TABBY_BUILD_FLAGS) };
