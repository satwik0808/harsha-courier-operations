# Presentation Outline

Suggested 8–10 minute presentation. Replace the bracketed details with your student/institute information.

## Slide 1 — Title
- Intelligent Courier Management & Delivery Analytics System
- Harsha Enterprise · DTDC franchise branch
- Student name, class, guide, institute, date

## Slide 2 — Problem
- Shipment information can be spread across registers and files.
- Staff need a current view of assigned delivery work.
- Customers need an easy way to ask about a parcel.

## Slide 3 — Objectives and scope
- Manage shipments and delivery outcomes.
- Give owners and employees role-appropriate access.
- Provide customer tracking and request handling.
- Public classroom demo is deployed on Netlify; no production DTDC API is used.

## Slide 4 — Technology
- HTML, CSS, browser JavaScript.
- Python HTTP server and JSON API for the local version.
- SQLite locally; Netlify Functions (JavaScript) and Netlify Database (PostgreSQL) in the deployed version.
- Node.js/npm and Netlify CLI for build and deployment; qrcode package for QR labels.

## Slide 5 — System architecture
- Show both paths: browser → Python API → SQLite locally, and browser → Netlify Function → PostgreSQL online.
- Explain owner, employee, and public tracking roles.
- Show the entity relationship diagram from Architecture.md.

## Slide 6 — Owner dashboard walkthrough
- Branch settings and overview metrics.
- Shipment create/edit/delete and employee assignment.
- Interactive activity/status charts and search/filter.

## Slide 7 — Delivery and customer workflow
- First-time employee account activation and returning sign-in.
- Owner notifications for account creation and employee sign-ins.
- Employee's assigned shipment list.
- Status updates, reasons, and shipment event timeline.
- Customer tracking, QR scan/manual entry, and complaint form.

## Slide 8 — Analytics and reports
- Destination and employee performance summaries.
- Delivery issues and shipment-volume estimate.
- Print or save the operations report as a PDF.

## Slide 9 — Security and limitations
- Hashed passwords, session cookie, owner/employee scopes.
- Demo records use landmark addresses, not real customer home addresses.
- No live DTDC tracking, messaging, payment, or GPS integration.

## Slide 10 — Summary and questions
- Recap the project objectives and implemented modules.
- Mention future work: carrier API, GPS, email/SMS alerts, multi-branch hosting.
