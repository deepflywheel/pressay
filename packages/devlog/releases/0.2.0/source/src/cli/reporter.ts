import path from "node:path";
import { pathToFileURL } from "node:url";
import type { LoadedDevlogRecord } from "./io.js";
import type { DevlogReportSection } from "./report.js";

export type DevlogReporter = (
  entries: LoadedDevlogRecord[],
) => DevlogReportSection[] | Promise<DevlogReportSection[]>;

export async function loadDevlogReporter(
  reporterPath: string | undefined,
): Promise<DevlogReporter | null> {
  if (!reporterPath) return null;
  const absolutePath = path.resolve(reporterPath);
  const module = (await import(pathToFileURL(absolutePath).href)) as {
    default?: unknown;
    reportDevlog?: unknown;
  };
  const reporter = module.default ?? module.reportDevlog;
  if (typeof reporter !== "function") {
    throw new Error(
      `Devlog reporter must export a default function or reportDevlog: ${absolutePath}`,
    );
  }
  return reporter as DevlogReporter;
}
