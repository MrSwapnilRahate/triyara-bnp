'use client'

import { zodResolver } from '@hookform/resolvers/zod'
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Combobox,
  EmptyState,
  Input,
  Label,
  PageHeader,
  Switch,
  Textarea,
  useToast,
} from '@triyara/ui'
import { type CreateCategoryDto, createCategorySchema } from '@triyara/validation'
import { ShieldAlert } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'

import { useAbility } from '@/lib/ability-context'
import { ApiError } from '@/lib/api-client'
import { describeApiError } from '@/lib/api-error'

import { useCategories, useCreateCategory, useUpdateCategory } from '../api/categories'
import type { Category } from '../types'

/**
 * An empty text input means "not provided", not "the empty string".
 *
 * It matters most for `slug`: blank must reach the API as absent so the service
 * derives it from the name, where '' would fail the lowercase-hyphen regex and
 * reject a field the user deliberately left alone.
 */
const optionalText = { setValueAs: (value: unknown) => (value === '' ? undefined : value) }

type CategoryFormInput = z.input<typeof createCategorySchema>

export interface CategoryFormProps {
  /** Absent for create; present for edit. */
  category?: Category
  version?: number
}

/**
 * Category create and edit (TRY-BNP-PORTAL-01 §8, §18).
 *
 * Validates against `createCategorySchema` from @triyara/validation - the SAME
 * object the API enforces, so client and server validation cannot drift.
 *
 * The tree's own shape rules stay server-side, where they are enforced
 * transactionally: a category may not be its own parent, may not move beneath
 * its own descendant, and its slug must be unique in the organization. This form
 * keeps the first two off the screen by leaving those categories out of the
 * parent list, which is an affordance rather than a check - the API is still
 * what decides, and its 422 and 409 are mapped back onto the fields below.
 */
