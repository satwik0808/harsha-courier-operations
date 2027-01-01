# Software Requirements Specification

## 1. Purpose

The Intelligent Courier Management & Delivery Analytics System is a classroom prototype for a single DTDC franchise branch. It provides a local dashboard and a deployed Netlify dashboard for recording and following consignments, while giving customers a public tracking view.

## 2. Users and roles

- Owner / branch administrator: manages branch settings, users, shipments, assignments, complaints, and reports.
- Delivery employee: activates an owner-created account with a temporary password, then signs in with an employee code or email, sees only assigned shipments, records delivery progress, and changes their password.
- Customer: looks up a shipment by reference and submits a delivery request or complaint without signing in.

## 3. Functional requirements

1. On first launch, the owner creates a password; later visits require authentication.
2. The owner can create, view, search, filter, edit, assign, and delete shipments.
3. Each shipment records sender/recipient contact details, full pickup and delivery addresses, direction, origin, destination, optional PIN, service, weight, charge, assigned employee, status, and delivery note. Sender and recipient phone numbers contain exactly 10 digits.
4. Valid shipment states are Booked, In transit, Out for delivery, Delivered, Delivery failed, Returned to origin, and Exception.
5. A failure or exception update must include a reason. Status and assignment changes are recorded in shipment history.
6. The owner can create, update, activate, or deactivate employee accounts and reset their passwords.
7. A new employee must replace their temporary password with a personal password before using the regular sign-in flow.
8. The owner receives dashboard notifications when an employee account is created, activated, or used to sign in.
9. An employee can see and update only assigned parcels and can change their own password; their dashboard does not expose owner reports or financial details.
10. A customer can search by tracking reference and view status, route, and public events.
11. A customer can submit a complaint tied to a valid tracking reference. The owner can assign it, add an internal note, and update it through Open, In review, and Resolved.
12. The owner can generate a QR label for one shipment or print a batch of QR labels for all shipments. The owner can also print the operations report or save it as a PDF.
13. The dashboard provides interactive shipment activity and status charts plus destination, employee, delivery-issue, and volume summaries.
14. The user interface adapts to desktop and narrow viewports.

## 4. Quality requirements

- In local mode, store records in SQLite and do not expose the database through static file serving. In deployed mode, store shared records in PostgreSQL through a Netlify Function.
- Store passwords as salted PBKDF2 hashes and use an HTTP-only session cookie.
- Validate required shipment fields, amounts, employee assignment, state values, and complaint data before saving.
- Escape user-provided text when rendering it in browser markup.
- Keep the customer page usable without an account and avoid publishing sender and recipient contact details.
- Keep local setup simple with Python and a browser, and support shared online use through Netlify hosting, Functions, and Database.

## 5. Assumptions and constraints

- Python 3.10+ and a modern browser are available.
- The branch has internet access only for optional web fonts; core screens do not depend on a third-party API.
- QR scanning requires a supported browser and camera permission; manual entry is the fallback.
- The application is a classroom demo. It is publicly hosted on Netlify but has no DTDC integration, payment collection, SMS, email, or live GPS.
- Initial empty databases receive sample records for demonstration. Existing records are retained and migrated by the server.

## 6. Acceptance criteria

The owner can maintain branch, employee, shipment, and complaint records; employees can update only assigned deliveries; customers can look up shipment progress and create requests; and the owner can print reports or save them as PDFs. The interface remains usable at narrow widths and retains data after server restarts.
