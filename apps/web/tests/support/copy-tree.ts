/**
 * Export the entire tree structure of `src/content/*.ts` into a simple format: “One description = One path + Three-language values”.
 *
 * Why use traversal instead of listing individually: The list of copywriting items will grow over time, and a handwritten list can only prove that "everything I listed is complete."
 * The criterion for traversal is the structure itself—any object that has all three keys zh-CN, en-US, and zh-TW is considered a piece of text.
 * Newly added entries automatically trigger access control, no need for anyone to remember to add a line to complete the process.
 */

export const LOCALE_KEYS = ['zh-CN', 'en-US', 'zh-TW'] as const;
export type LocaleKey = (typeof LOCALE_KEYS)[number];

export interface CopyLeaf {
  /** In the format `home.HOME_TRUST.items[0].text`, the failure message specifies a location that can be directly identified. */
  readonly path: string;
  readonly values: Readonly<Record<LocaleKey, string>>;
}

export interface IdArray {
  readonly path: string;
  readonly ids: readonly string[];
}

export interface CopyTree {
  readonly leaves: readonly CopyLeaf[];
  /** Structural issues (inconsistent number of terms in three languages, unclear value shapes). An empty array indicates a structurally intact state. */
  readonly problems: readonly string[];
  /** Array of entries with id, used for checking id duplication. */
  readonly idArrays: readonly IdArray[];
}

/**
 * Vite has exhausted `src/content/*.ts` during the collection period: new modules do not require maintaining a second registry, and they will not be silently removed from the firewall.
 * `locale-copy` Only exports types and `pick`, no text content, thus excluded by the file name.
 */
const contentModules = import.meta.glob('../../src/content/*.ts', { eager: true });

export const MODULES: Readonly<Record<string, unknown>> = Object.fromEntries(
  Object.entries(contentModules)
    .map(([file, module]) => [file.match(/\/([^/]+)\.ts$/u)?.[1] ?? file, module] as const)
    .filter(([name]) => name !== 'locale-copy'),
);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Only when all three language keys are present and not missing can it be considered a valid piece of copywriting. If one key is missing, it indicates a change in structure, and the failure should be explicitly stated rather than being silently treated as copywriting. */
function isLocaleKeyed(value: unknown): value is Record<LocaleKey, unknown> {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === LOCALE_KEYS.length && LOCALE_KEYS.every((key) => keys.includes(key));
}

/** The named module, which represents the scope covered by the access control system; this example checks that each module actually contributes an entry. */
export const MODULE_NAMES: readonly string[] = Object.keys(MODULES);

export function collectCopyTree(): CopyTree {
  const leaves: CopyLeaf[] = [];
  const problems: string[] = [];
  const idArrays: IdArray[] = [];

  function visit(node: unknown, at: string): void {
    if (typeof node === 'function' || node === null || typeof node !== 'object') return;

    if (isLocaleKeyed(node)) {
      const values = LOCALE_KEYS.map((key) => node[key]);

      if (values.every((value) => typeof value === 'string')) {
        leaves.push({
          path: at,
          values: Object.fromEntries(
            LOCALE_KEYS.map((key, index) => [key, values[index] as string]),
          ) as Record<LocaleKey, string>,
        });
        return;
      }

      if (values.every((value) => Array.isArray(value))) {
        // `CopyOf<readonly string[]>` (Legal Text Block): The number of multilingual entries must be equal; any discrepancy means a lack of disclosure.
        const lengths = (values as unknown[][]).map((value) => value.length);
        if (new Set(lengths).size > 1) {
          problems.push(
            `${at}：三语条目数不等 ${LOCALE_KEYS.map((key, index) => `${key}=${String(lengths[index])}`).join(' ')}`,
          );
          return;
        }
        for (let index = 0; index < (lengths[0] ?? 0); index += 1) {
          const items = (values as unknown[][]).map((value) => value[index]);
          if (!items.every((item) => typeof item === 'string')) {
            problems.push(`${at}[${String(index)}]：三语取值不是字符串`);
            continue;
          }
          leaves.push({
            path: `${at}[${String(index)}]`,
            values: Object.fromEntries(
              LOCALE_KEYS.map((key, keyIndex) => [key, items[keyIndex] as string]),
            ) as Record<LocaleKey, string>,
          });
        }
        return;
      }

      problems.push(`${at}：三语取值形状不一致或不受支持（既不是字符串，也不是等长字符串数组）`);
      return;
    }

    if (Array.isArray(node)) {
      const ids = node
        .filter(isPlainObject)
        .map((item) => item['id'])
        .filter((id): id is string => typeof id === 'string');
      if (ids.length > 0 && ids.length === node.length) idArrays.push({ path: at, ids });
      node.forEach((item, index) => {
        visit(item, `${at}[${String(index)}]`);
      });
      return;
    }

    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      visit(value, at ? `${at}.${key}` : key);
    }
  }

  for (const [name, module] of Object.entries(MODULES)) visit(module, name);

  return { leaves, problems, idArrays };
}

/** Prepare three copies of the flat table required in `auditCatalogs`, directly using the unique simplified/interpolation criterion for the entire product. */
export function toCatalogs(leaves: readonly CopyLeaf[]): Record<LocaleKey, Record<string, string>> {
  const catalogs = { 'zh-CN': {}, 'en-US': {}, 'zh-TW': {} } as Record<
    LocaleKey,
    Record<string, string>
  >;
  for (const leaf of leaves) {
    for (const key of LOCALE_KEYS) catalogs[key][leaf.path] = leaf.values[key];
  }
  return catalogs;
}
