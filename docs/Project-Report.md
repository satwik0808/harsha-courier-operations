# Mini-Project Report

## Title

Intelligent Courier Management & Delivery Analytics System

## Abstract

This project implements a courier operations dashboard for a franchise branch. It supports shipment registration, status tracking, employee assignments, delivery history, customer complaints, analytics, QR labels, and print-ready reports. A public tracking page lets a customer look up progress using a reference number. The owner creates employee accounts; employees set a personal password during first-time activation and then use regular sign-in. There are two runtime modes: local Python + SQLite and a deployed Netlify site using a JavaScript Function + PostgreSQL.

## Problem statement

A small branch may record parcel details, staff assignments, and delivery outcomes across separate registers or spreadsheets. That makes it harder to see a shipment's latest status, understand failed attempts, and respond to customer enquiries. This prototype brings those records into one branch-level application.

## Objectives

- Centralize parcel records and route/status updates.
- Give the owner tools to assign work and maintain employee access.
- Preserve a timestamped history for each parcel.
- Let customers look up their shipment and submit a request.
- Summarize shipment performance and print reports or save them as PDFs.

## Scope

The demo covers one branch. It is publicly hosted on Netlify but does not connect to DTDC's production systems, real-time GPS, payment gateways, SMS, or email services. Local QR links target localhost; deployed QR links target the public tracking page.

## Technology

- Front end: HTML, CSS, browser JavaScript, SVG charts.
- Local back end: Python 3 standard-library HTTP server with JSON endpoints.
- Deployed back end: JavaScript ES module in a Netlify Function, also exposing JSON endpoints.
- Local database: SQLite. Deployed database: PostgreSQL through Netlify Database.
- Deployment: Node.js/npm, Netlify CLI, `netlify.toml`, and `scripts/build.mjs`.
- QR codes: Python and Node.js `qrcode` packages generate SVG labels.
- Charts: browser JavaScript creates interactive SVG charts. Reports use the browser print dialog to print or save as PDF.

## Modules

1. Authentication and role-based access.
2. Branch profile and operations overview.
3. Shipment creation, editing, deletion, filtering, employee assignment, and status updates.
4. Shipment event history and delivery-attempt details.
5. Employee account activation, owner notifications, and performance summary.
6. Customer tracking and complaint submission.
7. Complaint assignment and resolution.
8. Interactive analytics and print-to-PDF reporting.

## Data and workflow

The owner registers a shipment. A tracking ID is assigned and a creation event is stored. The owner creates an employee account, shares its code and temporary password, then assigns parcels to that employee. The employee activates the account once, sets a personal password, and later signs in to update assigned shipments. The owner receives local dashboard notifications when employee accounts are created or used. Status changes and delivery-failure reasons are timestamped. Customers see public route/status details and can submit a request against the tracking number.

## Results

The application separates owner, employee, and public capabilities. The local instance keeps records in SQLite; the deployed instance shares records through PostgreSQL. Reports and charts summarize records from the active database. The project is designed to support a classroom walkthrough of a typical courier branch workflow.

## Conclusion and future enhancements

The prototype demonstrates an end-to-end branch workflow from booking through delivery follow-up. Future work could add live carrier integration, geocoding, email or SMS delivery alerts, automated backups, multi-branch access, and stronger deployment monitoring.
