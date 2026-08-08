export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const assertFound = <T>(value: T | null | undefined, message = "Registro no encontrado"): T => {
  if (value == null) throw new AppError(404, "NOT_FOUND", message);
  return value;
};

export const assertState = (
  condition: unknown,
  message: string,
  code = "INVALID_STATE",
): asserts condition => {
  if (!condition) throw new AppError(409, code, message);
};
