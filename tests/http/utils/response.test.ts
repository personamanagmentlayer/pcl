/**
 * Tests for HTTP response helper utilities
 */

import {
  sendSuccess,
  sendError,
  sendValidationError,
  sendUnauthorized,
  sendForbidden,
  sendNotFound,
  sendConflict,
} from '../../../src/http/utils/response';
import type { Response } from 'express';
import type { APISuccess, APIError } from '../../../src/http/types/response';
import { mockResponse } from '../../helpers/http';

describe('Response Utils', () => {
  let mockedResponse: Response;
  let statusMock: ReturnType<typeof vi.fn>;
  let jsonMock: ReturnType<typeof vi.fn>;

  let typeMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    jsonMock = vi.fn();
    typeMock = vi.fn();
    const chain = { json: jsonMock, type: typeMock };
    typeMock.mockReturnValue(chain);
    statusMock = vi.fn().mockReturnValue(chain);
    mockedResponse = {
      status: statusMock,
      json: jsonMock,
      // The query is never echoed: it can carry a token.
      req: { originalUrl: '/api/v1/things?token=secret' },
    } as unknown as Response;
  });

  /** The problem document an error helper must send (RFC 9457). */
  function problem(
    status: number,
    type: string,
    title: string,
    code: string,
    message: string,
    extra: Record<string, unknown> = {}
  ) {
    const members = {
      type,
      title,
      status,
      detail: message,
      instance: '/api/v1/things',
    };
    return {
      ...members,
      success: false,
      error: {
        ...members,
        code,
        message,
        ...extra,
        timestamp: '2024-01-01T12:00:00.000Z',
      },
    };
  }

  describe('sendSuccess', () => {
    it('should send success response with data', () => {
      const data = { id: '123', name: 'Test' };
      sendSuccess(mockedResponse, data);

      expect(statusMock).toHaveBeenCalledWith(200);
      expect(jsonMock).toHaveBeenCalledWith({
        success: true,
        data,
      });
    });

    it('should support custom status code', () => {
      const data = { created: true };
      sendSuccess(mockedResponse, data, 201);

      expect(statusMock).toHaveBeenCalledWith(201);
      expect(jsonMock).toHaveBeenCalledWith({
        success: true,
        data,
      });
    });

    it('should handle null data', () => {
      sendSuccess(mockedResponse, null);

      expect(statusMock).toHaveBeenCalledWith(200);
      expect(jsonMock).toHaveBeenCalledWith({
        success: true,
        data: null,
      });
    });

    it('should handle array data', () => {
      const data = [{ id: 1 }, { id: 2 }];
      sendSuccess(mockedResponse, data);

      expect(jsonMock).toHaveBeenCalledWith({
        success: true,
        data,
      });
    });

    it('should handle string data', () => {
      const data = 'Operation successful';
      sendSuccess(mockedResponse, data);

      expect(jsonMock).toHaveBeenCalledWith({
        success: true,
        data,
      });
    });

    it('should handle boolean data', () => {
      sendSuccess(mockedResponse, true);

      expect(jsonMock).toHaveBeenCalledWith({
        success: true,
        data: true,
      });
    });

    it('should use 200 as default status code', () => {
      sendSuccess(mockedResponse, {});

      expect(statusMock).toHaveBeenCalledWith(200);
    });
  });

  describe('sendError', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should send error response with code and message', () => {
      sendError(mockedResponse, 'TEST_ERROR', 'Something went wrong');

      expect(statusMock).toHaveBeenCalledWith(500);
      expect(typeMock).toHaveBeenCalledWith('application/problem+json');
      expect(jsonMock).toHaveBeenCalledWith(
        problem(
          500,
          '/errors/test-error',
          'Internal Server Error',
          'TEST_ERROR',
          'Something went wrong'
        )
      );
    });

    it('should support custom status code', () => {
      sendError(mockedResponse, 'CUSTOM_ERROR', 'Custom error', 418);

      expect(statusMock).toHaveBeenCalledWith(418);
    });

    it('should include validation details if provided', () => {
      const details = [
        { field: 'email', message: 'Invalid email' },
        { field: 'password', message: 'Too short' },
      ];

      sendError(mockedResponse, 'VALIDATION', 'Invalid input', 400, details);

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.details).toEqual(details);
    });

    it('should use 500 as default status code', () => {
      sendError(mockedResponse, 'ERROR', 'Error message');

      expect(statusMock).toHaveBeenCalledWith(500);
    });

    it('should include timestamp in ISO format', () => {
      sendError(mockedResponse, 'ERROR', 'Message');

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.timestamp).toBe('2024-01-01T12:00:00.000Z');
    });

    it('should handle empty details array', () => {
      sendError(mockedResponse, 'ERROR', 'Message', 400, []);

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.details).toEqual([]);
    });
  });

  describe('sendValidationError', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should send validation error with 400 status', () => {
      const errors = [{ field: 'email', message: 'Required' }];
      sendValidationError(mockedResponse, errors);

      expect(statusMock).toHaveBeenCalledWith(400);
      expect(jsonMock).toHaveBeenCalledWith(
        problem(
          400,
          '/errors/validation-error',
          'Bad Request',
          'VALIDATION_ERROR',
          'Invalid request data',
          { details: errors }
        )
      );
    });

    it('should handle multiple validation errors', () => {
      const errors = [
        { field: 'email', message: 'Invalid format' },
        { field: 'password', message: 'Too short' },
        { field: 'username', message: 'Already taken' },
      ];

      sendValidationError(mockedResponse, errors);

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.details).toEqual(errors);
    });

    it('should handle errors without field names', () => {
      const errors = [{ message: 'General validation error' }];
      sendValidationError(mockedResponse, errors);

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.details).toEqual(errors);
    });
  });

  describe('sendUnauthorized', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should send 401 unauthorized error', () => {
      sendUnauthorized(mockedResponse);

      expect(statusMock).toHaveBeenCalledWith(401);
      expect(jsonMock).toHaveBeenCalledWith(
        problem(
          401,
          '/errors/unauthorized',
          'Unauthorized',
          'UNAUTHORIZED',
          'Unauthorized'
        )
      );
    });

    it('should support custom message', () => {
      sendUnauthorized(mockedResponse, 'Invalid credentials');

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.message).toBe('Invalid credentials');
    });
  });

  describe('sendForbidden', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should send 403 forbidden error', () => {
      sendForbidden(mockedResponse);

      expect(statusMock).toHaveBeenCalledWith(403);
      expect(jsonMock).toHaveBeenCalledWith(
        problem(403, '/errors/forbidden', 'Forbidden', 'FORBIDDEN', 'Forbidden')
      );
    });

    it('should support custom message', () => {
      sendForbidden(mockedResponse, 'Insufficient permissions');

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.message).toBe('Insufficient permissions');
    });
  });

  describe('sendNotFound', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should send 404 not found error', () => {
      sendNotFound(mockedResponse);

      expect(statusMock).toHaveBeenCalledWith(404);
      expect(jsonMock).toHaveBeenCalledWith(
        problem(
          404,
          '/errors/not-found',
          'Not Found',
          'NOT_FOUND',
          'Resource not found'
        )
      );
    });

    it('should support custom message', () => {
      sendNotFound(mockedResponse, 'User not found');

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.message).toBe('User not found');
    });
  });

  describe('sendConflict', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should send 409 conflict error', () => {
      sendConflict(mockedResponse, 'Resource already exists');

      expect(statusMock).toHaveBeenCalledWith(409);
      expect(jsonMock).toHaveBeenCalledWith(
        problem(
          409,
          '/errors/conflict',
          'Conflict',
          'CONFLICT',
          'Resource already exists'
        )
      );
    });

    it('should handle duplicate email scenario', () => {
      sendConflict(mockedResponse, 'Email already registered');

      const call = jsonMock.mock.calls[0][0] as APIError;
      expect(call.error.message).toBe('Email already registered');
    });
  });

  describe('integration scenarios', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should handle typical REST API success flow', () => {
      // GET request
      sendSuccess(mockedResponse, { users: [] });
      expect(statusMock).toHaveBeenCalledWith(200);

      // POST request (created)
      sendSuccess(mockedResponse, { id: 'new-id' }, 201);
      expect(statusMock).toHaveBeenCalledWith(201);

      // DELETE request (no content)
      sendSuccess(mockedResponse, null, 204);
      expect(statusMock).toHaveBeenCalledWith(204);
    });

    it('should handle typical error flow', () => {
      // Validation error
      sendValidationError(mockedResponse, [
        { field: 'email', message: 'Required' },
      ]);
      expect(statusMock).toHaveBeenCalledWith(400);

      // Unauthorized
      sendUnauthorized(mockedResponse);
      expect(statusMock).toHaveBeenCalledWith(401);

      // Not found
      sendNotFound(mockedResponse, 'User not found');
      expect(statusMock).toHaveBeenCalledWith(404);
    });

    it('should maintain response structure consistency', () => {
      // All error responses should have same structure
      const responses: APIError[] = [];

      sendError(mockedResponse, 'ERR1', 'Message 1', 400);
      responses.push(jsonMock.mock.calls[0][0]);

      sendValidationError(mockedResponse, []);
      responses.push(jsonMock.mock.calls[1][0]);

      sendUnauthorized(mockedResponse);
      responses.push(jsonMock.mock.calls[2][0]);

      // All should have success: false and error object
      responses.forEach((response) => {
        expect(response.success).toBe(false);
        expect(response.error).toBeDefined();
        expect(response.error.code).toBeDefined();
        expect(response.error.message).toBeDefined();
        expect(response.error.timestamp).toBeDefined();
      });
    });
  });
});
