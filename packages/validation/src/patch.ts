import { z } from 'zod'

/**
 * Builds the PATCH counterpart of a create schema: every field optional, and
 * no field carrying a default.
 *
 * `.partial()` alone is not enough, and the reason is a real behaviour change.
 * Under zod 3, making a defaulted field optional also dropped its default, so
 * `supplierContactSchema.partial().parse({ isPrimary: true })` returned exactly
 * `{ isPrimary: true }`. Under zod 4 the default survives `.partial()`, and the
 * same parse returns `{ isPrimary: true, role: 'OTHER' }`.
 *
 * For a PATCH that is silent data loss. A caller who sends only `isPrimary`
 * means "make this contact primary, leave everything else alone", but the
 * service would receive a `role` the caller never mentioned and write it over
 * whatever was stored. The same shape would reset a category's `sortOrder` to 0
 * and its `isActive` to true - quietly re-enabling a category someone had
 * deliberately disabled.
 *
 * So the defaults are stripped before `.partial()` runs. A field the caller
 * omits stays absent from the parsed output, which is what lets the service
 * distinguish "not mentioned" from "set to this value". A field the caller does
 * send is validated exactly as the create schema validates it - the constraints
 * live on the inner type, and unwrapping the default keeps them.
 *
 * Derived from the create schema rather than restated, so the two cannot drift:
 * a field added there is automatically patchable here, and a default added
 * there is automatically stripped here.
 */
export function patchSchema<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  // The unwrapping is not expressible to the type system - it reads a runtime
  // wrapper off each field - so the mapped type above states the result and the
  // cast asserts it. `Undefaulted` and `undefault` have to agree; the tests in
  // apps/web assert that they do, for every schema built through here.
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [key, undefault(field as z.ZodTypeAny)]),
  ) as unknown as { [K in keyof S]: Undefaulted<S[K]> }

  return z.object(shape).partial()
}

/**
 * `.default()` and `.prefault()` both supply a value when the input has none,
 * so both are stripped. Only the outermost wrapper is unwrapped, which is where
 * these schemas put them.
 */
function undefault(field: z.ZodTypeAny): z.ZodTypeAny {
  if (field instanceof z.ZodDefault) return field.def.innerType as z.ZodTypeAny
  if (field instanceof z.ZodPrefault) return field.def.innerType as z.ZodTypeAny
  return field
}

type Undefaulted<T> =
  T extends z.ZodDefault<infer Inner> ? Inner : T extends z.ZodPrefault<infer Inner> ? Inner : T
