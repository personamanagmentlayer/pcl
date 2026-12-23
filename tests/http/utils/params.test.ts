/**
 * Tests for HTTP parameter handling utilities
 */

import { getStringParam } from '../../../src/http/utils/params';

describe('Params Utils', () => {
  describe('getStringParam', () => {
    it('should return string value as-is', () => {
      const result = getStringParam('test-value');
      expect(result).toBe('test-value');
    });

    it('should return first element from array', () => {
      const result = getStringParam(['first', 'second', 'third']);
      expect(result).toBe('first');
    });

    it('should handle empty string', () => {
      const result = getStringParam('');
      expect(result).toBe('');
    });

    it('should handle single-element array', () => {
      const result = getStringParam(['only']);
      expect(result).toBe('only');
    });

    it('should handle numeric string', () => {
      const result = getStringParam('123');
      expect(result).toBe('123');
    });

    it('should handle URL-encoded string', () => {
      const result = getStringParam('hello%20world');
      expect(result).toBe('hello%20world');
    });

    it('should handle special characters', () => {
      const result = getStringParam('test@#$%');
      expect(result).toBe('test@#$%');
    });

    it('should handle unicode characters', () => {
      const result = getStringParam('测试');
      expect(result).toBe('测试');
    });
  });
});