export function CategoryForm({ category, version }: CategoryFormProps) {
  const router = useRouter()
  const toast = useToast()
  const ability = useAbility()
  const isEdit = Boolean(category)

  // Active categories only: the API refuses a soft-deleted parent, so offering
  // one would be offering a guaranteed 404.
  const categories = useCategories()
  const create = useCreateCategory()
  const update = useUpdateCategory(category?.id ?? '')

  // Three generics, not one: the schema applies .default() to `sortOrder` and
  // `isActive`, so its INPUT type has them optional while its OUTPUT type does
  // not. Collapsing the two is what makes zodResolver refuse to typecheck.
  const form = useForm<CategoryFormInput, unknown, CreateCategoryDto>({
    resolver: zodResolver(createCategorySchema),
    defaultValues: {
      name: category?.name ?? '',
      slug: category?.slug ?? undefined,
      description: category?.description ?? undefined,
      parentId: category?.parentId ?? undefined,
      sortOrder: category?.sortOrder ?? 0,
      isActive: category?.isActive ?? true,
    },
  })

  /**
   * The version these values came from, frozen with them.
   *
   * `STALE_TIME.detail` is 0, so the edit page refetches on every mount - and
   * React Query hands back the cached record first, with `isPending` already
   * false. The page therefore mounts this form from the stale snapshot and
   * re-renders with the fresh one a moment later. `defaultValues` is read once,
   * so the fields keep the stale values while the `version` prop advances.
   *
   * Sending that pair would be a silent lost update: an If-Match the server
   * accepts, carrying field values from before somebody else's edit. Freezing
   * the version alongside the values keeps them one snapshot, so the mismatch
   * produces the 412 the design intends - "this record changed while you were
   * editing", which `describeApiError` already maps - instead of overwriting
   * the newer row. Optimistic concurrency does the work; this just stops the
   * form handing it a version its values never matched.
   */
  const [loadedVersion] = useState(() => version ?? category?.version)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    watch,
    formState: { errors, isSubmitting, isDirty },
  } = form

  // The tree hides the links that lead here, but both routes that render this
  // form - /catalog/categories/new and /[id]/edit - are still reachable by URL,
  // bookmark or back button. Without this a reader could fill the whole form in
  // and discover only on Save that they cannot write the catalogue.
  //
  // Advisory, exactly like every other ability check on the client: the API is
  // still the authority and still 403s. This only stops the screen offering
  // something it cannot deliver. Placed after the hooks above so the early
  // return never changes how many run.
  const canWrite = ability.can(isEdit ? 'update' : 'create', 'Category')

  if (!canWrite) {
    return (
      <>
        <PageHeader title={isEdit ? 'Edit category' : 'New category'} />
        <div className="p-gutter">
          <EmptyState
            variant="error"
            icon={<ShieldAlert />}
            title="You cannot change the catalog"
            description="Categories organise every product in the catalog, so creating and editing them is reserved to administrators and export managers. You can still browse the tree and filter products by it."
            action={
              <Button asChild variant="secondary">
                <Link href="/catalog/categories">Back to categories</Link>
              </Button>
            }
          />
        </div>
      </>
    )
  }

  async function onSubmit(values: CreateCategoryDto) {
    try {
      if (isEdit && category) {
        await update.mutateAsync({
          dto: {
            ...values,
            // `undefined` means "leave the parent alone" to a PATCH, so clearing
            // the field would silently keep the old parent. Explicit null is how
            // the contract says "detach this to the root".
            parentId: values.parentId ?? null,
          },
          // `loadedVersion`, not the current prop - see the note above.
          version: loadedVersion ?? category.version,
        })
        toast.success('Category saved')
      } else {
        await create.mutateAsync(values)
        toast.success('Category created')
      }
      // Both land on the tree: a category has no detail screen of its own, and
      // the tree is where the new path and nesting actually become visible.
      router.push('/catalog/categories')
    } catch (error) {
      // Field-level rejections land on their inputs; everything else becomes a
      // form-level banner plus a toast carrying the request id (§20).
      if (error instanceof ApiError) {
        for (const fieldError of error.fieldErrors) {
          setError(fieldError.field as keyof CategoryFormInput, {
            type: 'server',
            message: fieldError.message,
          })
        }
        if (error.fieldErrors.length > 0) return
      }
      const described = describeApiError(error)
      toast.error(described.title, {
        ...(described.description ? { description: described.description } : {}),
        ...(described.requestId ? { requestId: described.requestId } : {}),
      })
    }
  }

  /**
   * The category itself and its whole subtree are left out when editing.
   *
   * Both are rejected by the repository inside the transaction that rewrites
   * paths - 'cannot be its own parent' and 'cannot be moved beneath its own
   * descendant'. Offering them would be offering a guaranteed 422. Matched on
   * the materialised `path`, which is exactly what the server compares, rather
   * than by walking children: a node's descendants all carry its path as a
   * prefix, so one startsWith covers an arbitrarily deep subtree.
   */
  const parentOptions = (categories.data?.items ?? [])
    .filter((c) => {
      if (!category) return true
      return c.id !== category.id && !c.path.startsWith(`${category.path}/`)
    })
    .map((c) => ({ value: c.id, label: c.name, hint: c.path }))

  return (
    <>
      <PageHeader
        title={isEdit ? 'Edit category' : 'New category'}
        {...(category ? { identifier: category.path } : {})}
        description={
          isEdit
            ? 'Renaming or moving a category rewrites the path of everything beneath it.'
            : 'Categories nest without limit. A product belongs to exactly one.'
        }
        actions={
          <>
            <Button asChild variant="ghost">
              <Link href="/catalog/categories">Cancel</Link>
            </Button>
            <Button
              type="submit"
              form="category-form"
              variant="primary"
              loading={isSubmitting}
              disabled={isEdit && !isDirty}
            >
              {isEdit ? 'Save changes' : 'Create category'}
            </Button>
          </>
        }
      />

      <form id="category-form" onSubmit={handleSubmit(onSubmit)} className="p-gutter">
        <div className="mx-auto grid max-w-3xl gap-gutter">
          {Object.keys(errors).length > 0 ? (
            <Alert tone="danger" title="Check the highlighted fields">
              {Object.entries(errors)
                .map(([field, e]) => `${field}: ${e?.message as string}`)
                .join(' · ')}
            </Alert>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Identity</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-gap-lg sm:grid-cols-2">
              <Field label="Name" required error={errors.name?.message} htmlFor="name">
                <Input id="name" {...register('name')} invalid={Boolean(errors.name)} />
              </Field>

              <Field
                label="Slug"
                error={errors.slug?.message}
                htmlFor="slug"
                hint={
                  isEdit
                    ? 'Changing this rewrites the path of every category beneath it.'
                    : 'Left blank, it is derived from the name.'
                }
              >
                <Input
                  id="slug"
                  {...register('slug', optionalText)}
                  invalid={Boolean(errors.slug)}
                  placeholder="dehydrated-onion"
                  autoComplete="off"
                />
              </Field>

              <Field
                label="Parent"
                error={errors.parentId?.message}
                htmlFor="parentId"
                className="sm:col-span-2"
                hint={
                  isEdit
                    ? 'Clear this to move the category to the top level. Its own subtree is not listed.'
                    : 'Leave empty for a top-level category.'
                }
              >
                <Combobox
                  id="parentId"
                  options={parentOptions}
                  value={watch('parentId') || null}
                  onValueChange={(value) =>
                    setValue('parentId', value ?? undefined, {
                      shouldDirty: true,
                      shouldValidate: true,
                    })
                  }
                  loading={categories.isPending}
                  invalid={Boolean(errors.parentId)}
                  placeholder="Top level"
                  emptyMessage="No other categories to nest under."
                />
              </Field>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Presentation</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-gap-lg">
              <Field label="Description" error={errors.description?.message} htmlFor="description">
                <Textarea
                  id="description"
                  rows={4}
                  {...register('description', optionalText)}
                  invalid={Boolean(errors.description)}
                />
              </Field>

              <Field
                label="Sort order"
                error={errors.sortOrder?.message}
                htmlFor="sortOrder"
                hint="Siblings with the same value fall back to alphabetical path order."
              >
                <Input
                  id="sortOrder"
                  type="number"
                  min={0}
                  {...register('sortOrder')}
                  invalid={Boolean(errors.sortOrder)}
                  className="max-w-32"
                />
              </Field>

              <div className="flex items-center gap-gap">
                <Switch
                  id="isActive"
                  checked={watch('isActive')}
                  onCheckedChange={(checked) =>
                    setValue('isActive', checked, { shouldDirty: true })
                  }
                />
                <Label htmlFor="isActive">Active in the catalog</Label>
              </div>
            </CardContent>
          </Card>
        </div>
      </form>
    </>
  )
}

function Field({
  label,
  htmlFor,
  required,
  error,
  hint,
  className,
  children,
}: {
  label: string
  htmlFor: string
  required?: boolean
  error?: string
  hint?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={className}>
      <Label htmlFor={htmlFor} required={required}>
        {label}
      </Label>
      <div className="mt-gap-xs">{children}</div>
      {error ? (
        <p className="mt-gap-xs text-xs text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-gap-xs text-xs text-content-subtle">{hint}</p>
      ) : null}
    </div>
  )
}
