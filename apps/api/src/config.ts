import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export interface AppConfig {
  host: string;
  port: number;
  dbPort: number;
  databaseUrl: string;
  webDistPath: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const host = env.HOST ?? "127.0.0.1";
  const port = Number(env.PORT ?? 3000);
  const dbPort = Number(env.DB_PORT ?? 54329);
  const databaseUrl =
    env.DATABASE_URL ?? `postgres://catraca:catraca@127.0.0.1:${dbPort}/catraca`;
  const webDistPath =
    env.WEB_DIST_PATH ?? path.resolve(currentDir, "../../web/dist");

  return { host, port, dbPort, databaseUrl, webDistPath };
}
