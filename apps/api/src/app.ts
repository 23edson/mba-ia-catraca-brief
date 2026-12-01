import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, {
  type FastifyInstance,
  type FastifyPluginAsync,
} from "fastify";
import type pg from "pg";
import { loadConfig } from "./config.js";
import { startPaymentPoller } from "./domain/tickets/payment-poller.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

declare module "fastify" {
  interface FastifyInstance {
    db: pg.Pool;
  }
}

export interface BuildAppOptions {
  pool: pg.Pool;
  webDistPath?: string;
  routesDir?: string;
  logger?: boolean;
  startPoller?: boolean;
  pollerPollMs?: number;
}

function isRouteModule(filename: string): boolean {
  if (!/\.(ts|js)$/.test(filename)) return false;
  if (/\.d\.ts$/.test(filename)) return false;
  if (/\.(test|spec)\.(ts|js)$/.test(filename)) return false;
  return true;
}

export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });
  app.decorate("db", options.pool);

  const routesDir = options.routesDir ?? path.join(currentDir, "routes");
  if (fs.existsSync(routesDir)) {
    const files = (await fsp.readdir(routesDir))
      .filter(isRouteModule)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    for (const file of files) {
      const mod = (await import(
        pathToFileURL(path.join(routesDir, file)).href
      )) as { default?: FastifyPluginAsync };
      if (typeof mod.default !== "function") {
        throw new Error(
          `Route file ${file} must export a default async function(app)`,
        );
      }
      await app.register(mod.default);
    }
  }

  const webDistPath = options.webDistPath ?? loadConfig().webDistPath;
  const hasWebDist =
    fs.existsSync(webDistPath) &&
    fs.existsSync(path.join(webDistPath, "index.html"));

  if (hasWebDist) {
    await app.register(fastifyStatic, {
      root: webDistPath,
      wildcard: false,
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split("?")[0] ?? "/";
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return reply.code(404).send({ error: "not_found" });
    }
    if (hasWebDist && (request.method === "GET" || request.method === "HEAD")) {
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: "not_found" });
  });

  if (options.startPoller) {
    const poller = startPaymentPoller({
      pool: options.pool,
      pollMs: options.pollerPollMs,
      logger: app.log,
    });
    app.addHook("onClose", async () => {
      await poller.stop();
    });
  }

  return app;
}
