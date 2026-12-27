import { type ClassConstructor, plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

/**
 * Validates unknown data against a class-validator DTO class.
 * Returns null when the value is not a plain object (plainToInstance silently
 * maps arrays and primitives) or fails validation.
 */
export function parseDto<T extends object>(
  cls: ClassConstructor<T>,
  value: unknown,
): T | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const instance = plainToInstance(cls, value);
  const errors = validateSync(instance, { whitelist: true });
  return errors.length === 0 ? instance : null;
}
