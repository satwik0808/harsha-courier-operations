const $ = (selector) => document.querySelector(selector);
let currentTracking = "";
let stream = null;
let scanning = false;

function html(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function showError(message = "") {
  $("#trackError").textContent = message;
}

async function track(value) {
  const tracking = value.trim().toUpperCase();
  if (!tracking) return;
  showError();
  $("#trackingId").value = tracking;
  $("#trackingResult").hidden = true;
  $("#complaintPanel").hidden = true;
  try {
    const data = await api("/api/public/track/" + encodeURIComponent(tracking));
    currentTracking = tracking;
    const shipment = data.shipment;
    const destination = shipment.destination + (shipment.destination_pincode ? " · " + shipment.destination_pincode : "");
    const events = data.events.length
      ? data.events.map((event) => '<article class="public-event"><i></i><div><strong>' + html(event.event_type) + " · " + html(event.status) + '</strong><p>' + html(event.details || "Shipment update recorded.") + '</p><small>' + html(new Date(event.occurred_at).toLocaleString()) + '</small></div></article>').join("")
      : "<p>No updates have been recorded.</p>";
    $("#trackingResult").innerHTML = '<div class="result-top"><div><span class="eyebrow">TRACKING REFERENCE</span><h2>' + html(shipment.tracking_id) + "</h2><p>" + html(shipment.direction) + " · " + html(shipment.service) + ' service</p></div><span class="status-pill">' + html(shipment.status) + '</span></div><div class="result-meta"><article><small>Origin</small><strong>' + html(shipment.origin) + '</strong></article><article><small>Destination</small><strong>' + html(destination) + '</strong></article></div><h3 class="history-title">Shipment updates</h3><div class="public-timeline">' + events + '</div>';
    $("#trackingResult").hidden = false;
    $("#complaintPanel").hidden = false;
  } catch (error) {
    showError(error.message);
  }
}

$("#trackForm").addEventListener("submit", (event) => {
  event.preventDefault();
  track($("#trackingId").value);
});

$("#complaintForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  data.trackingId = currentTracking;
  $("#complaintError").textContent = "";
  try {
    await api("/api/public/complaints", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    const notice = document.createElement("p");
    notice.className = "complaint-confirmation";
    notice.textContent = "Your request has been sent to the branch team.";
    form.prepend(notice);
    setTimeout(() => notice.remove(), 6000);
  } catch (error) {
    $("#complaintError").textContent = error.message;
  }
});

async function stopScan() {
  scanning = false;
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  $("#scanVideo").hidden = true;
  $("#scanButton").textContent = "▦ Scan a QR label";
}

$("#scanButton").addEventListener("click", async () => {
  const video = $("#scanVideo");
  const help = $("#scanHelp");
  if (scanning) {
    await stopScan();
    help.hidden = true;
    return;
  }
  if (!("BarcodeDetector" in window)) {
    help.textContent = "QR scanning is not supported by this browser. Enter the tracking reference above.";
    help.hidden = false;
    return;
  }
  try {
    const detector = new BarcodeDetector({ formats: ["qr_code"] });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    scanning = true;
    $("#scanButton").textContent = "Stop camera";
    help.textContent = "Point your camera at the shipment QR label.";
    help.hidden = false;
    const scan = async () => {
      if (!scanning) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length) {
          await stopScan();
          let tracking = codes[0].rawValue;
          try { tracking = new URL(tracking, location.href).searchParams.get("tracking") || tracking; } catch { }
          track(tracking);
          return;
        }
      } catch { }
      requestAnimationFrame(scan);
    };
    scan();
  } catch {
    help.textContent = "Camera access was not available. Enter the tracking reference above.";
    help.hidden = false;
  }
});

window.addEventListener("pagehide", stopScan);
const initialTracking = new URLSearchParams(location.search).get("tracking");
if (initialTracking) track(initialTracking);
