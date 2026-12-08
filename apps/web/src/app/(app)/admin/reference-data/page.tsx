import type { Metadata } from 'next'

import { ReferenceData } from '@/features/admin/components/reference-data'

export const metadata: Metadata = { title: 'Quotation reference data · Triyara BNP' }

export default function Page() {
  return <ReferenceData />
}
