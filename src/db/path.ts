export const DEFAULT_DATABASE_PATH = "./data/warden.db";

export function databasePath(): string {
  return process.env.DATABASE_URL || DEFAULT_DATABASE_PATH;
}
