import "dotenv/config";
import { z } from "zod";

const duration = z.string().regex(/^\d+[smhd]$/, "Use un formato como 15m, 7d o 30s");

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    DATABASE_URL: z.string().min(1),
    TEST_DATABASE_URL: z.string().optional(),
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_ACCESS_EXPIRES_IN: duration.default("15m"),
    JWT_REFRESH_EXPIRES_IN: duration.default("7d"),
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    FRONTEND_URL: z.string().default("http://localhost:3000"),
    UPLOAD_DIR: z.string().default("uploads"),
    MAX_FILE_SIZE_MB: z.coerce.number().positive().max(50).default(10),
    LOGIN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
    SESSION_DAYS: z.coerce.number().int().positive().default(7),
    ADMIN_EMAIL: z.string().email().optional().or(z.literal("")),
    ADMIN_USERNAME: z.string().min(3).optional().or(z.literal("")),
    ADMIN_PASSWORD: z.string().min(12).optional().or(z.literal("")),
    MUNICIPALITY_NAME: z.string().default("Municipalidad"),
    TIMEZONE: z.string().default("America/Guatemala"),
  })
  .superRefine((value, context) => {
    if (value.JWT_ACCESS_SECRET === value.JWT_REFRESH_SECRET)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_REFRESH_SECRET"],
        message: "Debe ser distinto del secreto de acceso",
      });
    if (value.NODE_ENV === "production" && value.FRONTEND_URL.split(",").some((url) => url.trim() === "*"))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["FRONTEND_URL"],
        message: "No se permite un origen CORS global en producción",
      });
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
  throw new Error(`Configuración de entorno inválida: ${details}`);
}

export const env = parsed.data;
