# PRD: Nursing Facility Transport Management System (TransportCare)

## 1. Overview

TransportCare is a multi-facility Progressive Web App (PWA) for managing resident transport requests at nursing facilities. Residents need transport for physician visits, bank visits, family functions, admissions, discharges, and other purposes. The app streamlines requesting, approving, scheduling, and tracking these transports.

## 2. Problem Statement

Nursing facilities coordinate dozens of resident transports daily across multiple purposes. Without a centralized system, coordination relies on paper forms, phone calls, and manual driver scheduling — leading to missed appointments, double-bookings, and poor visibility for staff and residents.

## 3. Users & Roles

| Role | Description |
|------|-------------|
| **Super Admin** | Manages facilities. Creates facilities and the first admin user per facility. Has no access to facility-level operations (residents, staff, transports). |
| **Admin** | Facility-scoped. Manages residents, staff, transport types, and transport requests. Can approve/reject resident-raised requests. Full CRUD on all facility data. |
| **Case Manager** | Facility-scoped. Can view and edit transport requests for all residents. Can approve/reject resident-raised requests. Cannot manage resident or staff records. |
| **Driver** | Facility-scoped. Can view transport requests assigned to self for the current day. Read-only. |
| **Resident** | Facility-scoped. Can create transport requests for self. Can view own requests only. Requests require admin or case manager approval before scheduling. |

## 4. Authentication & Authorization

- **Method**: Username + password credentials.
- **Account creation**: Super admin creates facilities + first admin. Admin creates staff (admin, case manager, driver) and resident accounts within their facility.
- **Session**: JWT-based with refresh tokens.
- **Facility isolation**: All queries are scoped to the user's assigned facility. Super admin operates outside facility scope.

## 5. Core Features

### 5.1 Facility Management (Super Admin)

- Create, edit, deactivate facilities (name, address, phone, status).
- Create the first admin user for a facility.
- View list of all facilities with status.
- Cannot access facility-internal data (residents, transports, etc.).

### 5.2 Resident Management (Admin)

- Add resident: name, date of birth, room number, admission date, medical needs (wheelchair, oxygen, ambulatory status), emergency contact, status (active/discharged).
- Edit resident details.
- Deactivate resident (on discharge — soft delete, preserves transport history).
- Search and filter residents by name, room, status.
- Create resident's login credentials (username + password).

### 5.3 Staff Management (Admin)

- Add staff: name, role (admin, case manager, driver), contact info, status (active/inactive).
- Edit staff details.
- Deactivate staff (soft delete).
- Create staff login credentials.
- Manage driver availability (mark drivers as available/unavailable).

### 5.4 Transport Type Management (Admin)

- Admin-configurable list of transport type categories.
- Default seed types: Admission, Physician Visit, Bank Visit, Family Function, Discharge, Other.
- Add, edit, deactivate transport types.
- Transport types are facility-scoped.

### 5.5 Transport Request Management

#### Creating a Request
- **Who can create**: Admin, Case Manager, Resident.
- **Fields**:
  - Resident (auto-filled for resident role; selectable for staff)
  - Transport type (from admin-configured list)
  - Date and time (advance booking — must be future date/time)
  - Pickup location (default: facility address, editable)
  - Drop-off location (required)
  - Return transport needed (yes/no; if yes, return time)
  - Assigned driver (staff selects from available facility drivers, or "Outside Agency")
  - Medical needs (pre-filled from resident profile, editable per trip):
    - Wheelchair required (yes/no)
    - Oxygen needed (yes/no)
    - Ambulatory status (ambulatory / non-ambulatory / limited mobility)
    - Special instructions (free text)
  - Notes (free text)

#### Approval Workflow
- **Staff-created requests** (admin or case manager): Auto-approved. Status set to "Scheduled".
- **Resident-created requests**: Status set to "Pending Approval". Admin or Case Manager must approve or reject.
  - Approve: Status moves to "Approved" → staff assigns driver → "Scheduled".
  - Reject: Status moves to "Rejected" with reason.

#### Request Statuses
| Status | Meaning |
|--------|---------|
| Pending Approval | Resident-created, awaiting admin/case manager approval |
| Approved | Approved but driver not yet assigned |
| Scheduled | Driver assigned, confirmed for the date |
| In Progress | Driver has started the transport |
| Completed | Transport finished |
| Cancelled | Cancelled by admin, case manager, or resident (before transport starts) |
| Rejected | Denied by admin or case manager (with reason) |

#### Editing / Cancelling
- Admin and Case Manager can edit any request in their facility (before "Completed").
- Residents can cancel their own pending/approved requests.
- Drivers cannot edit requests.

### 5.6 Driver Dashboard

- View assigned transports for today (default) with date navigation.
- Each entry shows: resident name, time, pickup, drop-off, medical needs, notes.
- Update transport status: mark "In Progress" and "Completed".
- Read-only on all other fields.

### 5.7 Real-Time Notifications (Socket.IO)

Events pushed to relevant connected users:
| Event | Recipients |
|-------|-----------|
| Transport request created | Admin, Case Manager (facility-scoped) |
| Transport request approved/rejected | Requesting resident |
| Driver assigned | Assigned driver |
| Transport status changed | Admin, Case Manager, assigned driver, resident |
| Transport cancelled | Admin, Case Manager, assigned driver (if assigned) |

In-app notification bell with unread count. Notification list with mark-as-read.

### 5.8 Dashboard Views

