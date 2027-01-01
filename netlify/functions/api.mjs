import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { getDatabase } from "@netlify/database";
import QRCode from "qrcode";

const statuses = ["Booked", "In transit", "Out for delivery", "Delivered", "Delivery failed", "Returned to origin", "Exception"];
const finalStatuses = new Set(["Delivered", "Returned to origin"]);
const validPhone = (value) => /^\d{10}$/.test(String(value || "").trim());
const db = getDatabase();
const pool = db.pool;
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "");
const reply = (body, status = 200, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
});
const fail = (message, status = 400) => reply({ error: message }, status);
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const routePath = (request) => {
  const url = new URL(request.url);
  return decodeURI(url.pathname.replace(/^\/\.netlify\/functions\/api/, "/api")).replace(/\/$/, "") || "/";
};
const readJson = async (request) => {
  try { return await request.json(); } catch { return {}; }
};
const passwordHash = (password) => {
  const salt = randomBytes(16);
  const digest = pbkdf2Sync(password, salt, 310000, 32, "sha256");
  return `pbkdf2_sha256$310000$${salt.toString("hex")}$${digest.toString("hex")}`;
};
const verifyPassword = (password, record = "") => {
  try {
    const [algorithm, roundsText, saltHex, expectedHex] = record.split("$");
    const rounds = Number(roundsText);
    if (algorithm !== "pbkdf2_sha256" || rounds < 100000 || rounds > 1000000 || password.length > 128) return false;
    const expected = Buffer.from(expectedHex, "hex");
    const actual = pbkdf2Sync(password, Buffer.from(saltHex, "hex"), rounds, expected.length, "sha256");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
};
const cookieToken = (request) => (request.headers.get("cookie") || "").split(";").map((v) => v.trim()).find((v) => v.startsWith("harsha_session="))?.slice("harsha_session=".length) || "";
async function sessionFor(request) {
  const token = cookieToken(request);
  if (!token) return null;
  const { rows } = await pool.query("SELECT s.role,s.username,s.employee_id FROM auth_sessions s LEFT JOIN employees e ON e.id=s.employee_id WHERE s.token_hash=$1 AND s.expires_at>$2 AND (s.role='owner' OR e.active=TRUE)", [hashToken(token), Date.now()]);
  if (!rows[0]) return null;
  return { role: rows[0].role, user: rows[0].username, employee_id: rows[0].employee_id == null ? null : Number(rows[0].employee_id) };
}
const sessionCookie = (request, token, maxAge) => `harsha_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;
async function startSession(request, role = "owner", username = "Branch Owner", employeeId = null) {
  const token = randomBytes(32).toString("base64url");
  const expires = Date.now() + 12 * 60 * 60 * 1000;
  await pool.query("DELETE FROM auth_sessions WHERE expires_at <= $1", [Date.now()]);
  await pool.query("INSERT INTO auth_sessions(token_hash,role,username,employee_id,expires_at) VALUES($1,$2,$3,$4,$5)", [hashToken(token), role, username, employeeId, expires]);
  return reply({ authenticated: true, role, user: username, employeeId }, 200, { "set-cookie": sessionCookie(request, token, 12 * 60 * 60) });
}
const clearSession = async (request) => {
  const token = cookieToken(request);
  if (token) await pool.query("DELETE FROM auth_sessions WHERE token_hash=$1", [hashToken(token)]);
  return reply({ authenticated: false }, 200, { "set-cookie": sessionCookie(request, "", 0) });
};
async function requireSession(request, role = null) {
  const session = await sessionFor(request);
  if (!session) return { error: fail("Sign in to continue.", 401) };
  if (role && session.role !== role) return { error: fail("This action is only available to the owner.", 403) };
  return { session };
}
const getMeta = async (key, fallback = "") => (await pool.query("SELECT value FROM app_meta WHERE key=$1", [key])).rows[0]?.value ?? fallback;
const setMeta = async (key, value) => pool.query("INSERT INTO app_meta(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [key, value]);
const addEvent = async (tracking, status, type, details = "", employeeId = null, occurredAt = now()) => pool.query(
  "INSERT INTO shipment_events(tracking_id,status,event_type,details,employee_id,occurred_at) VALUES($1,$2,$3,$4,$5,$6)", [tracking, status, type, details, employeeId, occurredAt]);
const addNotification = async (kind, title, message, employeeId = null) => pool.query(
  "INSERT INTO owner_notifications(kind,title,message,employee_id,created_at) VALUES($1,$2,$3,$4,$5)", [kind, title, message, employeeId, now()]);
const shipmentSelect = `SELECT s.*,e.name AS assigned_employee,e.employee_code AS assigned_employee_code
  FROM shipments s LEFT JOIN employees e ON e.id=s.assigned_employee_id`;
function serialize(row, employeeView = false) {
  const item = { ...row };
  if (employeeView) { delete item.sender; delete item.sender_phone; delete item.amount; }
  item.date = new Date(item.created_at).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  return item;
}
function validateShipment(data) {
  const required = ["sender", "senderPhone", "recipient", "recipientPhone", "originAddress", "destination", "destinationAddress", "weight", "service", "amount"];
  if (required.some((key) => !String(data[key] ?? "").trim())) return { error: "Complete all required shipment fields." };
  if (!validPhone(data.senderPhone) || !validPhone(data.recipientPhone)) return { error: "Sender and recipient phone numbers must each contain exactly 10 digits." };
  const weight = Number(data.weight), amount = Number(data.amount);
  if (!Number.isFinite(weight) || !Number.isFinite(amount) || weight <= 0 || amount < 0) return { error: "Weight must be positive and charge cannot be negative." };
  const direction = String(data.direction || "Outgoing");
  if (!["Incoming", "Outgoing"].includes(direction)) return { error: "Choose Incoming or Outgoing for the shipment direction." };
  const rawId = data.assignedEmployeeId;
  const employeeId = rawId ? Number(rawId) : null;
  if (rawId && (!Number.isInteger(employeeId) || employeeId < 1)) return { error: "Choose a valid delivery employee." };
  return { value: {
    sender: String(data.sender).trim(), sender_phone: String(data.senderPhone).trim(),
    recipient: String(data.recipient).trim(), recipient_phone: String(data.recipientPhone).trim(),
    origin: String(data.origin || "").trim().slice(0, 80), origin_address: String(data.originAddress || "").trim().slice(0, 500), destination: String(data.destination).trim(),
    destination_address: String(data.destinationAddress).trim().slice(0, 500),
    destination_pincode: String(data.destinationPincode || "").trim().slice(0, 12), weight,
    service: String(data.service).trim(), amount, direction, assigned_employee_id: employeeId,
    delivery_note: String(data.deliveryNote || "").trim().slice(0, 500),
  } };
}

async function handleGet(request, path, url) {
  if (path === "/api/auth/status") {
    const configured = Boolean(await getMeta("owner_password"));
    const session = await sessionFor(request);
    return reply({ setupRequired: !configured, authenticated: configured && Boolean(session), user: session });
  }
  if (path.startsWith("/api/public/track/")) {
    const tracking = decodeURIComponent(path.slice("/api/public/track/".length)).trim();
    const row = (await pool.query("SELECT tracking_id,direction,origin,destination,destination_pincode,service,status,created_at,updated_at,delivery_attempts FROM shipments WHERE tracking_id=$1", [tracking])).rows[0];
    if (!row) return fail("No shipment was found for that tracking ID.", 404);
    const events = (await pool.query("SELECT status,event_type,details,occurred_at FROM shipment_events WHERE tracking_id=$1 AND event_type <> 'Employee assignment' ORDER BY occurred_at,id", [tracking])).rows;
    return reply({ shipment: row, events });
  }
  const auth = await requireSession(request);
  if (auth.error) return auth.error;
  const { session } = auth;
  if (path === "/api/branch") return reply({ city: await getMeta("branch_city", "Bengaluru"), name: await getMeta("branch_name", "Franchise Branch") });
  if (path === "/api/employees") {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    return reply((await pool.query("SELECT id,employee_code,name,phone,email,active,created_at FROM employees ORDER BY active DESC,name")).rows);
  }
  if (path === "/api/complaints") {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    return reply((await pool.query(`SELECT c.*,e.name AS assigned_employee FROM complaints c LEFT JOIN employees e ON e.id=c.assigned_employee_id ORDER BY c.created_at DESC`)).rows);
  }
  if (path === "/api/notifications") {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    const items = (await pool.query("SELECT id,kind,title,message,employee_id,created_at,read_at FROM owner_notifications ORDER BY created_at DESC,id DESC LIMIT 100")).rows;
    const unread = Number((await pool.query("SELECT COUNT(*)::int AS n FROM owner_notifications WHERE read_at='' ")).rows[0].n);
    return reply({ items, unread });
  }
  if (path === "/api/analytics") {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    const [destinations, employees, issues, recent, revenue, total, rto, complaints] = await Promise.all([
      pool.query("SELECT destination,destination_pincode AS pincode,COUNT(*)::int AS shipments,COALESCE(SUM(amount),0) AS revenue FROM shipments GROUP BY destination,destination_pincode ORDER BY shipments DESC LIMIT 8"),
      pool.query(`SELECT e.id,e.employee_code,e.name,COUNT(s.id)::int AS assigned,COUNT(*) FILTER (WHERE s.status='Delivered')::int AS delivered,COUNT(*) FILTER (WHERE s.status='Delivery failed')::int AS failed,COUNT(*) FILTER (WHERE s.status IN ('Booked','In transit','Out for delivery','Exception'))::int AS open FROM employees e LEFT JOIN shipments s ON s.assigned_employee_id=e.id GROUP BY e.id ORDER BY delivered DESC,assigned DESC,e.name`),
      pool.query("SELECT * FROM shipments WHERE status IN ('Delivery failed','Exception') ORDER BY updated_at DESC"),
      pool.query("SELECT COUNT(*)::int AS n FROM shipments WHERE created_at::date >= CURRENT_DATE - 13"),
      pool.query("SELECT COALESCE(SUM(amount),0) AS n FROM shipments WHERE created_at::date >= CURRENT_DATE - 29"),
      pool.query("SELECT COUNT(*)::int AS n FROM shipments"),
      pool.query("SELECT COUNT(*)::int AS n FROM shipments WHERE status='Returned to origin'"),
      pool.query("SELECT COUNT(*)::int AS n FROM complaints WHERE status <> 'Resolved'"),
    ]);
    const recentCount = Number(recent.rows[0].n), totalCount = Number(total.rows[0].n);
    return reply({ destinations: destinations.rows, employees: employees.rows.map((r) => ({ ...r, success: r.assigned ? Math.round(r.delivered / r.assigned * 1000) / 10 : 0 })),
      deliveryIssues: issues.rows.map((r) => serialize(r)), forecastNextWeek: Math.round(recentCount / 14 * 7), recent14DayShipments: recentCount,
      last30DayRevenue: Math.round(Number(revenue.rows[0].n) * 100) / 100, rtoRate: totalCount ? Math.round(Number(rto.rows[0].n) / totalCount * 1000) / 10 : 0,
      openComplaints: Number(complaints.rows[0].n) });
  }
  const eventMatch = path.match(/^\/api\/shipments\/([^/]+)\/events$/);
  if (eventMatch) {
    const tracking = decodeURIComponent(eventMatch[1]);
    const shipment = (await pool.query("SELECT assigned_employee_id FROM shipments WHERE tracking_id=$1", [tracking])).rows[0];
    if (!shipment) return fail("Shipment not found.", 404);
    if (session.role === "employee" && Number(shipment.assigned_employee_id) !== session.employee_id) return fail("You can only view the history of shipments assigned to you.", 403);
    return reply((await pool.query("SELECT e.*,u.name AS employee_name FROM shipment_events e LEFT JOIN employees u ON u.id=e.employee_id WHERE e.tracking_id=$1 ORDER BY e.occurred_at,e.id", [tracking])).rows);
  }
  const qrMatch = path.match(/^\/api\/shipments\/([^/]+)\/qr\.svg$/);
  if (qrMatch) {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    const tracking = decodeURIComponent(qrMatch[1]);
    if (!(await pool.query("SELECT 1 FROM shipments WHERE tracking_id=$1", [tracking])).rows.length) return fail("Shipment not found.", 404);
    const svg = await QRCode.toString(new URL(`/track.html?tracking=${encodeURIComponent(tracking)}`, url.origin).href, { type: "svg", margin: 2 });
    return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "no-store" } });
  }
  if (path === "/api/shipments") {
    const clauses = [], args = [];
    if (session.role === "employee") { args.push(session.employee_id); clauses.push(`s.assigned_employee_id=$${args.length}`); }
    const status = url.searchParams.get("status") || "";
    if (statuses.includes(status)) { args.push(status); clauses.push(`s.status=$${args.length}`); }
    const search = (url.searchParams.get("q") || "").trim();
    if (search) { args.push(`%${search}%`); const p = `$${args.length}`; clauses.push(`(s.tracking_id ILIKE ${p} OR s.sender ILIKE ${p} OR s.recipient ILIKE ${p} OR s.destination ILIKE ${p} OR s.destination_pincode ILIKE ${p})`); }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = (await pool.query(`${shipmentSelect}${where} ORDER BY s.created_at DESC,s.id DESC`, args)).rows;
    return reply(rows.map((row) => serialize(row, session.role === "employee")));
  }
  if (path === "/api/summary") {
    const where = session.role === "employee" ? " WHERE assigned_employee_id=$1" : "";
    const args = session.role === "employee" ? [session.employee_id] : [];
    const [count, groups, revenue, directions, activity] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS n FROM shipments${where}`, args),
      pool.query(`SELECT status,COUNT(*)::int AS n FROM shipments${where} GROUP BY status`, args),
      pool.query(`SELECT COALESCE(SUM(amount),0) AS n FROM shipments${where}`, args),
      pool.query(`SELECT direction,COUNT(*)::int AS n FROM shipments${where} GROUP BY direction`, args),
      pool.query(`SELECT substring(created_at,1,10) AS day,COUNT(*)::int AS shipments,COUNT(*) FILTER (WHERE status='Delivered')::int AS delivered FROM shipments${where} GROUP BY day ORDER BY day`, args),
    ]);
    const grouped = Object.fromEntries(groups.rows.map((row) => [row.status, row.n]));
    const dirs = Object.fromEntries(directions.rows.map((row) => [row.direction, row.n]));
    const total = count.rows[0].n, delivered = grouped.Delivered || 0;
    const result = { total, incoming: dirs.Incoming || 0, outgoing: dirs.Outgoing || 0, booked: grouped.Booked || 0, transit: grouped["In transit"] || 0,
      outForDelivery: grouped["Out for delivery"] || 0, delivered, failed: grouped["Delivery failed"] || 0, rto: grouped["Returned to origin"] || 0,
      exception: grouped.Exception || 0, success: total ? Math.round(delivered / total * 1000) / 10 : 0,
      activity: Object.fromEntries(activity.rows.map((r) => [r.day, { shipments: r.shipments, delivered: r.delivered }])) };
    if (session.role === "owner") result.revenue = Math.round(Number(revenue.rows[0].n) * 100) / 100;
    return reply(result);
  }
  return fail("Endpoint not found", 404);
}

