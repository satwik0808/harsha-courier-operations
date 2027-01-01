# Manual Verification Plan

These are planned manual checks; they have not been executed as automated tests.

| ID | Area | Steps | Expected result |
|---|---|---|---|
| M01 | First-run access | Open an empty installation and create an owner password | Dashboard opens; password setup is required only once |
| M02 | Owner sign-in | Sign out and sign in with the saved password | Owner dashboard opens |
| M03 | Branch settings | Change branch city/name and save | Header and branch heading show the saved details |
| M04 | Shipment creation | Create a parcel with pickup/delivery addresses, two 10-digit phone numbers, and an active assignee | Invalid phone lengths are rejected; a valid shipment gets a tracking ID and history entry |
| M05 | Shipment edit | Edit pickup/delivery addresses, destination PIN, and delivery note | Saved values return in the form and the destination details are visible in the shipment view |
| M06 | Shipment delete | Delete a selected shipment and confirm | Shipment and its dependent history are removed |
| M07 | Shipment search/filter | Search a recipient and select a status filter | Only matching shipments remain visible |
| M08 | Assignment | Assign and unassign a shipment | Assignee changes and an assignment history event is recorded |
| M09 | Failure status | Set Delivery failed without a reason, then with a reason | Blank reason is rejected; valid reason is saved with an attempt count |
| M10 | RTO and delivery | Update a shipment to Delivered and Returned to origin | Current state, summary, chart, and event history reflect the new state |
| M11 | Employee creation and activation | Owner adds an employee and shares the employee code plus temporary password; employee activates with a personal password | First-time setup opens the assigned-deliveries dashboard and owner receives activity alerts |
| M12 | Employee returning sign-in | Sign out and use Employee sign in with the personal password | Employee dashboard opens without repeating first-time setup |
| M13 | Employee scope | Sign in as an employee | Only assigned parcels appear; owner charts, reports, and branch financial details are hidden |
| M14 | Employee access control | Attempt an update on a parcel assigned to another employee | Server rejects the action |
| M15 | Employee password | Change the signed-in employee password and sign in again | New password works; previous password no longer works |
| M16 | Owner employee notifications | Create an account, activate it, and sign in as an employee | Owner notification list records each activity and can mark employee alerts read |
| M17 | Public tracking | Open a valid and an invalid reference on track.html | Valid reference shows route/status history without ETA; invalid reference shows an error |
| M18 | Tracking privacy | Inspect the public shipment payload | Sender/recipient contact information and ETA are not returned |
| M19 | Complaint submission | Submit a request against a valid tracking reference | Request appears in the owner complaint list |
| M20 | Complaint resolution | Assign a complaint, add an internal note, and resolve it | New assignment/status/note are saved; open count decreases |
| M21 | QR labels | Print one shipment label, then use Print all QR labels | Each printed QR opens the tracking page for the matching reference |
| M22 | Report print | Open Print / Save PDF as owner | Browser print dialog opens with only the operations report |
| M23 | Charts and report | Click activity points and status segments; print report | Point details appear; status segment filters; report print view opens |
| M24 | Responsive layout | View dashboard and public page at desktop, tablet, and phone widths | Shipment rows stack as readable cards on phones, full addresses remain visible, and other wide tables can scroll horizontally |
| M25 | Persistence | Stop and restart the server | Owner password and saved records remain available |
| M26 | Role boundaries | Request owner-only route as employee or logged-out user | Server rejects the request |
