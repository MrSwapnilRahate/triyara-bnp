import type { Action, AppAbility, Subject } from '@triyara/auth'
import type { NavGroup, NavItem } from '@triyara/ui'
import {
  Activity,
  Bell,
  BellRing,
  Building2,
  Coins,
  FileSearch,
  FileText,
  FolderTree,
  Gauge,
  Inbox,
  KeyRound,
  Package,
  Quote,
  Radar,
  ScrollText,
  ShieldCheck,
  Truck,
  UserCog,
  Users,
} from 'lucide-react'

/**
 * Navigation registry (TRY-BNP-PORTAL-01 §4).
 *
 * Each item declares the ability it requires. Items the user cannot use are
 * FILTERED OUT, not disabled: a greyed "Administration" group teaches a
 * read-only user only that something exists they cannot have, and the API would
 * refuse them anyway.
 *
 * Screens not yet built are absent from this registry rather than present and
 * broken - a nav item that 404s is worse than one that is missing.
 */
interface GuardedItem extends NavItem {
  /** Omitted means "every authenticated user". */
  requires?: { action: Action; subject: Subject }
}

interface GuardedGroup {
  heading?: string
  items: GuardedItem[]
}

export const NAVIGATION: GuardedGroup[] = [
  {
    items: [{ label: 'Dashboard', href: '/dashboard', icon: <Gauge />, matchNested: false }],
  },
  {
    heading: 'Sourcing',
    items: [
      // Website enquiries sit ABOVE RFQs deliberately: an intake record is what
      // arrives first, and an RFQ is what an operator makes of it. The order on
      // screen is the order of the workflow.
      { label: 'Website enquiries', href: '/quote-requests', icon: <Inbox /> },
      { label: 'RFQs', href: '/rfqs', icon: <FileSearch /> },
      { label: 'Quotations', href: '/quotations', icon: <Quote /> },
      { label: 'Suppliers', href: '/suppliers', icon: <Truck /> },
      { label: 'Find suppliers', href: '/suppliers/find', icon: <Radar /> },
    ],
  },
  {
    heading: 'Catalog',
    items: [
      { label: 'Products', href: '/catalog/products', icon: <Package /> },
      { label: 'Categories', href: '/catalog/categories', icon: <FolderTree /> },
      // Specifications and Tags are reference data, not screens: the catalog
      // reference service and its routes are read-only - no create, update or
      // delete exists anywhere - and both are seeded as fixed vocabularies.
      // They reach the user through the product form's pickers, and the entries
      // here only ever led to a 404.
    ],
  },
  {
    heading: 'Relationships',
    items: [
      { label: 'Accounts', href: '/accounts', icon: <Users /> },
      { label: 'Verifications', href: '/verifications', icon: <ShieldCheck /> },
      { label: 'Documents', href: '/documents', icon: <FileText /> },
    ],
  },
  {
    heading: 'Activity',
    items: [
      { label: 'Activity feed', href: '/activity', icon: <Activity /> },
      { label: 'Notifications', href: '/notifications', icon: <Bell /> },
    ],
  },
  {
    // Personal settings carry no `requires`: every signed-in user has a
    // profile and notification preferences of their own.
    heading: 'You',
    items: [
      { label: 'My profile', href: '/settings/profile', icon: <UserCog /> },
      { label: 'Notifications', href: '/settings/notifications', icon: <BellRing /> },
    ],
  },
  {
    heading: 'Administration',
    items: [
      {
        label: 'Users',
        href: '/admin/users',
        icon: <Users />,
        requires: { action: 'manage', subject: 'User' },
      },
      // Roles is deliberately absent until /admin/roles exists. The matrix it
      // would show is already reachable on a person's Permissions tab, and a
      // sidebar entry that 404s is worse than one that is missing.
      {
        // Gated on `manage User` rather than on being the super administrator:
        // that is an email check, not a CASL ability, and the client must not
        // hold the list. The page itself refuses anyone else and says why.
        label: 'Admin access',
        href: '/admin/access-requests',
        icon: <KeyRound />,
        requires: { action: 'manage', subject: 'User' },
      },
      {
        label: 'Organization',
        href: '/admin/organization',
        icon: <Building2 />,
        requires: { action: 'manage', subject: 'Organization' },
      },
      {
        // Payment terms and FX rates. Gated the same as Organization, because
        // it is the same kind of thing: configuration that decides what every
        // future quotation is worth.
        label: 'Reference data',
        href: '/admin/reference-data',
        icon: <Coins />,
        requires: { action: 'manage', subject: 'Organization' },
      },
      {
        label: 'Audit log',
        href: '/admin/audit',
        icon: <ScrollText />,
        requires: { action: 'manage', subject: 'AuditLog' },
      },
      // API docs is deliberately absent, for the same reason Roles is: there is
      // no /admin/api-docs page, and a sidebar entry that 404s is worse than one
      // that is missing. The OpenAPI documents are served at
      // /api/*/openapi.json for any signed-in user and need no screen to exist.
    ],
  },
]

/**
 * Filters the registry against the caller's ability and drops any group left
 * empty, so an entirely forbidden section leaves no orphan heading.
 */
export function visibleNavigation(
  ability: Pick<AppAbility, 'can'>,
  badges: Record<string, number> = {},
): NavGroup[] {
  return NAVIGATION.map((group) => ({
    heading: group.heading,
    items: group.items
      .filter((item) => !item.requires || ability.can(item.requires.action, item.requires.subject))
      .map(({ requires: _requires, ...item }) => ({
        ...item,
        ...(badges[item.href] ? { badge: badges[item.href] } : {}),
      })),
  })).filter((group) => group.items.length > 0)
}
