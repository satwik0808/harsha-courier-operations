"""Local demo API for Harsha Enterprise courier operations."""
from datetime import date, datetime, timedelta
import hashlib
import hmac
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse
import json
import re
import secrets
import sqlite3
import threading
import time

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
DATA_DIR.mkdir(exist_ok=True)
DB_PATH = DATA_DIR / "harsha_courier.db"
STATUSES = {"Booked", "In transit", "Out for delivery", "Delivered", "Delivery failed", "Returned to origin", "Exception"}
FINAL_STATUSES = {"Delivered", "Returned to origin"}
PASSWORD_ITERATIONS = 310_000
SESSION_TTL_SECONDS = 12 * 60 * 60
sessions = {}
sessions_lock = threading.Lock()


def password_hash(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)
    return f"pbkdf2_sha256${PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password, record):
    try:
        algorithm, iterations, salt_hex, expected_hex = record.split("$", 3)
        iterations = int(iterations)
        if algorithm != "pbkdf2_sha256" or not 100_000 <= iterations <= 1_000_000 or len(password) > 128:
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations)
        return hmac.compare_digest(actual.hex(), expected_hex)
    except (ValueError, TypeError):
        return False


def get_meta(db, key, default=""):
    row = db.execute("SELECT value FROM app_meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def set_meta(db, key, value):
    db.execute("INSERT INTO app_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))


def connect_db():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def create_shipments_table(db, table_name="shipments"):
    db.execute(f"""CREATE TABLE {table_name} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tracking_id TEXT UNIQUE NOT NULL,
        sender TEXT NOT NULL,
        sender_phone TEXT NOT NULL,
        recipient TEXT NOT NULL,
        recipient_phone TEXT NOT NULL,
        destination TEXT NOT NULL,
        weight REAL NOT NULL,
        service TEXT NOT NULL,
        amount REAL NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('Booked','In transit','Out for delivery','Delivered','Delivery failed','Returned to origin','Exception')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        direction TEXT NOT NULL DEFAULT 'Outgoing' CHECK(direction IN ('Incoming','Outgoing')),
        origin TEXT NOT NULL DEFAULT 'Bengaluru',
        origin_address TEXT NOT NULL DEFAULT '',
        destination_pincode TEXT NOT NULL DEFAULT '',
        destination_address TEXT NOT NULL DEFAULT '',
        assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
        delivery_attempts INTEGER NOT NULL DEFAULT 0,
        delivery_note TEXT NOT NULL DEFAULT '',
        delivered_at TEXT NOT NULL DEFAULT ''
    )""")


def initialize_db():
    with connect_db() as db:
        db.execute("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("INSERT OR IGNORE INTO app_meta(key,value) VALUES('branch_city','Bengaluru')")
        db.execute("INSERT OR IGNORE INTO app_meta(key,value) VALUES('branch_name','Franchise Branch')")
        db.execute("""CREATE TABLE IF NOT EXISTS employees (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_code TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            phone TEXT NOT NULL,
            email TEXT NOT NULL DEFAULT '',
            password_hash TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        )""")
        employee_columns = {row["name"] for row in db.execute("PRAGMA table_info(employees)")}
        if "must_change_password" not in employee_columns:
            db.execute("ALTER TABLE employees ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 1")
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_email ON employees(lower(email)) WHERE email!=''")
        db.execute("""CREATE TABLE IF NOT EXISTS owner_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            read_at TEXT NOT NULL DEFAULT ''
        )""")
        exists = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='shipments'").fetchone()
        if exists is None:
            create_shipments_table(db)
        else:
            columns = {row["name"] for row in db.execute("PRAGMA table_info(shipments)")}
            schema_sql = exists["sql"] or ""
            required = {"direction", "origin", "origin_address", "destination_pincode", "destination_address", "assigned_employee_id", "delivery_attempts", "delivery_note", "delivered_at"}
            if not required.issubset(columns) or "Returned to origin" not in schema_sql:
                db.execute("DROP TABLE IF EXISTS shipments_extended")
                create_shipments_table(db, "shipments_extended")
                old_columns = ["id", "tracking_id", "sender", "sender_phone", "recipient", "recipient_phone", "destination", "weight", "service", "amount", "status", "created_at", "updated_at"]
                new_columns = ["direction", "origin", "destination_pincode", "assigned_employee_id", "delivery_attempts", "delivery_note", "delivered_at"]
                defaults = {"direction": "'Outgoing'", "origin": "'Bengaluru'", "destination_pincode": "''", "assigned_employee_id": "NULL", "delivery_attempts": "0", "delivery_note": "''", "delivered_at": "''"}
                select_columns = [name if name in columns else defaults[name] for name in old_columns + new_columns]
                db.execute("INSERT INTO shipments_extended (" + ",".join(old_columns + new_columns) + ") SELECT " + ",".join(select_columns) + " FROM shipments")
                db.execute("DROP TABLE shipments")
                db.execute("ALTER TABLE shipments_extended RENAME TO shipments")
            columns = {row["name"] for row in db.execute("PRAGMA table_info(shipments)")}
            if "origin_address" not in columns:
                db.execute("ALTER TABLE shipments ADD COLUMN origin_address TEXT NOT NULL DEFAULT ''")
            if "destination_address" not in columns:
                db.execute("ALTER TABLE shipments ADD COLUMN destination_address TEXT NOT NULL DEFAULT ''")
        db.execute("""CREATE TABLE IF NOT EXISTS shipment_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tracking_id TEXT NOT NULL REFERENCES shipments(tracking_id) ON DELETE CASCADE,
            status TEXT NOT NULL,
            event_type TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
            occurred_at TEXT NOT NULL
        )""")
        db.execute("CREATE INDEX IF NOT EXISTS idx_events_tracking ON shipment_events(tracking_id, occurred_at)")
        db.execute("""CREATE TABLE IF NOT EXISTS complaints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tracking_id TEXT NOT NULL,
            customer_name TEXT NOT NULL,
            contact TEXT NOT NULL,
            category TEXT NOT NULL,
            message TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','In review','Resolved')),
            assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
            internal_note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )""")
        db.execute("CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status, created_at)")
        seeded = db.execute("SELECT value FROM app_meta WHERE key='demo_seeded'").fetchone()
        if seeded is None and db.execute("SELECT COUNT(*) FROM shipments").fetchone()[0] == 0:
            examples = [
                ("Priya Sharma", "9876501001", "Aarav Nair", "9876502001", "Mumbai, Maharashtra", 1.2, "Express", 245, "In transit", -1),
                ("Arjun Mehta", "9876501002", "Meera Kapoor", "9876502002", "New Delhi, Delhi", .8, "Standard", 180, "Delivered", 0),
                ("Kavya Reddy", "9876501003", "Ishaan Rao", "9876502003", "Hyderabad, Telangana", 2.5, "Air Cargo", 320, "Exception", -1),
                ("Rohan Desai", "9876501004", "Diya Shah", "9876502004", "Pune, Maharashtra", 1.0, "Express", 210, "In transit", -2),
                ("Ananya Iyer", "9876501005", "Neha Pillai", "9876502005", "Chennai, Tamil Nadu", .6, "Standard", 165, "Delivered", -2),
                ("Vikram Singh", "9876501006", "Kabir Joshi", "9876502006", "Jaipur, Rajasthan", 1.8, "Express", 290, "Delivered", -3),
            ]
            for index, row in enumerate(examples, start=1):
                created = datetime.combine(date.today() + timedelta(days=row[-1]), datetime.min.time()).isoformat(timespec="seconds")
                tracking = f"HECX-26-{index:05d}"
                db.execute("""INSERT INTO shipments
                    (tracking_id,sender,sender_phone,recipient,recipient_phone,destination,weight,service,amount,status,created_at,updated_at,direction,origin,destination_pincode)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (*((tracking,) + row[:-1]), created, created, "Outgoing", "Bengaluru", ""))
        db.execute("INSERT INTO shipment_events(tracking_id,status,event_type,details,occurred_at) SELECT s.tracking_id,s.status,'Imported record','History begins with the saved shipment record.',s.created_at FROM shipments s WHERE NOT EXISTS (SELECT 1 FROM shipment_events e WHERE e.tracking_id=s.tracking_id)")
        if seeded is None:
            db.execute("INSERT INTO app_meta(key,value) VALUES('demo_seeded','true')")


def serialize(row, employee_view=False):
    item = dict(row)
    item.pop("estimated_delivery_at", None)
    if employee_view:
        item.pop("sender", None)
        item.pop("sender_phone", None)
        item.pop("amount", None)
    item["date"] = datetime.fromisoformat(item["created_at"]).strftime("%b %d, %Y")
    return item


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {fmt % args}")

    def translate_path(self, path):
        candidate = Path(super().translate_path(path)).resolve()
        try:
            relative = candidate.relative_to(ROOT.resolve())
        except ValueError:
            return str(ROOT / "__not_found__")
        if relative.parts and relative.parts[0] == "data":
            return str(ROOT / "__not_found__")
        if candidate.suffix.lower() in {".db", ".sqlite", ".sqlite3"}:
            return str(ROOT / "__not_found__")
        return str(candidate)

    def send_json(self, payload, code=200, headers=None):
        raw = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        return json.loads(self.rfile.read(length) or b"{}")

    def password_record(self):
        with connect_db() as db:
            return get_meta(db, "owner_password")

    def session_token(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
            morsel = cookie.get("harsha_session")
        except Exception:
            morsel = None
        return morsel.value if morsel else ""

    def session_data(self):
        token = self.session_token()
        if not token:
            return None
        now = time.time()
        with sessions_lock:
            session = sessions.get(token)
            if session and session["expires"] > now:
                return {key: value for key, value in session.items() if key != "expires"}
            sessions.pop(token, None)
        return None

    def is_authenticated(self):
        return self.session_data() is not None

    def require_auth(self, role=None):
        session = self.session_data()
        if session and (role is None or session["role"] == role):
            return True
        if session:
            self.send_json({"error": "This action is only available to the owner."}, 403)
            return False
        self.send_json({"error": "Sign in to continue."}, 401,
                       {"Set-Cookie": "harsha_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"})
        return False

    def start_session(self, role="owner", user="Branch Owner", employee_id=None):
        token = secrets.token_urlsafe(32)
        now = time.time()
        with sessions_lock:
            for key, session in list(sessions.items()):
                if session["expires"] <= now:
                    sessions.pop(key, None)
            sessions[token] = {"expires": now + SESSION_TTL_SECONDS, "role": role, "user": user, "employee_id": employee_id}
        self.send_json({"authenticated": True, "role": role, "user": user, "employeeId": employee_id}, headers={
            "Set-Cookie": f"harsha_session={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_TTL_SECONDS}"
        })

    def clear_session(self):
        token = self.session_token()
        if token:
            with sessions_lock:
                sessions.pop(token, None)
        self.send_json({"authenticated": False}, headers={
            "Set-Cookie": "harsha_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"
        })

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/auth/status":
            configured = bool(self.password_record())
            session = self.session_data()
            return self.send_json({"setupRequired": not configured, "authenticated": configured and bool(session), "user": session})
        if parsed.path.startswith("/api/public/track/"):
            tracking = unquote(parsed.path.rsplit("/", 1)[-1]).strip()
            with connect_db() as db:
                row = db.execute("SELECT tracking_id,direction,origin,destination,destination_pincode,service,status,created_at,updated_at,delivery_attempts FROM shipments WHERE tracking_id=?", (tracking,)).fetchone()
                if not row:
                    return self.send_json({"error": "No shipment was found for that tracking ID."}, 404)
                events = db.execute("SELECT status,event_type,details,occurred_at FROM shipment_events WHERE tracking_id=? AND event_type!='Employee assignment' ORDER BY occurred_at,id", (tracking,)).fetchall()
            return self.send_json({"shipment": dict(row), "events": [dict(event) for event in events]})
        if parsed.path.startswith("/api/") and not self.require_auth():
            return
        if parsed.path == "/api/branch":
            with connect_db() as db:
                branch = {"city": get_meta(db, "branch_city", "Bengaluru"), "name": get_meta(db, "branch_name", "Franchise Branch")}
            return self.send_json(branch)
        if parsed.path == "/api/employees":
            if not self.require_auth("owner"):
                return
            with connect_db() as db:
                rows = db.execute("SELECT id,employee_code,name,phone,email,active,created_at FROM employees ORDER BY active DESC,name").fetchall()
            return self.send_json([dict(row) for row in rows])
        if parsed.path == "/api/complaints":
            if not self.require_auth("owner"):
                return
            with connect_db() as db:
                rows = db.execute("""SELECT c.*,e.name AS assigned_employee FROM complaints c
                    LEFT JOIN employees e ON e.id=c.assigned_employee_id ORDER BY c.created_at DESC""").fetchall()
            return self.send_json([dict(row) for row in rows])
        if parsed.path == "/api/notifications":
            if not self.require_auth("owner"):
                return
            with connect_db() as db:
                rows = db.execute("""SELECT id,kind,title,message,employee_id,created_at,read_at
                    FROM owner_notifications ORDER BY created_at DESC,id DESC LIMIT 100""").fetchall()
                unread = db.execute("SELECT COUNT(*) FROM owner_notifications WHERE read_at='' ").fetchone()[0]
            return self.send_json({"items": [dict(row) for row in rows], "unread": unread})
        if parsed.path == "/api/analytics":
            if not self.require_auth("owner"):
                return
            today = date.today()
            with connect_db() as db:
                by_destination = [dict(row) for row in db.execute("SELECT destination, destination_pincode AS pincode, COUNT(*) AS shipments, SUM(amount) AS revenue FROM shipments GROUP BY destination,destination_pincode ORDER BY shipments DESC LIMIT 8")]
                by_employee = [dict(row) for row in db.execute("""SELECT e.id,e.employee_code,e.name,
                    COALESCE(SUM(CASE WHEN s.tracking_id IS NOT NULL THEN 1 ELSE 0 END),0) AS assigned,
                    COALESCE(SUM(CASE WHEN s.status='Delivered' THEN 1 ELSE 0 END),0) AS delivered,
                    COALESCE(SUM(CASE WHEN s.status='Delivery failed' THEN 1 ELSE 0 END),0) AS failed,
                    COALESCE(SUM(CASE WHEN s.status IN ('Booked','In transit','Out for delivery','Exception') THEN 1 ELSE 0 END),0) AS open
                    FROM employees e LEFT JOIN shipments s ON s.assigned_employee_id=e.id
                    GROUP BY e.id ORDER BY delivered DESC,assigned DESC,e.name""")]
                rows = db.execute("SELECT * FROM shipments WHERE status IN ('Delivery failed','Exception') ORDER BY updated_at DESC").fetchall()
                recent = db.execute("SELECT COUNT(*) FROM shipments WHERE date(created_at)>=date(?)", ((today - timedelta(days=14)).isoformat(),)).fetchone()[0]
                revenue = db.execute("SELECT COALESCE(SUM(amount),0) FROM shipments WHERE date(created_at)>=date(?)", ((today - timedelta(days=30)).isoformat(),)).fetchone()[0]
                total = db.execute("SELECT COUNT(*) FROM shipments").fetchone()[0]
                rto = db.execute("SELECT COUNT(*) FROM shipments WHERE status='Returned to origin'").fetchone()[0]
                complaints = db.execute("SELECT COUNT(*) FROM complaints WHERE status!='Resolved'").fetchone()[0]
            delivery_issues = [serialize(row) for row in rows]
            forecast = round(recent / 14 * 7)
            for row in by_employee:
                row["success"] = round(row["delivered"] / row["assigned"] * 100, 1) if row["assigned"] else 0
            return self.send_json({"destinations": by_destination, "employees": by_employee, "deliveryIssues": delivery_issues,
                "forecastNextWeek": forecast, "recent14DayShipments": recent, "last30DayRevenue": round(revenue, 2),
                "rtoRate": round(rto / total * 100, 1) if total else 0, "openComplaints": complaints})
        if parsed.path.startswith("/api/shipments/") and parsed.path.endswith("/events"):
            parts = parsed.path.strip("/").split("/")
            if len(parts) != 4:
                return self.send_json({"error": "Endpoint not found."}, 404)
            tracking = unquote(parts[2])
            session = self.session_data()
            with connect_db() as db:
                shipment = db.execute("SELECT assigned_employee_id FROM shipments WHERE tracking_id=?", (tracking,)).fetchone()
                if not shipment:
                    return self.send_json({"error": "Shipment not found."}, 404)
                if session["role"] == "employee" and (
                    not session.get("employee_id") or shipment["assigned_employee_id"] != session["employee_id"]
                ):
                    return self.send_json({"error": "You can only view the history of shipments assigned to you."}, 403)
                events = db.execute("SELECT e.*,u.name AS employee_name FROM shipment_events e LEFT JOIN employees u ON u.id=e.employee_id WHERE e.tracking_id=? ORDER BY e.occurred_at,e.id", (tracking,)).fetchall()
            return self.send_json([dict(event) for event in events])
        if parsed.path.startswith("/api/shipments/") and parsed.path.endswith("/qr.svg"):
            if not self.require_auth("owner"):
                return
            tracking = unquote(parsed.path.split("/")[-2])
            with connect_db() as db:
                found = db.execute("SELECT tracking_id FROM shipments WHERE tracking_id=?", (tracking,)).fetchone()
            if not found:
                return self.send_json({"error": "Shipment not found."}, 404)
            try:
                import qrcode
                from qrcode.image.svg import SvgPathImage
                qr = qrcode.make(f"http://127.0.0.1:5173/track.html?tracking={tracking}", image_factory=SvgPathImage, border=2)
                content = qr.to_string()
            except ImportError:
                return self.send_json({"error": "QR support is missing. Install requirements.txt and restart the server."}, 503)
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(content)
            return
        if parsed.path == "/api/shipments":
            params = parse_qs(parsed.query)
            status = params.get("status", [""])[0]
            query = params.get("q", [""])[0].strip()
            clauses, values = [], []
            session = self.session_data()
            if session["role"] == "employee":
                clauses.append("assigned_employee_id=?")
                values.append(session["employee_id"])
            if status in STATUSES:
                clauses.append("status = ?")
                values.append(status)
            if query:
                clauses.append("(tracking_id LIKE ? OR sender LIKE ? OR recipient LIKE ? OR destination LIKE ? OR destination_pincode LIKE ?)")
                values.extend([f"%{query}%"] * 5)
            where = " WHERE " + " AND ".join(clauses) if clauses else ""
            with connect_db() as db:
                rows = db.execute(f"""SELECT s.*,e.employee_code AS assigned_employee_code,e.name AS assigned_employee
                    FROM shipments s LEFT JOIN employees e ON e.id=s.assigned_employee_id{where}
                    ORDER BY s.created_at DESC,s.id DESC""", values).fetchall()
            return self.send_json([serialize(row, session["role"] == "employee") for row in rows])
        if parsed.path == "/api/summary":
            session = self.session_data()
            where = " WHERE assigned_employee_id=?" if session["role"] == "employee" else ""
            values = (session["employee_id"],) if where else ()
            with connect_db() as db:
                total = db.execute("SELECT COUNT(*) FROM shipments" + where, values).fetchone()[0]
                grouped = {r["status"]: r["n"] for r in db.execute("SELECT status,COUNT(*) AS n FROM shipments" + where + " GROUP BY status", values)}
                revenue = db.execute("SELECT COALESCE(SUM(amount),0) FROM shipments" + where, values).fetchone()[0]
                direction_counts = {r["direction"]: r["n"] for r in db.execute("SELECT direction,COUNT(*) AS n FROM shipments" + where + " GROUP BY direction", values)}
                activity = {}
                for r in db.execute("SELECT substr(created_at,1,10) day,COUNT(*) total,SUM(CASE WHEN status='Delivered' THEN 1 ELSE 0 END) delivered FROM shipments" + where + " GROUP BY day ORDER BY day", values):
                    activity[r["day"]] = {"shipments": r["total"], "delivered": r["delivered"]}
            delivered = grouped.get("Delivered", 0)
            result = {"total": total, "incoming": direction_counts.get("Incoming", 0), "outgoing": direction_counts.get("Outgoing", 0),
                "booked": grouped.get("Booked", 0), "transit": grouped.get("In transit", 0), "outForDelivery": grouped.get("Out for delivery", 0),
                "delivered": delivered, "failed": grouped.get("Delivery failed", 0), "rto": grouped.get("Returned to origin", 0),
                "exception": grouped.get("Exception", 0), "success": round(delivered / total * 100, 1) if total else 0,
                "activity": activity}
            if session["role"] == "owner":
                result["revenue"] = round(revenue, 2)
            return self.send_json(result)
        return super().do_GET()

    def add_event(self, db, tracking, status, event_type, details="", employee_id=None, occurred_at=None):
        db.execute("INSERT INTO shipment_events(tracking_id,status,event_type,details,employee_id,occurred_at) VALUES(?,?,?,?,?,?)",
                   (tracking, status, event_type, details, employee_id, occurred_at or datetime.now().isoformat(timespec="seconds")))

    def add_owner_notification(self, db, kind, title, message, employee_id=None):
        db.execute("INSERT INTO owner_notifications(kind,title,message,employee_id,created_at) VALUES(?,?,?,?,?)",
                   (kind, title, message, employee_id, datetime.now().isoformat(timespec="seconds")))

    def validate_shipment(self, data):
        required = ["sender", "senderPhone", "recipient", "recipientPhone", "originAddress", "destination", "destinationAddress", "weight", "service", "amount"]
        if any(not str(data.get(key, "")).strip() for key in required):
            return None, "Complete all required shipment fields."
        if not re.fullmatch(r"[0-9]{10}", str(data.get("senderPhone", "")).strip()) or not re.fullmatch(r"[0-9]{10}", str(data.get("recipientPhone", "")).strip()):
            return None, "Sender and recipient phone numbers must each contain exactly 10 digits."
        try:
            weight, amount = float(data["weight"]), float(data["amount"])
            if weight <= 0 or amount < 0:
                raise ValueError
        except (ValueError, TypeError):
            return None, "Weight must be positive and charge cannot be negative."
        direction = str(data.get("direction", "Outgoing"))
        if direction not in {"Incoming", "Outgoing"}:
            return None, "Choose Incoming or Outgoing for the shipment direction."
        employee_id = data.get("assignedEmployeeId")
        try:
            employee_id = int(employee_id) if employee_id else None
        except (ValueError, TypeError):
            return None, "Choose a valid delivery employee."
        cleaned = {"sender": str(data["sender"]).strip(), "sender_phone": str(data["senderPhone"]).strip(),
            "recipient": str(data["recipient"]).strip(), "recipient_phone": str(data["recipientPhone"]).strip(),
            "origin": str(data.get("origin", "")).strip()[:80], "origin_address": str(data.get("originAddress", "")).strip()[:500],
            "destination": str(data["destination"]).strip(), "destination_address": str(data["destinationAddress"]).strip()[:500],
            "destination_pincode": str(data.get("destinationPincode", "")).strip()[:12], "weight": weight,
            "service": str(data["service"]).strip(), "amount": amount, "direction": direction,
            "assigned_employee_id": employee_id,
            "delivery_note": str(data.get("deliveryNote", "")).strip()[:500]}
        return cleaned, ""

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/public/complaints":
            data = self.read_json()
            tracking = str(data.get("trackingId", "")).strip().upper()
            name, contact = str(data.get("customerName", "")).strip(), str(data.get("contact", "")).strip()
            category, message = str(data.get("category", "")).strip(), str(data.get("message", "")).strip()
            if not all([tracking, name, contact, category, message]) or len(message) > 1200:
                return self.send_json({"error": "Complete each complaint field. The message must be under 1,200 characters."}, 400)
            if "@" not in contact and not re.fullmatch(r"[0-9]{10}", contact):
                return self.send_json({"error": "Enter a 10-digit phone number or an email address."}, 400)
            now = datetime.now().isoformat(timespec="seconds")
            with connect_db() as db:
                if not db.execute("SELECT 1 FROM shipments WHERE tracking_id=?", (tracking,)).fetchone():
                    return self.send_json({"error": "Enter a valid shipment tracking ID first."}, 404)
                cur = db.execute("INSERT INTO complaints(tracking_id,customer_name,contact,category,message,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                                 (tracking, name, contact, category, message, now, now))
            return self.send_json({"id": cur.lastrowid, "status": "Open"}, 201)
        if path == "/api/auth/employee/activate":
            data = self.read_json()
            username = str(data.get("username", "")).strip()
            temporary_password = str(data.get("temporaryPassword", ""))
            new_password = str(data.get("newPassword", ""))
            confirm_password = str(data.get("confirmPassword", ""))
            if not username or not temporary_password:
                return self.send_json({"error": "Enter your employee ID or email and temporary password."}, 400)
            if len(new_password) < 8 or len(new_password) > 128:
                return self.send_json({"error": "Choose a personal password between 8 and 128 characters."}, 400)
            if new_password != confirm_password:
                return self.send_json({"error": "The new passwords do not match."}, 400)
            with connect_db() as db:
                employee = db.execute("SELECT * FROM employees WHERE active=1 AND (employee_code=? OR lower(email)=lower(?))", (username, username)).fetchone()
                if not employee or not verify_password(temporary_password, employee["password_hash"]):
                    return self.send_json({"error": "Employee ID or temporary password is not correct."}, 401)
                if not employee["must_change_password"]:
                    return self.send_json({"error": "This account is already activated. Use Employee sign in."}, 409)
                db.execute("UPDATE employees SET password_hash=?,must_change_password=0 WHERE id=?", (password_hash(new_password), employee["id"]))
                self.add_owner_notification(db, "employee-activated", "Employee account activated", f"{employee['name']} ({employee['employee_code']}) activated their account and signed in.", employee["id"])
            return self.start_session("employee", employee["name"], employee["id"])
        if path == "/api/auth/setup":
            data = self.read_json()
            password = str(data.get("password", ""))
            if len(password) < 8 or len(password) > 128:
                return self.send_json({"error": "Choose a password between 8 and 128 characters."}, 400)
            with connect_db() as db:
                db.execute("BEGIN IMMEDIATE")
                if get_meta(db, "owner_password"):
                    return self.send_json({"error": "The owner password is already set. Sign in instead."}, 409)
                set_meta(db, "owner_password", password_hash(password))
            return self.start_session()
        if path == "/api/auth/login":
            data = self.read_json()
            password = str(data.get("password", ""))
            username = str(data.get("username", "")).strip()
            if username:
                with connect_db() as db:
                    employee = db.execute("SELECT * FROM employees WHERE active=1 AND (employee_code=? OR lower(email)=lower(?))", (username, username)).fetchone()
                    if not employee or not verify_password(password, employee["password_hash"]):
                        return self.send_json({"error": "Employee ID or password is not correct."}, 401)
                    if employee["must_change_password"]:
                        return self.send_json({"error": "This account needs one-time activation. Use the first-time activation option.", "activationRequired": True}, 409)
                    self.add_owner_notification(db, "employee-login", "Employee signed in", f"{employee['name']} ({employee['employee_code']}) signed in.", employee["id"])
                return self.start_session("employee", employee["name"], employee["id"])
            record = self.password_record()
            if not record:
                return self.send_json({"error": "Create the owner password first."}, 409)
            if not verify_password(password, record):
                return self.send_json({"error": "That password is not correct."}, 401)
            return self.start_session()
        if path == "/api/auth/logout":
            return self.clear_session()
        if path == "/api/auth/change-password":
            if not self.require_auth():
                return
            data = self.read_json()
            current = str(data.get("currentPassword", ""))
            new_password = str(data.get("newPassword", ""))
            if len(new_password) < 8 or len(new_password) > 128:
                return self.send_json({"error": "Choose a new password between 8 and 128 characters."}, 400)
            session = self.session_data()
            with connect_db() as db:
                if session["role"] == "employee":
                    employee = db.execute("SELECT password_hash FROM employees WHERE id=? AND active=1", (session["employee_id"],)).fetchone()
                    record = employee["password_hash"] if employee else ""
                else:
                    record = get_meta(db, "owner_password")
                if not verify_password(current, record):
                    return self.send_json({"error": "The current password is not correct."}, 401)
                if session["role"] == "employee":
                    db.execute("UPDATE employees SET password_hash=?,must_change_password=0 WHERE id=?", (password_hash(new_password), session["employee_id"]))
                else:
                    set_meta(db, "owner_password", password_hash(new_password))
            return self.send_json({"changed": True})
        if path.startswith("/api/") and not self.require_auth():
            return
        if path == "/api/employees":
            if not self.require_auth("owner"):
                return
            data = self.read_json()
            name, phone, email = str(data.get("name", "")).strip(), str(data.get("phone", "")).strip(), str(data.get("email", "")).strip()
            password = str(data.get("password", ""))
            if not name or not re.fullmatch(r"[0-9]{10}", phone) or len(password) < 8 or len(password) > 128:
                return self.send_json({"error": "Enter a name, a 10-digit phone number and a password of at least 8 characters."}, 400)
            now = datetime.now().isoformat(timespec="seconds")
            with connect_db() as db:
                number = db.execute("SELECT COALESCE(MAX(id),0)+1 FROM employees").fetchone()[0]
                code = f"EMP-{number:04d}"
                try:
                    cur = db.execute("INSERT INTO employees(employee_code,name,phone,email,password_hash,created_at,must_change_password) VALUES(?,?,?,?,?,?,1)",
                                     (code, name, phone, email, password_hash(password), now))
                except sqlite3.IntegrityError:
                    return self.send_json({"error": "That employee email or ID is already in use."}, 409)
                employee = db.execute("SELECT id,employee_code,name,phone,email,active,created_at FROM employees WHERE id=?", (cur.lastrowid,)).fetchone()
                self.add_owner_notification(db, "employee-created", "Employee account created", f"{employee['name']} ({employee['employee_code']}) was added. Share the temporary password with them securely.", employee["id"])
            return self.send_json(dict(employee), 201)
        if path != "/api/shipments":
            return self.send_json({"error": "Endpoint not found"}, 404)
        if not self.require_auth("owner"):
            return
        data = self.read_json()
        cleaned, error = self.validate_shipment(data)
        if error:
            return self.send_json({"error": error}, 400)
        now = datetime.now().isoformat(timespec="seconds")
        with connect_db() as db:
            if cleaned["assigned_employee_id"] and not db.execute("SELECT 1 FROM employees WHERE id=? AND active=1", (cleaned["assigned_employee_id"],)).fetchone():
                return self.send_json({"error": "Choose an active delivery employee."}, 400)
            if not cleaned["origin"]:
                cleaned["origin"] = get_meta(db, "branch_city", "Bengaluru")
            sequence = db.execute("SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name='shipments'),0)+1").fetchone()[0]
            tracking = f"HECX-{date.today().year}-{sequence:05d}"
            db.execute("""INSERT INTO shipments
                (tracking_id,sender,sender_phone,recipient,recipient_phone,origin,destination,destination_pincode,weight,service,amount,status,created_at,updated_at,direction,assigned_employee_id,delivery_note,origin_address,destination_address)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,'Booked',?,?,?,?,?,?,?)""",
                (tracking, cleaned["sender"], cleaned["sender_phone"], cleaned["recipient"], cleaned["recipient_phone"], cleaned["origin"], cleaned["destination"], cleaned["destination_pincode"], cleaned["weight"], cleaned["service"], cleaned["amount"], now, now, cleaned["direction"], cleaned["assigned_employee_id"], cleaned["delivery_note"], cleaned["origin_address"], cleaned["destination_address"]))
            self.add_event(db, tracking, "Booked", "Shipment registered", f"{cleaned['direction']} shipment booked from {cleaned['origin']} to {cleaned['destination']}.")
            row = db.execute("SELECT * FROM shipments WHERE tracking_id=?", (tracking,)).fetchone()
        return self.send_json(serialize(row), 201)

    def do_PATCH(self):
        if not self.require_auth():
            return
        parts = urlparse(self.path).path.strip("/").split("/")
        if parts == ["api", "notifications", "read"]:
            if not self.require_auth("owner"):
                return
            with connect_db() as db:
                db.execute("UPDATE owner_notifications SET read_at=? WHERE read_at=''", (datetime.now().isoformat(timespec="seconds"),))
            return self.send_json({"updated": True})
        if len(parts) == 3 and parts[:2] == ["api", "complaints"]:
            if not self.require_auth("owner"):
                return
            data = self.read_json()
            status = str(data.get("status", ""))
            if status not in {"Open", "In review", "Resolved"}:
                return self.send_json({"error": "Choose Open, In review or Resolved."}, 400)
            employee_id = data.get("assignedEmployeeId")
            try:
                employee_id = int(employee_id) if employee_id else None
            except (ValueError, TypeError):
                return self.send_json({"error": "Choose a valid employee."}, 400)
            now = datetime.now().isoformat(timespec="seconds")
            with connect_db() as db:
                if employee_id and not db.execute("SELECT 1 FROM employees WHERE id=? AND active=1", (employee_id,)).fetchone():
                    return self.send_json({"error": "Choose an active employee."}, 400)
                cur = db.execute("UPDATE complaints SET status=?,assigned_employee_id=?,internal_note=?,updated_at=? WHERE id=?",
                    (status, employee_id, str(data.get("internalNote", "")).strip()[:500], now, parts[2]))
                if not cur.rowcount:
                    return self.send_json({"error": "Complaint not found."}, 404)
            return self.send_json({"updated": True})
        if len(parts) != 3 or parts[:2] != ["api", "shipments"]:
            return self.send_json({"error": "Endpoint not found"}, 404)
        data = self.read_json()
        if "assignedEmployeeId" in data:
            if not self.require_auth("owner"):
                return
            employee_id = data.get("assignedEmployeeId")
            try:
                employee_id = int(employee_id) if employee_id else None
            except (ValueError, TypeError):
                return self.send_json({"error": "Choose a valid employee."}, 400)
            tracking = unquote(parts[2])
            with connect_db() as db:
                old = db.execute("SELECT status,assigned_employee_id FROM shipments WHERE tracking_id=?", (tracking,)).fetchone()
                if not old:
                    return self.send_json({"error": "Shipment not found."}, 404)
                if employee_id and employee_id != old["assigned_employee_id"] and not db.execute("SELECT 1 FROM employees WHERE id=? AND active=1", (employee_id,)).fetchone():
                    return self.send_json({"error": "Choose an active delivery employee."}, 400)
                db.execute("UPDATE shipments SET assigned_employee_id=?,updated_at=? WHERE tracking_id=?", (employee_id, datetime.now().isoformat(timespec="seconds"), tracking))
                assignee = db.execute("SELECT employee_code,name FROM employees WHERE id=?", (employee_id,)).fetchone() if employee_id else None
                details = "Assignment removed." if not assignee else "Assigned to " + assignee["employee_code"] + " · " + assignee["name"] + "."
                self.add_event(db, tracking, old["status"], "Employee assignment", details)
                row = db.execute("SELECT s.*,e.name AS assigned_employee,e.employee_code AS assigned_employee_code FROM shipments s LEFT JOIN employees e ON e.id=s.assigned_employee_id WHERE s.tracking_id=?", (tracking,)).fetchone()
            return self.send_json(serialize(row))
        status = data.get("status")
        if status not in STATUSES:
            return self.send_json({"error": "Choose a valid shipment status."}, 400)
        session = self.session_data()
        note = str(data.get("note", "")).strip()[:500]
        if status in {"Delivery failed", "Exception"} and not note:
            return self.send_json({"error": "Add a reason or note when recording a delivery failure or exception."}, 400)
        with connect_db() as db:
            old = db.execute("SELECT * FROM shipments WHERE tracking_id=?", (unquote(parts[2]),)).fetchone()
            if not old:
                return self.send_json({"error": "Shipment not found."}, 404)
            if session["role"] == "employee" and (
                not session.get("employee_id") or old["assigned_employee_id"] != session["employee_id"]
            ):
                return self.send_json({"error": "You can only update shipments assigned to you."}, 403)
            now = datetime.now().isoformat(timespec="seconds")
            delivered_at = now if status == "Delivered" else ("" if old["status"] == "Delivered" else old["delivered_at"])
            attempts = old["delivery_attempts"] + (1 if status == "Delivery failed" else 0)
            db.execute("UPDATE shipments SET status=?,updated_at=?,delivered_at=?,delivery_attempts=?,delivery_note=? WHERE tracking_id=?",
                (status, now, delivered_at, attempts, note or old["delivery_note"], old["tracking_id"]))
            if status != old["status"] or note:
                details = note or f"Status changed from {old['status']} to {status}."
                self.add_event(db, old["tracking_id"], status, "Delivery update", details, session.get("employee_id"))
            row = db.execute("SELECT * FROM shipments WHERE tracking_id=?", (old["tracking_id"],)).fetchone()
        return self.send_json(serialize(row))

    def do_PUT(self):
        if not self.require_auth():
            return
        if urlparse(self.path).path == "/api/branch":
            if not self.require_auth("owner"):
                return
            data = self.read_json()
            city = str(data.get("city", "")).strip()
            name = str(data.get("name", "")).strip()
            if not city or not name or len(city) > 60 or len(name) > 60:
                return self.send_json({"error": "Enter a city and branch name of 1 to 60 characters."}, 400)
            with connect_db() as db:
                set_meta(db, "branch_city", city)
                set_meta(db, "branch_name", name)
            return self.send_json({"city": city, "name": name})
        parts = urlparse(self.path).path.strip("/").split("/")
        if len(parts) == 3 and parts[:2] == ["api", "employees"]:
            if not self.require_auth("owner"):
                return
            data = self.read_json()
            name, phone, email = str(data.get("name", "")).strip(), str(data.get("phone", "")).strip(), str(data.get("email", "")).strip()
            password = str(data.get("password", ""))
            active = 1 if bool(data.get("active", True)) else 0
            if not name or not re.fullmatch(r"[0-9]{10}", phone) or (password and not 8 <= len(password) <= 128):
                return self.send_json({"error": "Enter a name, a 10-digit phone number and, if changing it, a password of 8 to 128 characters."}, 400)
            with connect_db() as db:
                if password:
                    cur = db.execute("UPDATE employees SET name=?,phone=?,email=?,active=?,password_hash=?,must_change_password=1 WHERE employee_code=?",
                        (name, phone, email, active, password_hash(password), parts[2]))
                else:
                    cur = db.execute("UPDATE employees SET name=?,phone=?,email=?,active=? WHERE employee_code=?",
                        (name, phone, email, active, parts[2]))
                if not cur.rowcount:
                    return self.send_json({"error": "Employee not found."}, 404)
                employee = db.execute("SELECT id,employee_code,name,phone,email,active,created_at FROM employees WHERE employee_code=?", (parts[2],)).fetchone()
            return self.send_json(dict(employee))
        if len(parts) != 3 or parts[:2] != ["api", "shipments"]:
            return self.send_json({"error": "Endpoint not found"}, 404)
        if not self.require_auth("owner"):
            return
        data = self.read_json()
        cleaned, error = self.validate_shipment(data)
        if error:
            return self.send_json({"error": error}, 400)
        if not cleaned["origin"]:
            with connect_db() as db:
                cleaned["origin"] = get_meta(db, "branch_city", "Bengaluru")
        tracking = unquote(parts[2])
        now = datetime.now().isoformat(timespec="seconds")
        with connect_db() as db:
            old = db.execute("SELECT * FROM shipments WHERE tracking_id=?", (tracking,)).fetchone()
            if not old:
                return self.send_json({"error": "Shipment not found."}, 404)
            if cleaned["assigned_employee_id"] and cleaned["assigned_employee_id"] != old["assigned_employee_id"] and not db.execute("SELECT 1 FROM employees WHERE id=? AND active=1", (cleaned["assigned_employee_id"],)).fetchone():
                return self.send_json({"error": "Choose an active delivery employee."}, 400)
            db.execute("""UPDATE shipments SET sender=?,sender_phone=?,recipient=?,recipient_phone=?,origin=?,destination=?,destination_pincode=?,weight=?,service=?,amount=?,direction=?,assigned_employee_id=?,delivery_note=?,updated_at=?,origin_address=?,destination_address=? WHERE tracking_id=?""",
                (cleaned["sender"], cleaned["sender_phone"], cleaned["recipient"], cleaned["recipient_phone"], cleaned["origin"], cleaned["destination"], cleaned["destination_pincode"], cleaned["weight"], cleaned["service"], cleaned["amount"], cleaned["direction"], cleaned["assigned_employee_id"], cleaned["delivery_note"], now, cleaned["origin_address"], cleaned["destination_address"], tracking))
            if old["assigned_employee_id"] != cleaned["assigned_employee_id"]:
                assignee = db.execute("SELECT employee_code,name FROM employees WHERE id=?", (cleaned["assigned_employee_id"],)).fetchone() if cleaned["assigned_employee_id"] else None
                details = "Assignment removed." if not assignee else "Assigned to " + assignee["employee_code"] + " · " + assignee["name"] + "."
                self.add_event(db, tracking, old["status"], "Employee assignment", details)
            if old["destination"] != cleaned["destination"]:
                self.add_event(db, tracking, old["status"], "Destination updated", "The shipment destination was changed.")
            row = db.execute("SELECT s.*,e.employee_code AS assigned_employee_code,e.name AS assigned_employee FROM shipments s LEFT JOIN employees e ON e.id=s.assigned_employee_id WHERE s.tracking_id=?", (tracking,)).fetchone()
        return self.send_json(serialize(row))

    def do_DELETE(self):
        if not self.require_auth("owner"):
            return
        parts = urlparse(self.path).path.strip("/").split("/")
        if len(parts) != 3 or parts[:2] != ["api", "shipments"]:
            return self.send_json({"error": "Endpoint not found"}, 404)
        with connect_db() as db:
            cur = db.execute("DELETE FROM shipments WHERE tracking_id=?", (parts[2],))
        if not cur.rowcount:
            return self.send_json({"error": "Shipment not found."}, 404)
        return self.send_json({"deleted": parts[2]})


if __name__ == "__main__":
    initialize_db()
    server = ThreadingHTTPServer(("127.0.0.1", 5173), Handler)
    print("Harsha Enterprise Courier Dashboard running at http://127.0.0.1:5173")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        server.server_close()
