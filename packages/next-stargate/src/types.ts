/** Safe to serialize to a Client Component. Contains no service or user credentials. */
export type StargateSession = {
  accountId: string;
  sessionId: string;
  ns: string | null;
  expiresAt: string;
};
