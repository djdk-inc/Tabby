// Feature flags: product decisions that are flipped in one place. Each build can override them:
//   TABBY_FLAGS="focusLimitOnByDefault=true" bun run build
// The build bakes the result in (no runtime fetch, nothing leaves the machine).

export interface Flags {
  /** Focus tab limits (3 tabs per limited domain) are on for anyone who has not chosen. Off since 2.7.0. */
  focusLimitOnByDefault: boolean;
}

export const FLAG_DEFAULTS: Flags = {
  focusLimitOnByDefault: false
};

// Parses "name=true,other=false". Unknown names and values other than true/false are errors, so a
// typo in a release build fails the build instead of silently shipping the default.
export function parseFlags(spec: string | undefined): Partial<Flags> {
  const flags: Partial<Flags> = {};
  for (const part of (spec || "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const [name, value] = part.split("=").map((s) => s.trim());
    if (!name || !(name in FLAG_DEFAULTS)) throw new Error(`Unknown feature flag "${name}". Known: ${Object.keys(FLAG_DEFAULTS).join(", ")}`);
    if (value !== "true" && value !== "false") throw new Error(`Feature flag ${name} must be true or false, got "${value}"`);
    flags[name as keyof Flags] = value === "true";
  }
  return flags;
}

// Replaced by the build (Bun.build define); undefined when the source runs directly (unit tests).
declare const TABBY_BUILD_FLAGS: Partial<Flags> | undefined;
export const FLAGS: Flags = { ...FLAG_DEFAULTS, ...(typeof TABBY_BUILD_FLAGS === "undefined" ? {} : TABBY_BUILD_FLAGS) };
