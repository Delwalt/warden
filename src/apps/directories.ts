import { delimiter, dirname, join } from "node:path";
import { databasePath } from "../db/path";

export function customAppsDirectory(): string {
  return (
    process.env.WARDEN_CUSTOM_APPS_DIR ??
    join(dirname(databasePath()), "custom-apps")
  );
}

export function appDefinitionDirectories(): string[] {
  return [
    process.env.WARDEN_APP_DEFINITIONS_DIR ?? "./apps",
    customAppsDirectory(),
    ...(process.env.WARDEN_APP_DEFINITIONS_EXTRA_DIR?.split(delimiter).filter(
      Boolean,
    ) ?? []),
  ];
}
