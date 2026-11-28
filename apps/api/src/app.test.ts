import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

function makeFakePool(shouldFail = false): pg.Pool {
  return {
    query: async () => {
      if (shouldFail) throw new Error("connection refused");
      return { rows: [{ "?column?": 1 }] };
    },
  } as unknown as pg.Pool;
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("buildApp", () => {
  it("health returns 200 when db responds", async () => {
    const app = await buildApp({ pool: makeFakePool(false) });
    try {
      const res = await app.inject({ method: "GET", url: "/api/health" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: "ok", db: "ok" });
    } finally {
      await app.close();
    }
  });

  it("health returns 503 when db fails", async () => {
    const app = await buildApp({ pool: makeFakePool(true) });
    try {
      const res = await app.inject({ method: "GET", url: "/api/health" });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: "error", db: "unreachable" });
    } finally {
      await app.close();
    }
  });

  it("autoloads all route plugins in routes directory", async () => {
    const dir = await makeTempDir("catraca-routes-");
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    await fs.writeFile(
      path.join(dir, "alpha.js"),
      `export default async function (app) { app.get("/api/alpha", async () => ({ route: "alpha" })); }`,
    );
    await fs.writeFile(
      path.join(dir, "beta.js"),
      `export default async function (app) { app.get("/api/beta", async () => ({ route: "beta" })); }`,
    );

    const app = await buildApp({ pool: makeFakePool(), routesDir: dir });
    try {
      const r1 = await app.inject({ method: "GET", url: "/api/alpha" });
      const r2 = await app.inject({ method: "GET", url: "/api/beta" });
      expect(r1.statusCode).toBe(200);
      expect(r1.json()).toEqual({ route: "alpha" });
      expect(r2.statusCode).toBe(200);
      expect(r2.json()).toEqual({ route: "beta" });
    } finally {
      await app.close();
    }
  });

  it("autoload ignores *.test.ts, *.spec.ts, *.d.ts, and *.map files", async () => {
    const dir = await makeTempDir("catraca-routes-filter-");
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    await fs.writeFile(
      path.join(dir, "ok.js"),
      `export default async function (app) { app.get("/api/ok", async () => ({ ok: true })); }`,
    );
    await fs.writeFile(
      path.join(dir, "sample.test.ts"),
      `throw new Error("test file must not be autoloaded");`,
    );
    await fs.writeFile(
      path.join(dir, "sample.spec.ts"),
      `throw new Error("spec file must not be autoloaded");`,
    );
    await fs.writeFile(
      path.join(dir, "types.d.ts"),
      `throw new Error("declaration file must not be autoloaded");`,
    );
    await fs.writeFile(path.join(dir, "ok.js.map"), "{{{ not valid js");

    const app = await buildApp({ pool: makeFakePool(), routesDir: dir });
    try {
      const res = await app.inject({ method: "GET", url: "/api/ok" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });

  it("serves SPA index.html on root and deep links", async () => {
    const webDir = await makeTempDir("catraca-web-");
    await fs.writeFile(
      path.join(webDir, "index.html"),
      "<!doctype html><html><body><h1>Catraca SPA</h1></body></html>",
    );

    const app = await buildApp({ pool: makeFakePool(), webDistPath: webDir });
    try {
      const rootRes = await app.inject({ method: "GET", url: "/" });
      expect(rootRes.statusCode).toBe(200);
      expect(rootRes.headers["content-type"]).toContain("text/html");
      expect(rootRes.body).toContain("Catraca SPA");

      const deepRes = await app.inject({
        method: "GET",
        url: "/organizador/eventos/abc",
      });
      expect(deepRes.statusCode).toBe(200);
      expect(deepRes.headers["content-type"]).toContain("text/html");
      expect(deepRes.body).toContain("Catraca SPA");
    } finally {
      await app.close();
    }
  });

  it("returns JSON 404 for unknown /api routes instead of index.html", async () => {
    const webDir = await makeTempDir("catraca-web-404-");
    await fs.writeFile(
      path.join(webDir, "index.html"),
      "<!doctype html><html><body>SPA</body></html>",
    );

    const app = await buildApp({ pool: makeFakePool(), webDistPath: webDir });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/does-not-exist",
      });
      expect(res.statusCode).toBe(404);
      expect(res.headers["content-type"]).toContain("application/json");
      expect(res.json()).toEqual({ error: "not_found" });
    } finally {
      await app.close();
    }
  });
});
