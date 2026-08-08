import { createHash, randomBytes, randomUUID } from "node:crypto";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../config/env.js";

export interface AccessClaims {
  sub: string;
  sid: string;
  typ: "access";
  roles: string[];
  permissions: string[];
}

interface RefreshClaims {
  sub: string;
  sid: string;
  typ: "refresh";
}

const options = (expiresIn: string): SignOptions => ({
  expiresIn: expiresIn as SignOptions["expiresIn"],
  issuer: "simabi-api",
  audience: "simabi-client",
});

export const signAccessToken = (claims: AccessClaims) =>
  jwt.sign(claims, env.JWT_ACCESS_SECRET, options(env.JWT_ACCESS_EXPIRES_IN));

export const signRefreshToken = (claims: RefreshClaims) =>
  jwt.sign({ ...claims, jti: randomUUID() }, env.JWT_REFRESH_SECRET, options(env.JWT_REFRESH_EXPIRES_IN));

export const verifyAccessToken = (token: string) =>
  jwt.verify(token, env.JWT_ACCESS_SECRET, {
    issuer: "simabi-api",
    audience: "simabi-client",
  }) as AccessClaims;

export const verifyRefreshToken = (token: string) =>
  jwt.verify(token, env.JWT_REFRESH_SECRET, {
    issuer: "simabi-api",
    audience: "simabi-client",
  }) as RefreshClaims;

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export const randomToken = () => randomBytes(32).toString("hex");
