declare global {
  namespace Express {
    interface Request {
      auth?: {
        userId: string;
        sessionId: string;
        departmentId: string | null;
        mustChangePassword: boolean;
        roles: string[];
        permissions: string[];
      };
    }
  }
}

export {};
