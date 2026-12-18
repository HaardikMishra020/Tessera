import { z } from 'zod';

/** Machine keys: lower snake case, start with a letter. Used for entity types, fields, metrics, pages. */
export const keySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'must be lower snake case starting with a letter');

/** Dimension keys may be namespaced: `entity.field` or a plain key. */
export const dimensionKeySchema = z
  .string()
  .min(1)
  .max(129)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/, 'must be a key or entity.field');

/** `area.action`, as registered in the PermissionRegistry. */
export const permissionKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/, 'must look like area.action');

export const displayNameSchema = z.string().trim().min(1).max(200);

export const isoCurrencySchema = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code');

export type Key = z.infer<typeof keySchema>;
