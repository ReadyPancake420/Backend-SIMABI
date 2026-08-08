import { beforeAll, describe, expect, it } from "vitest";

describe("tokens JWT", () => {
  beforeAll(() => {
    process.env.DATABASE_URL = "postgresql://simabi:simabi@localhost:5432/simabi_test";
    process.env.JWT_ACCESS_SECRET = "12345678901234567890123456789012";
    process.env.JWT_REFRESH_SECRET = "abcdefghijklmnopqrstuvwxyz1234567890";
  });

  it("firma y verifica un token de acceso con roles y permisos", async () => {
    const { signAccessToken, verifyAccessToken } = await import("../../src/utils/security.js");
    const token = signAccessToken({
      sub: "user-id",
      sid: "session-id",
      typ: "access",
      roles: ["AUDITOR"],
      permissions: ["reports.view"],
    });
    const claims = verifyAccessToken(token);
    expect(claims.sub).toBe("user-id");
    expect(claims.permissions).toContain("reports.view");
  });

  it("genera un identificador único al rotar tokens de renovación", async () => {
    const { signRefreshToken } = await import("../../src/utils/security.js");
    const claims = { sub: "user-id", sid: "session-id", typ: "refresh" as const };
    expect(signRefreshToken(claims)).not.toBe(signRefreshToken(claims));
  });
});
