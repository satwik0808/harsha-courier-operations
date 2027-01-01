# Viva Questions and Short Answers

1. **What is the aim of this project?**  
   To demonstrate branch-level shipment management, staff assignment, tracking, and delivery analytics.

2. **Who are the users?**  
   Owner, delivery employee, and customer, each with different access.

3. **Which technologies are used?**  
   HTML and CSS build the pages; browser JavaScript handles interactions and SVG charts. The local API is written in Python and stores data in SQLite. The deployed API is a JavaScript Netlify Function and stores data in Netlify Database (PostgreSQL). Node.js/npm and Netlify CLI build and deploy the site. The `qrcode` package creates QR labels.

4. **Why are two databases used?**  
   SQLite keeps the local version simple and file-based. PostgreSQL is used by the Netlify version so the owner and employees can share records across devices. The two databases are separate.

5. **What is an API?**  
   An interface that lets the browser exchange structured data with the server; this project uses JSON endpoints.

6. **Did you build an API?**  
   Yes. I implemented JSON API endpoints in Python for local use and in a JavaScript Netlify Function for the deployed version. They handle sign-in, shipments, employees, status updates, complaints, and analytics.

7. **How is the owner password stored?**  
   As a salted PBKDF2-HMAC SHA-256 hash, not as readable text.

8. **How are employees restricted?**  
   The server associates the login session with an employee ID and filters shipment reads and updates to assigned parcels.

9. **What is a shipment event?**  
   A timestamped record describing a booking, status update, employee assignment, or destination change.

10. **Why keep event history separately from the shipment row?**  
   A shipment has one current status but can have many historical updates.

11. **What does a foreign key do?**  
    It links records in related tables and helps preserve referential integrity.

12. **How does a customer track a parcel?**  
    The public page requests route/status data by tracking ID and displays the returned timeline.

13. **What information is kept private on the tracking page?**  
    Sender and recipient contact details are excluded from the public tracking response.

14. **What is the purpose of the QR label?**  
    It encodes a link that opens the public tracking page with the shipment reference.

15. **What happens when delivery fails?**  
    The app asks for a reason, increments the attempt count, updates the current state, and records a history event.

16. **What is RTO?**  
    Returned to origin: the parcel is returned to the sending branch/origin.

17. **How are customer complaints handled?**  
    A customer submits a request against a valid tracking number; the owner assigns and resolves it in the dashboard.

18. **How are the charts made?**  
    Browser JavaScript groups the saved shipment records by date and status, then draws SVG paths and segments. Clicking a date shows that day's totals; clicking a status segment filters the shipment list.

19. **How can the owner keep a copy of the operations report?**  
    The report can be printed or saved as a PDF from the browser print dialog.

20. **How is the app deployed?**  
    Netlify publishes the static HTML/CSS/JavaScript site, routes `/api/*` requests to a JavaScript Function, and stores shared records in PostgreSQL through Netlify Database. `npm run build` prepares `dist/`; Netlify CLI publishes it.

21. **What are the prototype's limitations?**  
    It has no DTDC live carrier API, GPS, payment, or automatic SMS/email. Employee notifications are stored in the app and shown in the owner's dashboard; they are not phone push notifications.

22. **What could be added next?**  
    Live carrier integration, location tracking, notifications, backup automation, and multi-branch support.

23. **What is input validation?**  
    Checking values and required fields before saving to prevent incomplete or invalid records.

24. **What is the difference between authentication and authorization?**  
    Authentication confirms identity; authorization decides which actions that user may perform.

25. **What is the purpose of a database migration?**  
    It updates the schema while retaining existing saved records.

26. **How would you protect a production version?**  
    Use HTTPS, managed secrets, stronger session controls, backups, access monitoring, and secure deployment.
