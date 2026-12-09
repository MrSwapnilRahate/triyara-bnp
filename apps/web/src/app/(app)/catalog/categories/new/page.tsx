import type { Metadata } from 'next'

import { CategoryForm } from '@/features/catalog/components/category-form'

export const metadata: Metadata = { title: 'New category · Triyara BNP' }

export default function Page() {
  return <CategoryForm />
}