- **Admin/Case Manager Dashboard**: Today's transports (list), pending approvals count, upcoming transports this week, quick stats (total scheduled, completed, cancelled).
- **Driver Dashboard**: Today's assigned transports in chronological order.
- **Resident Dashboard**: Own upcoming transports, own request history, button to create new request.

## 6. Technical Architecture

| Layer | Technology |
|-------|-----------|
| Frontend | React 18+, TypeScript, Vite, Tailwind CSS |
| State Management | React Context + useReducer (or Zustand) |
| PWA | Vite PWA plugin, service worker for installability (online-only operations) |
| Backend | Node.js, Express.js, TypeScript |
| Database | MongoDB with Mongoose ODM |
| Real-time | Socket.IO (server + client) |
| Auth | JWT (access + refresh tokens), bcrypt for password hashing |
| API | RESTful JSON API |

### Project Structure
```
transport-care/
├── client/                  # React PWA
│   ├── src/
│   │   ├── components/      # Shared UI components
│   │   ├── pages/           # Route-level pages
│   │   ├── hooks/           # Custom React hooks
│   │   ├── context/         # Auth, notification context
│   │   ├── services/        # API client functions
│   │   ├── types/           # TypeScript interfaces
│   │   └── utils/           # Helpers
│   └── public/
├── server/
│   ├── src/
│   │   ├── models/          # Mongoose schemas
│   │   ├── routes/          # Express route handlers
│   │   ├── middleware/       # Auth, role-check, facility-scope
│   │   ├── services/        # Business logic
│   │   ├── sockets/         # Socket.IO event handlers
│   │   ├── config/          # DB, env config
│   │   └── utils/           # Helpers
│   └── seed/                # Default data seeding
└── shared/                  # Shared types between client/server
```

### Data Models

**Facility**
```
{ name, address, phone, status (active/inactive), createdAt, updatedAt }
```

**User**
```
{ username, passwordHash, role (super_admin/admin/case_manager/driver/resident),
  facilityId, name, contactInfo, status (active/inactive),
  residentProfile?: { dob, roomNumber, admissionDate, medicalNeeds, emergencyContact },
  driverProfile?: { isAvailable },
  createdAt, updatedAt }
```

**TransportType**
```
{ name, facilityId, status (active/inactive), createdAt }
```

**TransportRequest**
```
{ facilityId, residentId, transportTypeId, date, time,
  pickupLocation, dropoffLocation,
  returnNeeded, returnTime?,
  assignedDriverId?, outsideAgency (boolean),
  medicalNeeds: { wheelchair, oxygen, ambulatoryStatus, specialInstructions },
  status, rejectionReason?,
  createdBy, approvedBy?, notes,
  createdAt, updatedAt }
```

**Notification**
```
{ userId, facilityId, type, message, relatedTransportId?,
  read (boolean), createdAt }
```

## 7. API Endpoints (Summary)

| Method | Path | Access |
|--------|------|--------|
| POST | /api/auth/login | Public |
| POST | /api/auth/refresh | Authenticated |
| POST | /api/auth/logout | Authenticated |
| GET/POST | /api/facilities | Super Admin |
| PUT | /api/facilities/:id | Super Admin |
| POST | /api/facilities/:id/admin | Super Admin (create first admin) |
| GET/POST | /api/residents | Admin |
| GET/PUT | /api/residents/:id | Admin |
| GET/POST | /api/staff | Admin |
| GET/PUT | /api/staff/:id | Admin |
| GET/POST | /api/transport-types | Admin |
| PUT | /api/transport-types/:id | Admin |
| GET/POST | /api/transports | Admin, Case Manager, Resident (scoped) |
| GET/PUT | /api/transports/:id | Admin, Case Manager, Driver (status only) |
| PUT | /api/transports/:id/approve | Admin, Case Manager |
| PUT | /api/transports/:id/reject | Admin, Case Manager |
| PUT | /api/transports/:id/cancel | Admin, Case Manager, Resident (own) |
| GET | /api/transports/driver/today | Driver |
| GET | /api/notifications | Authenticated |
| PUT | /api/notifications/:id/read | Authenticated |

## 8. Non-Functional Requirements

- **Performance**: Page load under 3 seconds. API response under 500ms.
- **Security**: Passwords hashed with bcrypt (12 rounds). JWT expiry: 15 min access, 7 day refresh. All API endpoints validate facility scope.
- **Data Isolation**: All queries enforce facilityId scoping. No cross-facility data leakage.
- **PWA**: Installable on mobile/desktop. Online-only operations. App shell cached for fast startup.
- **Browser Support**: Chrome, Safari, Edge (latest 2 versions).
- **Accessibility**: Semantic HTML, keyboard navigation, ARIA labels on interactive elements.

## 9. Out of Scope (v1)

- Recurring/repeating transport schedules.
- SMS/email notifications (in-app only via Socket.IO).
- Billing, cost tracking, mileage logging.
- GPS/live tracking of drivers.
- Integration with external transport agencies.
- Reporting and analytics dashboards.
- Audit log of all changes.
- Multi-language support.

## 10. Success Criteria

1. Super admin can create a facility and its first admin.
2. Admin can manage residents, staff, drivers, and transport types.
3. Staff (admin/case manager) can create transport requests that are auto-approved.
4. Residents can create requests that require approval.
5. Admin/case manager can approve or reject resident requests.
6. Drivers see only their assigned transports for the day.
7. All relevant users receive real-time Socket.IO notifications on transport events.
8. Data is fully isolated per facility.
9. App is installable as a PWA.
