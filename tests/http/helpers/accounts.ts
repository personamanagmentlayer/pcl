/**
 * Accounts for the HTTP suites, created the way production creates them.
 *
 * An ordinary user registers through the API. The operator cannot: no route
 * grants a role. It is seeded through the server's account service (`getAccounts().seedOperatorAccount`), exactly as
 * `HTTPRegistryServer.start()` seeds it from the environment, then signs in
 * through the API like anyone else.
 */

import type { Express } from 'express';
import request from 'supertest';
import type { HTTPRegistryServer } from '../../../src/http/server.js';
import {
  ROLE_AGENT_OPERATOR,
  type PrivilegedRole,
} from '../../../src/http/services/auth.service.js';

export const TEST_PASSWORD = 'SecurePass123';

/** Register a user through the API and return their access token. */
export async function registerUser(
  app: Express,
  username: string
): Promise<string> {
  const response = await request(app)
    .post('/api/v1/auth/register')
    .send({
      username,
      email: `${username}@example.com`,
      password: TEST_PASSWORD,
    });
  if (response.status !== 201) {
    throw new Error(
      `registering ${username} answered ${response.status}: ${JSON.stringify(response.body)}`
    );
  }
  return response.body.data.token as string;
}

/** Seed the operator account, sign in through the API, return the token. */
export async function operatorToken(
  server: HTTPRegistryServer,
  username: string,
  role?: PrivilegedRole
): Promise<string> {
  await server.getAccounts().seedOperatorAccount(
    {
      username,
      email: `${username}@example.com`,
      password: TEST_PASSWORD,
    },
    role
  );
  const response = await request(server.getApp())
    .post('/api/v1/auth/login')
    .send({ username, password: TEST_PASSWORD });
  if (response.status !== 200) {
    throw new Error(
      `signing in the operator answered ${response.status}: ${JSON.stringify(response.body)}`
    );
  }
  return response.body.data.token as string;
}

/** Seed the agent-operator account (ADR-044 D8), sign in, return the token. */
export function agentOperatorToken(
  server: HTTPRegistryServer,
  username: string
): Promise<string> {
  return operatorToken(server, username, ROLE_AGENT_OPERATOR);
}
