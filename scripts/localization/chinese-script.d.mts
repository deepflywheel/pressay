/** Three-language baseline. Identical to `DisplayLocale` of `@pressay/contracts`, but the verification script does not depend on the runtime package. */
export type CatalogLocale = 'en-US' | 'zh-CN' | 'zh-TW';

export declare const SIMPLIFIED_ONLY: ReadonlySet<string>;
export declare const TRADITIONAL_ONLY: ReadonlySet<string>;

export declare function traditionalCharsIn(text: string): string[];
export declare function simplifiedCharsIn(text: string): string[];
export declare function hasHan(text: string): boolean;
export declare function placeholdersIn(text: string): string[];

/** Default checks for three languages, with non-empty language sets can also be explicitly specified. Checks whether the directory contains entries, as well as keys, interpolation parameters, known simplified/chunyun mixed writing, and empty content. An empty array is considered passed. */
export declare function auditCatalogs(
  catalogs: Partial<Record<CatalogLocale, Record<string, string>>>,
  locales?: readonly CatalogLocale[],
): string[];