async function handlePost(request, path) {
  const data = await readJson(request);
  if (path === "/api/public/complaints") {
    const tracking = String(data.trackingId || "").trim().toUpperCase();
    const name = String(data.customerName || "").trim(), contact = String(data.contact || "").trim();
    const category = String(data.category || "").trim(), message = String(data.message || "").trim();
    if (![tracking, name, contact, category, message].every(Boolean) || message.length > 1200) return fail("Complete each complaint field. The message must be under 1,200 characters.");
    if (!contact.includes("@") && !validPhone(contact)) return fail("Enter a 10-digit phone number or an email address.");
    if (!(await pool.query("SELECT 1 FROM shipments WHERE tracking_id=$1", [tracking])).rows.length) return fail("Enter a valid shipment tracking ID first.", 404);
    const created = now();
    const row = (await pool.query("INSERT INTO complaints(tracking_id,customer_name,contact,category,message,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$6) RETURNING id,status", [tracking, name, contact, category, message, created])).rows[0];
    return reply(row, 201);
  }
  if (path === "/api/auth/employee/activate") {
    const username = String(data.username || "").trim(), temporary = String(data.temporaryPassword || ""), password = String(data.newPassword || "");
    if (!username || !temporary) return fail("Enter your employee ID or email and temporary password.");
    if (password.length < 8 || password.length > 128) return fail("Choose a personal password between 8 and 128 characters.");
    if (password !== String(data.confirmPassword || "")) return fail("The new passwords do not match.");
    const employee = (await pool.query("SELECT * FROM employees WHERE active=TRUE AND (employee_code=$1 OR lower(email)=lower($1))", [username])).rows[0];
    if (!employee || !verifyPassword(temporary, employee.password_hash)) return fail("Employee ID or temporary password is not correct.", 401);
    if (!employee.must_change_password) return fail("This account is already activated. Use Employee sign in.", 409);
    await pool.query("UPDATE employees SET password_hash=$1,must_change_password=FALSE WHERE id=$2", [passwordHash(password), employee.id]);
    await addNotification("employee-activated", "Employee account activated", `${employee.name} (${employee.employee_code}) activated their account and signed in.`, Number(employee.id));
    return startSession(request, "employee", employee.name, Number(employee.id));
  }
  if (path === "/api/auth/setup") {
    const password = String(data.password || "");
    if (password.length < 8 || password.length > 128) return fail("Choose a password between 8 and 128 characters.");
    const inserted = await pool.query("INSERT INTO app_meta(key,value) VALUES('owner_password',$1) ON CONFLICT(key) DO NOTHING RETURNING key", [passwordHash(password)]);
    if (!inserted.rows.length) return fail("The owner password is already set. Sign in instead.", 409);
    return startSession(request);
  }
  if (path === "/api/auth/login") {
    const username = String(data.username || "").trim(), password = String(data.password || "");
    if (username) {
      const employee = (await pool.query("SELECT * FROM employees WHERE active=TRUE AND (employee_code=$1 OR lower(email)=lower($1))", [username])).rows[0];
      if (!employee || !verifyPassword(password, employee.password_hash)) return fail("Employee ID or password is not correct.", 401);
      if (employee.must_change_password) return reply({ error: "This account needs one-time activation. Use the first-time activation option.", activationRequired: true }, 409);
      await addNotification("employee-login", "Employee signed in", `${employee.name} (${employee.employee_code}) signed in.`, Number(employee.id));
      return startSession(request, "employee", employee.name, Number(employee.id));
    }
    const record = await getMeta("owner_password");
    if (!record) return fail("Create the owner password first.", 409);
    if (!verifyPassword(password, record)) return fail("That password is not correct.", 401);
    return startSession(request);
  }
  if (path === "/api/auth/logout") return clearSession(request);
  if (path === "/api/auth/change-password") {
    const auth = await requireSession(request); if (auth.error) return auth.error;
    const { session } = auth, current = String(data.currentPassword || ""), next = String(data.newPassword || "");
    if (next.length < 8 || next.length > 128) return fail("Choose a new password between 8 and 128 characters.");
    const record = session.role === "employee"
      ? (await pool.query("SELECT password_hash FROM employees WHERE id=$1 AND active=TRUE", [session.employee_id])).rows[0]?.password_hash
      : await getMeta("owner_password");
    if (!verifyPassword(current, record || "")) return fail("The current password is not correct.", 401);
    if (session.role === "employee") await pool.query("UPDATE employees SET password_hash=$1,must_change_password=FALSE WHERE id=$2", [passwordHash(next), session.employee_id]);
    else await setMeta("owner_password", passwordHash(next));
    return reply({ changed: true });
  }

  const auth = await requireSession(request); if (auth.error) return auth.error;
  if (path === "/api/employees") {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    const name = String(data.name || "").trim(), phone = String(data.phone || "").trim(), email = String(data.email || "").trim(), password = String(data.password || "");
    if (!name || !validPhone(phone) || password.length < 8 || password.length > 128) return fail("Enter a name, a 10-digit phone number and a password of at least 8 characters.");
    try {
      const id = Number((await pool.query("SELECT nextval('employees_id_seq') AS id")).rows[0].id), code = `EMP-${String(id).padStart(4, "0")}`;
      const employee = (await pool.query("INSERT INTO employees(id,employee_code,name,phone,email,password_hash,created_at,must_change_password) VALUES($1,$2,$3,$4,$5,$6,$7,TRUE) RETURNING id,employee_code,name,phone,email,active,created_at", [id, code, name, phone, email, passwordHash(password), now()])).rows[0];
      await addNotification("employee-created", "Employee account created", `${employee.name} (${employee.employee_code}) was added. Share the temporary password with them securely.`, id);
      return reply(employee, 201);
    } catch (error) {
      if (error.code === "23505") return fail("That employee email or ID is already in use.", 409);
      throw error;
    }
  }
  if (path !== "/api/shipments") return fail("Endpoint not found", 404);
  const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
  const result = validateShipment(data); if (result.error) return fail(result.error);
  const item = result.value;
  if (item.assigned_employee_id && !(await pool.query("SELECT 1 FROM employees WHERE id=$1 AND active=TRUE", [item.assigned_employee_id])).rows.length) return fail("Choose an active delivery employee.");
  if (!item.origin) item.origin = await getMeta("branch_city", "Bengaluru");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const id = Number((await client.query("SELECT nextval('shipments_id_seq') AS id")).rows[0].id);
    const tracking = `HECX-${new Date().getFullYear()}-${String(id).padStart(5, "0")}`, created = now();
    const saved = (await client.query(`INSERT INTO shipments(id,tracking_id,sender,sender_phone,recipient,recipient_phone,origin,destination,destination_pincode,weight,service,amount,status,created_at,updated_at,direction,assigned_employee_id,delivery_note,origin_address,destination_address)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'Booked',$13,$13,$14,$15,$16,$17,$18) RETURNING *`, [id, tracking, item.sender, item.sender_phone, item.recipient, item.recipient_phone, item.origin, item.destination, item.destination_pincode, item.weight, item.service, item.amount, created, item.direction, item.assigned_employee_id, item.delivery_note, item.origin_address, item.destination_address])).rows[0];
    await client.query("INSERT INTO shipment_events(tracking_id,status,event_type,details,occurred_at) VALUES($1,'Booked','Shipment registered',$2,$3)", [tracking, `${item.direction} shipment booked from ${item.origin} to ${item.destination}.`, created]);
    await client.query("COMMIT");
    return reply(serialize(saved), 201);
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

async function handlePatch(request, path) {
  const auth = await requireSession(request); if (auth.error) return auth.error;
  const { session } = auth, data = await readJson(request);
  if (path === "/api/notifications/read") {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    await pool.query("UPDATE owner_notifications SET read_at=$1 WHERE read_at=''", [now()]);
    return reply({ updated: true });
  }
  const complaintMatch = path.match(/^\/api\/complaints\/(\d+)$/);
  if (complaintMatch) {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    const status = String(data.status || ""), raw = data.assignedEmployeeId;
    if (!["Open", "In review", "Resolved"].includes(status)) return fail("Choose Open, In review or Resolved.");
    const employeeId = raw ? Number(raw) : null;
    if (raw && (!Number.isInteger(employeeId) || employeeId < 1)) return fail("Choose a valid employee.");
    if (employeeId && !(await pool.query("SELECT 1 FROM employees WHERE id=$1 AND active=TRUE", [employeeId])).rows.length) return fail("Choose an active employee.");
    const updated = await pool.query("UPDATE complaints SET status=$1,assigned_employee_id=$2,internal_note=$3,updated_at=$4 WHERE id=$5", [status, employeeId, String(data.internalNote || "").trim().slice(0, 500), now(), complaintMatch[1]]);
    if (!updated.rowCount) return fail("Complaint not found.", 404);
    return reply({ updated: true });
  }
  const shipmentMatch = path.match(/^\/api\/shipments\/([^/]+)$/);
  if (!shipmentMatch) return fail("Endpoint not found", 404);
  const tracking = decodeURIComponent(shipmentMatch[1]);
  if (Object.hasOwn(data, "assignedEmployeeId")) {
    const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
    const employeeId = data.assignedEmployeeId ? Number(data.assignedEmployeeId) : null;
    if (data.assignedEmployeeId && (!Number.isInteger(employeeId) || employeeId < 1)) return fail("Choose a valid employee.");
    const old = (await pool.query("SELECT status,assigned_employee_id FROM shipments WHERE tracking_id=$1", [tracking])).rows[0];
    if (!old) return fail("Shipment not found.", 404);
    if (employeeId && employeeId !== Number(old.assigned_employee_id) && !(await pool.query("SELECT 1 FROM employees WHERE id=$1 AND active=TRUE", [employeeId])).rows.length) return fail("Choose an active delivery employee.");
    await pool.query("UPDATE shipments SET assigned_employee_id=$1,updated_at=$2 WHERE tracking_id=$3", [employeeId, now(), tracking]);
    const assignee = employeeId ? (await pool.query("SELECT employee_code,name FROM employees WHERE id=$1", [employeeId])).rows[0] : null;
    await addEvent(tracking, old.status, "Employee assignment", assignee ? `Assigned to ${assignee.employee_code} · ${assignee.name}.` : "Assignment removed.");
    const row = (await pool.query(`${shipmentSelect} WHERE s.tracking_id=$1`, [tracking])).rows[0];
    return reply(serialize(row));
  }
  if (!statuses.includes(data.status)) return fail("Choose a valid shipment status.");
  const note = String(data.note || "").trim().slice(0, 500);
  if (["Delivery failed", "Exception"].includes(data.status) && !note) return fail("Add a reason or note when recording a delivery failure or exception.");
  const old = (await pool.query("SELECT * FROM shipments WHERE tracking_id=$1", [tracking])).rows[0];
  if (!old) return fail("Shipment not found.", 404);
  if (session.role === "employee" && Number(old.assigned_employee_id) !== session.employee_id) return fail("You can only update shipments assigned to you.", 403);
  const updated = now(), deliveredAt = data.status === "Delivered" ? updated : (old.status === "Delivered" ? "" : old.delivered_at);
  const attempts = Number(old.delivery_attempts) + (data.status === "Delivery failed" ? 1 : 0);
  await pool.query("UPDATE shipments SET status=$1,updated_at=$2,delivered_at=$3,delivery_attempts=$4,delivery_note=$5 WHERE tracking_id=$6", [data.status, updated, deliveredAt, attempts, note || old.delivery_note, tracking]);
  if (data.status !== old.status || note) await addEvent(tracking, data.status, "Delivery update", note || `Status changed from ${old.status} to ${data.status}.`, session.employee_id);
  return reply(serialize((await pool.query("SELECT * FROM shipments WHERE tracking_id=$1", [tracking])).rows[0]));
}

async function handlePut(request, path) {
  const auth = await requireSession(request); if (auth.error) return auth.error;
  const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
  const data = await readJson(request);
  if (path === "/api/branch") {
    const city = String(data.city || "").trim(), name = String(data.name || "").trim();
    if (!city || !name || city.length > 60 || name.length > 60) return fail("Enter a city and branch name of 1 to 60 characters.");
    await setMeta("branch_city", city); await setMeta("branch_name", name);
    return reply({ city, name });
  }
  const employeeMatch = path.match(/^\/api\/employees\/([^/]+)$/);
  if (employeeMatch) {
    const code = decodeURIComponent(employeeMatch[1]), name = String(data.name || "").trim(), phone = String(data.phone || "").trim(), email = String(data.email || "").trim();
    const password = String(data.password || ""), active = data.active === undefined ? true : Boolean(data.active);
    if (!name || !validPhone(phone) || (password && (password.length < 8 || password.length > 128))) return fail("Enter a name, a 10-digit phone number and, if changing it, a password of 8 to 128 characters.");
    const row = password
      ? (await pool.query("UPDATE employees SET name=$1,phone=$2,email=$3,active=$4,password_hash=$5,must_change_password=TRUE WHERE employee_code=$6 RETURNING id,employee_code,name,phone,email,active,created_at", [name, phone, email, active, passwordHash(password), code])).rows[0]
      : (await pool.query("UPDATE employees SET name=$1,phone=$2,email=$3,active=$4 WHERE employee_code=$5 RETURNING id,employee_code,name,phone,email,active,created_at", [name, phone, email, active, code])).rows[0];
    if (!row) return fail("Employee not found.", 404);
    return reply(row);
  }
  const match = path.match(/^\/api\/shipments\/([^/]+)$/);
  if (!match) return fail("Endpoint not found", 404);
  const result = validateShipment(data); if (result.error) return fail(result.error);
  const item = result.value, tracking = decodeURIComponent(match[1]);
  const old = (await pool.query("SELECT * FROM shipments WHERE tracking_id=$1", [tracking])).rows[0];
  if (!old) return fail("Shipment not found.", 404);
  if (!item.origin) item.origin = await getMeta("branch_city", "Bengaluru");
  if (item.assigned_employee_id && item.assigned_employee_id !== Number(old.assigned_employee_id) && !(await pool.query("SELECT 1 FROM employees WHERE id=$1 AND active=TRUE", [item.assigned_employee_id])).rows.length) return fail("Choose an active delivery employee.");
  await pool.query(`UPDATE shipments SET sender=$1,sender_phone=$2,recipient=$3,recipient_phone=$4,origin=$5,destination=$6,destination_pincode=$7,weight=$8,service=$9,amount=$10,direction=$11,assigned_employee_id=$12,delivery_note=$13,updated_at=$14,origin_address=$16,destination_address=$17 WHERE tracking_id=$15`, [item.sender, item.sender_phone, item.recipient, item.recipient_phone, item.origin, item.destination, item.destination_pincode, item.weight, item.service, item.amount, item.direction, item.assigned_employee_id, item.delivery_note, now(), tracking, item.origin_address, item.destination_address]);
  if (Number(old.assigned_employee_id) !== item.assigned_employee_id) {
    const assignee = item.assigned_employee_id ? (await pool.query("SELECT employee_code,name FROM employees WHERE id=$1", [item.assigned_employee_id])).rows[0] : null;
    await addEvent(tracking, old.status, "Employee assignment", assignee ? `Assigned to ${assignee.employee_code} · ${assignee.name}.` : "Assignment removed.");
  }
  if (old.destination !== item.destination) await addEvent(tracking, old.status, "Destination updated", "The shipment destination was changed.");
  return reply(serialize((await pool.query(`${shipmentSelect} WHERE s.tracking_id=$1`, [tracking])).rows[0]));
}

async function handleDelete(request, path) {
  const owner = await requireSession(request, "owner"); if (owner.error) return owner.error;
  const match = path.match(/^\/api\/shipments\/([^/]+)$/);
  if (!match) return fail("Endpoint not found", 404);
  const tracking = decodeURIComponent(match[1]);
  const removed = await pool.query("DELETE FROM shipments WHERE tracking_id=$1", [tracking]);
  if (!removed.rowCount) return fail("Shipment not found.", 404);
  return reply({ deleted: tracking });
}

export default async (request) => {
  try {
    const path = routePath(request), url = new URL(request.url);
    if (request.method === "GET") return await handleGet(request, path, url);
    if (request.method === "POST") return await handlePost(request, path);
    if (request.method === "PATCH") return await handlePatch(request, path);
    if (request.method === "PUT") return await handlePut(request, path);
    if (request.method === "DELETE") return await handleDelete(request, path);
    return fail("Method not allowed", 405);
  } catch (error) {
    console.error("Harsha API error", error);
    return fail("The server could not complete this request. Check the Netlify function logs.", 500);
  }
};
