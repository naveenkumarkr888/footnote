export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
}

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth. */
      auth?: { user: AuthUser; sessionId: string };
    }
  }
}
