import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";

describe("API pública de estado", () => {
  beforeAll(() => {
    process.env.DATABASE_URL = "postgresql://simabi:simabi@localhost:5432/simabi_test";
    process.env.JWT_ACCESS_SECRET = "12345678901234567890123456789012";
    process.env.JWT_REFRESH_SECRET = "abcdefghijklmnopqrstuvwxyz1234567890";
  });

  it("responde sin requerir autenticación", async () => {
    const { createApp } = await import("../../src/app.js");
    const response = await request(createApp()).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe("ok");
  });

  it("expone OpenAPI", async () => {
    const { createApp } = await import("../../src/app.js");
    const response = await request(createApp()).get("/api/openapi.json");
    expect(response.status).toBe(200);
    expect(response.body.info.title).toBe("SIMABI API");
    expect(Object.keys(response.body.paths).length).toBeGreaterThan(60);
    expect(response.body.paths["/maintenance/{id}/start"].post["x-permission"]).toBe("maintenance.execute");
    expect(response.body.paths["/supplier-returns"].post["x-permission"]).toBe("supplier-returns.create");
    expect(response.body.paths["/inventory/supplies/{id}"].get["x-permission"]).toBe("inventory.view");
    expect(response.body.paths["/frontend/bootstrap"].get["x-permission"]).toBe("authenticated");
  });

  it("protege las rutas operativas cuando no existe sesión", async () => {
    const { createApp } = await import("../../src/app.js");
    const response = await request(createApp()).get("/api/v1/dashboard");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHENTICATED");
  });
});
