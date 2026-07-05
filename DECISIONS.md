# Design Decisions — TransportCare

## 2026-07-04: Multi-facility architecture with super admin

- **Decision**: Support multiple facilities with a super admin who manages facilities and creates the first admin per facility.
- **Reason**: User requirement — single deployment serves multiple nursing homes with data isolation.
- **Rejected**: Single-facility app — too limiting for real deployment scenarios.
- **Constraint**: All queries must enforce facilityId scoping. Super admin operates outside facility scope. # ← do not remove

## 2026-07-04: Case manager role = staff-level + approve

- **Decision**: Case managers can view/edit all transport requests AND approve/reject resident requests, but cannot manage residents or staff records.
- **Reason**: User specified this as the access level — between admin and regular staff.
- **Rejected**: Full admin access (too permissive) and staff-only without approve (too restrictive).
- **Constraint**: Case manager approve/reject must be enforced in API middleware, not just UI. # ← do not remove

## 2026-07-04: Advance booking only, no on-demand dispatch

- **Decision**: Transport requests are for future dates only. No real-time "need a ride now" flow.
- **Reason**: Nursing facility transports are planned for appointments, not ad-hoc.
- **Rejected**: Real-time dispatch — adds complexity (driver GPS, live matching) with no stated need.
- **Constraint**: Validate that transport date/time is in the future on create. # ← do not remove

## 2026-07-04: One-time transports only, no recurring schedules

- **Decision**: Each transport is a standalone request. No recurring patterns (e.g., weekly dialysis).
- **Reason**: User chose one-time only for v1.
- **Rejected**: Recurring with auto-generation — deferred to future version.
- **Constraint**: No recurrence fields in the transport model. # ← do not remove

## 2026-07-04: Admin-configurable transport types

- **Decision**: Transport type categories are configurable by the facility admin, not hardcoded.
- **Reason**: Facilities may have different transport needs beyond the defaults.
- **Rejected**: Fixed list (too rigid) and free-form text (inconsistent data).
- **Constraint**: Seed default types on facility creation. Deactivated types excluded from dropdowns. # ← do not remove

## 2026-07-04: Online-only PWA

- **Decision**: PWA for installability only. All operations require network connectivity.
- **Reason**: User specified online-only. Offline sync adds significant complexity for low benefit.
- **Rejected**: Full offline + sync — too complex for v1.
- **Constraint**: Show friendly offline fallback page, not broken UI. # ← do not remove

## 2026-07-04: Staff-created requests auto-approved

- **Decision**: When admin or case manager creates a transport request, it is auto-approved (status = 'scheduled' if driver assigned, 'approved' if not).
- **Reason**: Staff are trusted to schedule transports without a separate approval step.
- **Rejected**: All requests require approval — unnecessary friction for staff.
- **Constraint**: Only resident-created requests go through the approval workflow. # ← do not remove

## 2026-07-04: Username + password auth with JWT

- **Decision**: Simple username/password login with JWT (15 min access, 7 day refresh).
- **Reason**: User chose this approach. Suitable for a facility where admin creates accounts.
- **Rejected**: PIN-based for residents (simpler but less secure), email-based (residents may not have email).
- **Constraint**: Passwords hashed with bcrypt (12 rounds). No plain-text storage. # ← do not remove

## 2026-07-04: Tech stack — React + Vite + Tailwind + Express + MongoDB

- **Decision**: React 18+ with TypeScript, Vite bundler, Tailwind CSS. Express with TypeScript backend. MongoDB with Mongoose ODM. Socket.IO for real-time.
- **Reason**: User requirement. Well-supported stack for PWA + real-time apps.
- **Rejected**: No alternatives considered — user specified the stack.
- **Constraint**: Do not introduce additional frameworks (Next.js, Redux, etc.) without explicit approval. # ← do not remove
