# System Architecture and Data Model

## Architecture

There are two runtime paths. Locally, Python's standard-library HTTP server serves the browser files and JSON API; SQLite stores the local data. On Netlify, static HTML/CSS/JavaScript is hosted from `dist/`, `/api/*` routes to a JavaScript Netlify Function, and Netlify Database (PostgreSQL) stores shared online data. The browser uses the same JSON API style in either environment. The public tracking endpoint returns a restricted view. Neither path integrates with DTDC's live network.

    Local browser ── Python JSON API ── SQLite
    Netlify browser ── Netlify Function JSON API ── PostgreSQL
    Customer tracking page ── public tracking endpoint ── restricted shipment view
    Owner dashboard ── QR SVG / browser print-to-PDF

## Main components

- Presentation: index.html, app.js, styles.css; track.html, track.js, tracking.css.
- Local API: `server.py`; validates input, manages sessions, enforces owner/employee access, and reads/writes SQLite.
- Deployed API: `netlify/functions/api.mjs`; provides the deployed JSON API, enforces access, and reads/writes PostgreSQL.
- Local persistence: `data/harsha_courier.db`; initialized and migrated by `server.py`.
- Deployed schema: SQL migrations under `netlify/database/migrations/`.
- QR generation: `qrcode` package in Python and Node.js; SVG charts are drawn in `app.js`.
- Deployment: `scripts/build.mjs` prepares `dist/`; `netlify.toml` configures the site, function and API redirect.

## Entity relationship

    erDiagram
      EMPLOYEES ||--o{ SHIPMENTS : assigned_to
      EMPLOYEES ||--o{ SHIPMENT_EVENTS : records
      EMPLOYEES ||--o{ COMPLAINTS : assigned_to
      EMPLOYEES ||--o{ OWNER_NOTIFICATIONS : activity
      SHIPMENTS ||--o{ SHIPMENT_EVENTS : has
      SHIPMENTS ||--o{ COMPLAINTS : receives
      APP_META {
        text key PK
        text value
      }
      EMPLOYEES {
        integer id PK
        text employee_code UK
        text name
        text phone
        text email
        text password_hash
        integer must_change_password
        integer active
        text created_at
      }
      SHIPMENTS {
        integer id PK
        text tracking_id UK
        text sender
        text recipient
        text origin
        text destination
        text origin_address
        text destination_address
        text status
        text direction
        real weight
        real amount
        integer assigned_employee_id FK
        integer delivery_attempts
        text created_at
        text updated_at
      }
      SHIPMENT_EVENTS {
        integer id PK
        text tracking_id FK
        text status
        text event_type
        text details
        integer employee_id FK
        text occurred_at
      }
      COMPLAINTS {
        integer id PK
        text tracking_id FK
        text customer_name
        text contact
        text category
        text message
        text status
        integer assigned_employee_id FK
        text internal_note
        text created_at
        text updated_at
      }
      OWNER_NOTIFICATIONS {
        integer id PK
        text kind
        text title
        text message
        integer employee_id FK
        text created_at
        text read_at
      }

## Main workflows

### Shipment creation and delivery

1. The owner submits shipment details in the dashboard.
2. The server validates values, assigns a tracking reference, saves the shipment, and creates an initial history event.
3. The owner assigns an active employee.
4. The employee signs in and changes the status of an assigned parcel.
5. The server records the update and time in shipment history.
6. The customer tracking page reads the public status, route, and customer-visible event list.

### Complaint handling

1. The customer first looks up a valid tracking reference.
2. The customer submits a delivery request or issue.
3. The owner reviews it in the Complaints section, assigns an employee if needed, adds an internal note, and updates the resolution state.

## Security boundaries

- Owner-only endpoints manage branch configuration, employees, complaints, exports, and shipment deletion/editing.
- Employees are scoped to their assigned shipments for reads and status updates.
- The public tracking API returns route/status fields and filters employee-assignment events; it does not return personal sender or recipient contact details.
- Passwords are hashed; the raw owner and employee passwords are not stored in the database.
