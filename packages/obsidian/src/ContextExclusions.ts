import type { App, TFile } from "obsidian";

type Scalar = string | boolean | number | null;
type Rule =
  | { kind: "path" | "view"; value: string }
  | { kind: "property"; key: string; value: Scalar };

export function parseExclusions(input: unknown): Rule[] {
  if (input === undefined || input === "") return [];
  if (typeof input !== "string") throw new Error("Exclusions must be text.");
  const rules: Rule[] = [];
  for (const [index, raw] of input.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const fail = (): never => {
      throw new Error(`Invalid exclusion on line ${index + 1}.`);
    };
    const match = /^(path|view|property):\s*(.+)$/.exec(line);
    if (!match) return fail();
    const [, kind, value] = match;
    if (kind === "path" || kind === "view") {
      if (!value.trim()) return fail();
      if (
        kind === "path" &&
        (value.startsWith("/") ||
          value.includes("\\") ||
          value.split("/").some((part) => part === ".." || part === "."))
      )
        return fail();
      rules.push({ kind, value });
      continue;
    }
    const property = /^([^=]+?)\s*=\s*(.+)$/.exec(value);
    if (!property || !property[1].trim()) return fail();
    let scalar: unknown;
    try {
      scalar = JSON.parse(property[2]);
    } catch {
      return fail();
    }
    if (
      scalar !== null &&
      typeof scalar !== "string" &&
      typeof scalar !== "boolean" &&
      (typeof scalar !== "number" || !Number.isFinite(scalar))
    )
      return fail();
    rules.push({
      kind: "property",
      key: property[1].trim(),
      value: scalar as Scalar,
    });
  }
  return rules;
}

export function matchesExclusion(
  input: unknown,
  context: {
    viewType?: string | null;
    path?: string;
    frontmatter?: Record<string, unknown>;
  },
): boolean {
  try {
    return parseExclusions(input).some((rule) => {
      if (rule.kind === "view") return context.viewType === rule.value;
      if (rule.kind === "path")
        return rule.value.endsWith("/")
          ? !!context.path?.startsWith(rule.value)
          : context.path === rule.value;
      if (rule.kind === "property")
        return (
          !!context.frontmatter &&
          Object.prototype.hasOwnProperty.call(context.frontmatter, rule.key) &&
          context.frontmatter[rule.key] === rule.value
        );
      return false;
    });
  } catch {
    // Invalid persisted configuration must not silently bypass exclusions.
    return true;
  }
}

export function isVaultFileExcluded(
  app: App,
  input: unknown,
  path: string,
  file?: TFile | null,
): boolean {
  if (input === undefined || input === "") return false;
  const source =
    file ?? (app.vault?.getAbstractFileByPath?.(path) as TFile | undefined);
  const viewType = path?.endsWith(".md")
    ? "markdown"
    : path?.endsWith(".pdf")
      ? "pdf"
      : undefined;
  return matchesExclusion(input, {
    viewType,
    path,
    frontmatter: source
      ? app.metadataCache?.getFileCache?.(source)?.frontmatter
      : undefined,
  });
}
