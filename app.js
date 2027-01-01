const PAGE_SIZE = 6;
const COLORS = { Delivered: "#765de9", "In transit": "#70adeb", "Out for delivery": "#4c92db", Exception: "#eab15a", Booked: "#54c79b", "Delivery failed": "#dc6d7b", "Returned to origin": "#9b6bb0", Pending: "#70adeb" };
let shipments = [];
let summary = null;
let activeFilter = "All";
let currentPage = 1;
let toastTimer;
let editingTracking = null;
let authSetupRequired = false;
let branchSettings = null;
let currentUser = {role:"owner",user:"Branch Owner"};
let employees = [];
let complaints = [];
let analytics = null;
let editingEmployeeCode = null;
let employeeAuthMode = "login";
let ownerNotifications = [];
let notificationPoll = null;
let dashboardPoll = null;
let dashboardRefreshInProgress = false;

const $ = (selector) => document.querySelector(selector);
const isLocalHost = () => ["localhost", "127.0.0.1", "::1"].includes(location.hostname);

async function api(path, options = {}) {
  const response = await fetch(`/api/${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const payload = await response.json();
  if (response.status === 401 && !path.startsWith("auth/") && !$("#appShell").hidden) showAuth(false);
  if (!response.ok) {
    const error = new Error(payload.error || "The request could not be completed.");
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function stopDashboardPolling() {
  clearInterval(notificationPoll);
  clearInterval(dashboardPoll);
  notificationPoll = null;
  dashboardPoll = null;
}

function bindPasswordConfirmation(form, passwordField, confirmationField, errorField, message) {
  const password = form.querySelector(passwordField);
  const confirmation = form.querySelector(confirmationField);
  const error = document.querySelector(errorField);
  if (!password || !confirmation || !error) return;
  const validate = () => {
    const mismatch = Boolean(password.value && confirmation.value && password.value !== confirmation.value);
    confirmation.setCustomValidity(mismatch ? message : "");
    confirmation.setAttribute("aria-invalid", mismatch ? "true" : "false");
    if (mismatch) error.textContent = message;
    else if (error.textContent === message) error.textContent = "";
    return !mismatch;
  };
  password.addEventListener("input", validate);
  confirmation.addEventListener("input", validate);
  form.addEventListener("reset", () => {
    queueMicrotask(() => {
      confirmation.setCustomValidity("");
      confirmation.setAttribute("aria-invalid", "false");
      if (error.textContent === message) error.textContent = "";
    });
  });
  return validate;
}

const ownerPasswordConfirmation = bindPasswordConfirmation(
  $("#authForm"), "#authPassword", "#authConfirm", "#authError", "The passwords do not match."
);
const employeePasswordConfirmation = bindPasswordConfirmation(
  $("#authForm"), "#authNewPassword", "#authNewPasswordConfirm", "#authError", "The new passwords do not match."
);
const accountPasswordConfirmation = bindPasswordConfirmation(
  $("#passwordForm"), '[name="newPassword"]', '[name="confirmPassword"]', "#passwordError", "The new passwords do not match."
);

function showAuth(setupRequired, message = "") {
  stopDashboardPolling();
  authSetupRequired = Boolean(setupRequired);
  if (authSetupRequired || $("#authRole").value !== "employee") employeeAuthMode = "login";
  $("#appShell").hidden = true;
  $("#authGate").hidden = false;
  const isEmployee = !authSetupRequired && $("#authRole").value === "employee";
  const activating = isEmployee && employeeAuthMode === "activate";
  $(".auth-card .eyebrow").textContent = authSetupRequired ? "SECURE OWNER ACCESS" : (isEmployee ? "DELIVERY EMPLOYEE ACCESS" : "SECURE BRANCH ACCESS");
  $("#authTitle").textContent = authSetupRequired ? "Create your owner password" : (activating ? "Set up your employee login" : "Sign in to your branch");
  $("#authPasswordLabel span").textContent = authSetupRequired ? "Create password" : (activating ? "Temporary password" : (isEmployee ? "Employee password" : "Owner password"));
  $("#authDescription").textContent = authSetupRequired
    ? (isLocalHost() ? "Set the owner password for this local branch database." : "Set the password for your branch account. You can use it to sign in across your devices.")
    : (activating ? "Your owner has created your employee account. Enter the employee ID and temporary password they gave you, then choose a personal password." : (isEmployee ? "Use your employee ID or email and personal password. First time here? Set up your employee login once." : "Enter your owner password to open the courier dashboard."));
  $("#authSubmit").textContent = authSetupRequired ? "Set password and continue" : (activating ? "Activate and continue" : "Sign in");
  $("#authRoleWrap").hidden = authSetupRequired;
  $("#authUserWrap").hidden = !isEmployee;
  $("#authUsername").required = isEmployee;
  $("#authConfirmWrap").hidden = !authSetupRequired;
  $("#authConfirm").required = authSetupRequired;
  $("#authNewPasswordWrap").hidden = !activating;
  $("#authNewPasswordConfirmWrap").hidden = !activating;
  $("#authNewPassword").required = activating;
  $("#authNewPasswordConfirm").required = activating;
  $("#employeeModeToggle").hidden = !isEmployee;
  $("#employeeModeToggle").textContent = activating ? "Already have a login? Sign in" : "First time? Create your employee login";
  // During employee activation this field is the temporary credential, while
  // the following pair is the new password. Label it correctly for managers.
  $("#authPassword").autocomplete = authSetupRequired ? "new-password" : "current-password";
  $("#authError").textContent = message;
  $("#authPassword").value = "";
  $("#authConfirm").value = "";
  $("#authNewPassword").value = "";
  $("#authNewPasswordConfirm").value = "";
  // Clear stale browser validity state whenever the auth mode changes.
  ownerPasswordConfirmation?.();
  employeePasswordConfirmation?.();
  $("#authPassword").focus();
}

function refreshAuthMode() {
  if ($("#authGate").hidden) return;
  const username = $("#authUsername").value;
  const password = $("#authPassword").value;
  const newPassword = $("#authNewPassword").value;
  const confirmPassword = $("#authNewPasswordConfirm").value;
  const ownerConfirmPassword = $("#authConfirm").value;
  const message = $("#authError").textContent;
  showAuth(authSetupRequired, message);
  $("#authUsername").value = username;
  $("#authPassword").value = password;
  $("#authNewPassword").value = newPassword;
  $("#authNewPasswordConfirm").value = confirmPassword;
  $("#authConfirm").value = ownerConfirmPassword;
  employeePasswordConfirmation?.();
  ownerPasswordConfirmation?.();
}

async function enterDashboard() {
  stopDashboardPolling();
  $("#authGate").hidden = true;
  $("#appShell").hidden = false;
  $("#authForm").reset();
  // Clear any previous account's rows before loading the next role. If a render
  // fails, an employee must never see the owner's stale shipment table.
  shipments = [];
  $("#shipmentRows").replaceChildren();
  $("#emptyState").hidden = true;
  document.querySelectorAll(".admin-only").forEach((element) => { element.hidden = currentUser.role !== "owner"; });
  $("#branchButton").hidden = currentUser.role !== "owner";
  $("#newShipment").hidden = currentUser.role !== "owner";
  const isEmployee = currentUser.role === "employee";
  activeFilter = "All";
  currentPage = 1;
  $("#shipmentSearch").value = "";
  $("#shownCount").textContent = "0";
  $("#totalCount").textContent = "0";
  $("#totalMetric").textContent = "—";
  $("#transitMetric").textContent = "—";
  $("#deliveredMetric").textContent = "—";
  $("#outcomeMetricLabel").textContent = isEmployee ? "Failed deliveries" : "Delivery success";
  $("#outcomeMetricNote").textContent = isEmployee ? "Reasons are saved in delivery history" : "Revenue";
  $("#successMetric").textContent = "—";
  $("#shipmentRows").closest("table").querySelector("thead tr").innerHTML = isEmployee
    ? "<th>TRACKING ID</th><th>RECIPIENT</th><th>DESTINATION / PIN</th><th>STATUS</th><th></th>"
    : "<th>TRACKING ID</th><th>TYPE</th><th>RECIPIENT</th><th>DESTINATION / PIN</th><th>ASSIGNED TO</th><th>STATUS</th><th>AMOUNT</th><th></th>";
  $("#dashboardTitle").innerHTML = isEmployee ? "My deliveries" : "Courier operations <span>✳</span>";
  $("#dashboardDescription").textContent = isEmployee ? "Review your assigned parcels and record delivery progress." : "Manage consignments and follow delivery progress.";
  $("#branchEyebrow").innerHTML = isEmployee ? '<span class="live-dot"></span> DELIVERY WORK · ASSIGNED PARCELS' : '<span class="live-dot"></span> BRANCH OPERATIONS · ' + escapeHTML(branchSettings?.city?.toUpperCase() || "BENGALURU");
  $("#shipmentTitle").textContent = isEmployee ? "My assigned deliveries" : "Recent shipments";
  $("#shipmentDescription").textContent = isEmployee ? "Update status and review the history of your assigned parcels." : "Track shipments, assign employees in shipment details, and update status.";
  $("#breadcrumbSection").textContent = isEmployee ? "My deliveries" : "Overview";
  $("#helpCardTitle").textContent = isEmployee ? "Delivery workspace" : "Branch workspace";
  $("#helpCardDescription").textContent = isEmployee ? "Work through parcels assigned to your employee account." : "Manage bookings and delivery progress for your DTDC franchise branch.";
  $(".demo-note").textContent = isLocalHost()
    ? "BRANCH RECORDS · STORED LOCALLY"
    : "BRANCH RECORDS · SHARED ONLINE";
  $("#accountButton").setAttribute("aria-label", "Open settings for " + currentUser.user);
  $("#notificationButton").hidden = isEmployee;
  $("#accountButton").innerHTML = '<svg class="settings-gear" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.14 12.94c.04-.31.06-.62.06-.94s-.02-.63-.06-.94l2.03-1.58-1.92-3.32-2.4.97a7.28 7.28 0 0 0-1.63-.95L14.84 3h-3.68l-.38 2.18c-.59.22-1.14.54-1.63.95l-2.4-.97-1.92 3.32 2.03 1.58a7.49 7.49 0 0 0-.06.94c0 .32.02.63.06.94l-2.03 1.58 1.92 3.32 2.4-.97c.49.4 1.04.73 1.63.95l.38 2.18h3.68l.38-2.18c.59-.22 1.14-.54 1.63-.95l2.4.97 1.92-3.32-2.03-1.58Z"/><circle cx="12" cy="12" r="3"/></svg>';
  ownerNotifications = [];
  const adminLoads = currentUser.role === "owner" ? [loadEmployees(), loadComplaints(), loadAnalytics(), loadOwnerNotifications(true)] : [];
  await Promise.all([loadBranchSettings(), ...adminLoads]);
  await loadDashboard();
  notificationPoll = setInterval(() => {
    if (currentUser.role === "owner" && !document.hidden) {
      loadOwnerNotifications(true);
      if ($("#notificationDialog").open) refreshShipmentViews();
    }
  }, 15000);
  dashboardPoll = setInterval(() => {
    if (document.hidden || document.querySelector("dialog[open]")) return;
    const focused = document.activeElement;
    if (focused?.matches("select, textarea") || (focused?.matches("input") && focused.id !== "shipmentSearch")) return;
    refreshShipmentViews();
  }, 20000);
}

async function initializeApp() {
  try {
    const auth = await api("auth/status");
    if (!auth.authenticated) return showAuth(auth.setupRequired);
    currentUser = auth.user || currentUser;
    await enterDashboard();
  } catch (error) {
    showAuth(false, "Could not connect to the branch service. Check your internet connection and try again.");
  }
}

async function loadBranchSettings() {
  try {
    branchSettings = await api("branch");
    $("#branchLabel").textContent = branchSettings.city + " · " + branchSettings.name;
    $("#branchEyebrow").innerHTML = currentUser.role === "employee"
      ? '<span class="live-dot"></span> DELIVERY WORK · ASSIGNED PARCELS'
      : '<span class="live-dot"></span> BRANCH OPERATIONS · ' + escapeHTML(branchSettings.city.toUpperCase());
  } catch (error) {
    showToast("Could not load branch details: " + error.message);
  }
}

async function loadEmployees() {
  try {
    employees = await api("employees");
    populateEmployeeSelects();
    renderEmployees();
    if (shipments.length) renderShipments();
  } catch (error) { showToast("Could not load employees: " + error.message); }
}

function populateEmployeeSelects() {
  const active = employees.filter((employee) => employee.active);
  const shipmentSelect = $("#shipmentAssignedEmployee");
  if (shipmentSelect) {
    const selected = shipmentSelect.value;
    const inactiveSelected = employees.find((employee) => String(employee.id) === selected && !employee.active);
    shipmentSelect.innerHTML = '<option value="">Unassigned</option>' +
      (inactiveSelected ? '<option value="' + inactiveSelected.id + '">' + escapeHTML(inactiveSelected.employee_code + " · " + inactiveSelected.name + " (inactive)") + '</option>' : "") +
      active.map((employee) => '<option value="' + employee.id + '">' + escapeHTML(employee.employee_code + " · " + employee.name) + '</option>').join("");
    if (selected) shipmentSelect.value = selected;
  }
}

function renderEmployees() {
  const performance = new Map((analytics?.employees || []).map((item) => [Number(item.id), item]));
  $("#employeeRows").innerHTML = employees.map((employee) => {
    const stats = performance.get(Number(employee.id)) || {assigned:0,delivered:0};
    return '<tr><td><span class="recipient"><span class="recipient-avatar">' + escapeHTML(employee.name.split(/\s+/).slice(0,2).map((part) => part[0]).join("").toUpperCase()) + '</span>' + escapeHTML(employee.name) + '</span></td><td>' + escapeHTML(employee.employee_code) + '</td><td>' + escapeHTML(employee.phone) + '</td><td>' + escapeHTML(employee.email || "—") + '</td><td>' + stats.assigned + '</td><td>' + stats.delivered + '</td><td><span class="status-badge ' + (employee.active ? "status-delivered" : "status-exception") + '">' + (employee.active ? "Active" : "Inactive") + '</span></td><td><button class="row-menu" data-edit-employee="' + escapeHTML(employee.employee_code) + '">Edit</button><button class="row-menu" data-toggle-employee="' + escapeHTML(employee.employee_code) + '" data-active="' + (employee.active ? "1" : "0") + '">' + (employee.active ? "Deactivate" : "Activate") + '</button></td></tr>';
  }).join("");
  $("#employeeEmpty").hidden = employees.length > 0;
  populateEmployeeSelects();
}

async function loadComplaints() {
  try { complaints = await api("complaints"); renderComplaints(); }
  catch (error) { showToast("Could not load complaints: " + error.message); }
}

function renderComplaints() {
  const open = complaints.filter((complaint) => complaint.status !== "Resolved").length;
  $("#openComplaintCount").textContent = open + " OPEN";
  $("#reportComplaintCount").textContent = open;
  $("#complaintRows").innerHTML = complaints.map((complaint) => '<tr><td>' + escapeHTML(complaint.tracking_id) + '</td><td>' + escapeHTML(complaint.customer_name) + '<small class="table-secondary">' + escapeHTML(complaint.contact) + '</small></td><td><strong>' + escapeHTML(complaint.category) + '</strong><small class="table-secondary">' + escapeHTML(complaint.message) + '</small></td><td>' + escapeHTML(new Date(complaint.created_at).toLocaleDateString()) + '</td><td><select class="table-select" data-complaint-status="' + complaint.id + '"><option ' + (complaint.status === "Open" ? "selected" : "") + '>Open</option><option ' + (complaint.status === "In review" ? "selected" : "") + '>In review</option><option ' + (complaint.status === "Resolved" ? "selected" : "") + '>Resolved</option></select></td><td><select class="table-select" data-complaint-assignee="' + complaint.id + '"><option value="">Unassigned</option>' + employees.filter((employee) => employee.active).map((employee) => '<option value="' + employee.id + '" ' + (Number(complaint.assigned_employee_id) === Number(employee.id) ? "selected" : "") + '>' + escapeHTML(employee.employee_code + " · " + employee.name) + '</option>').join("") + '</select><input class="complaint-note" data-complaint-note="' + complaint.id + '" value="' + escapeHTML(complaint.internal_note || "") + '" placeholder="Internal note" /></td><td><button class="row-menu" data-save-complaint="' + complaint.id + '">Save</button></td></tr>').join("");
  $("#complaintEmpty").hidden = complaints.length > 0;
}

async function loadAnalytics() {
  try { analytics = await api("analytics"); renderReports(); renderEmployees(); }
  catch (error) { showToast("Could not load analytics: " + error.message); }
}

async function refreshShipmentViews() {
  if (dashboardRefreshInProgress) return;
  dashboardRefreshInProgress = true;
  const refreshes = [loadDashboard()];
  if (currentUser.role === "owner") refreshes.push(loadAnalytics());
  try { await Promise.all(refreshes); }
  finally { dashboardRefreshInProgress = false; }
}

function renderReports() {
  if (!analytics) return;
  const deliveryIssues = analytics.deliveryIssues || [];
  $("#lateShipmentCount").textContent = deliveryIssues.length;
  $("#rtoRate").textContent = analytics.rtoRate.toFixed(1) + "%";
  $("#forecastCount").textContent = analytics.forecastNextWeek;
  $("#destinationReport").innerHTML = analytics.destinations.length ? analytics.destinations.map((item) => '<div class="report-row"><span><strong>' + escapeHTML(item.destination) + '</strong><small>' + escapeHTML(item.pincode || "PIN not recorded") + '</small></span><b>' + item.shipments + '</b></div>').join("") : '<p class="notification-empty">No destination history yet.</p>';
  $("#employeeReport").innerHTML = analytics.employees.length ? analytics.employees.map((item) => '<div class="report-row"><span><strong>' + escapeHTML(item.name) + '</strong><small>' + item.delivered + ' delivered · ' + item.failed + ' failed</small></span><b>' + item.success.toFixed(0) + '%</b></div>').join("") : '<p class="notification-empty">Add delivery employees to compare performance.</p>';
  $("#lateShipmentList").innerHTML = deliveryIssues.length ? '<h3>Delivery issues to review</h3>' + deliveryIssues.slice(0,8).map((item) => '<div class="report-row"><span><strong>' + escapeHTML(item.tracking_id) + ' · ' + escapeHTML(item.destination) + '</strong><small>' + escapeHTML(item.status) + (item.delivery_note ? ' · ' + escapeHTML(item.delivery_note) : '') + '</small></span><b>Review</b></div>').join("") : '<p class="notification-empty">There are no delivery failures or exceptions to review.</p>';
}

function renderNotifications() {
  const alerts = shipments.filter((shipment) => ["Exception", "In transit"].includes(shipment.status))
    .sort((a, b) => (a.status === "Exception" ? -1 : 0) - (b.status === "Exception" ? -1 : 0));
  const employeeItems = ownerNotifications.map((item) =>
    '<article class="notification-item ' + (item.read_at ? "is-read" : "") + '"><span class="notification-kind">EMPLOYEE</span><div><strong>' + escapeHTML(item.title) + '</strong><small>' + escapeHTML(item.message) + ' · ' + escapeHTML(new Date(item.created_at).toLocaleString()) + '</small></div></article>'
  );
  const shipmentItems = alerts.map((shipment) =>
    '<article class="notification-item"><span class="status-badge status-' + shipment.status.toLowerCase().replaceAll(" ", "-") + '">' + escapeHTML(shipment.status) + '</span><div><strong>' + escapeHTML(shipment.tracking_id) + ' · ' + escapeHTML(shipment.recipient) + '</strong><small>' + escapeHTML(shipment.destination) + ' · ' + escapeHTML(shipment.date) + '</small></div></article>'
  );
  const items = [...employeeItems, ...shipmentItems];
  $("#markNotificationsRead").hidden = currentUser.role !== "owner" || !ownerNotifications.some((item) => !item.read_at);
  $("#notificationList").innerHTML = items.length ? items.join("") : '<p class="notification-empty">All caught up. There are no employee or delivery alerts.</p>';
}

async function loadOwnerNotifications(quiet = false) {
  try {
    const result = await api("notifications");
    ownerNotifications = result.items || [];
    if (summary) renderSummary();
    if ($("#notificationDialog").open) renderNotifications();
  } catch (error) {
    if (!quiet) showToast("Could not load employee notifications: " + error.message);
  }
}

$("#authForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const password = $("#authPassword").value;
  if (authSetupRequired && password !== $("#authConfirm").value) {
    ownerPasswordConfirmation?.();
    $("#authError").textContent = "The passwords do not match.";
    return;
  }
  const isEmployee = !authSetupRequired && $("#authRole").value === "employee";
  const activating = isEmployee && employeeAuthMode === "activate";
  if (activating && $("#authNewPassword").value !== $("#authNewPasswordConfirm").value) {
    employeePasswordConfirmation?.();
    $("#authError").textContent = "The new passwords do not match.";
    return;
  }
  $("#authError").textContent = "";
  try {
    const result = await api(authSetupRequired ? "auth/setup" : (activating ? "auth/employee/activate" : "auth/login"), {
      method: "POST",
      body: JSON.stringify(authSetupRequired ? {password} : (activating
        ? {username:$("#authUsername").value.trim(), temporaryPassword:password, newPassword:$("#authNewPassword").value, confirmPassword:$("#authNewPasswordConfirm").value}
        : {password, ...(isEmployee ? {username:$("#authUsername").value.trim()} : {})}))
    });
     currentUser = authSetupRequired ? {role:"owner",user:"Branch Owner"} : {role:result.role,user:result.user,employee_id:result.employeeId};
    await enterDashboard();
  } catch (error) {
    if (error.payload?.activationRequired) {
      employeeAuthMode = "activate";
      refreshAuthMode();
    }
    $("#authError").textContent = error.message;
  }
});
$("#authRole").addEventListener("change", () => {
  employeeAuthMode = "login";
  showAuth(authSetupRequired);
});
$("#employeeModeToggle").addEventListener("click", () => {
  employeeAuthMode = employeeAuthMode === "login" ? "activate" : "login";
  refreshAuthMode();
});

async function loadDashboard() {
  try {
    const [loadedShipments, loadedSummary] = await Promise.all([api("shipments"), api("summary")]);
    if (currentUser.role === "employee") {
      const employeeId = Number(currentUser.employee_id);
      // Keep the employee workspace scoped even if an old or mixed response is
      // returned by a cached page/server process.
      shipments = employeeId > 0
        ? loadedShipments.filter((shipment) => Number(shipment.assigned_employee_id) === employeeId)
        : [];
      summary = summarizeEmployeeShipments(shipments);
    } else {
      shipments = loadedShipments;
      summary = loadedSummary;
    }
    renderDashboard();
  } catch (error) {
    showToast(`Could not load saved shipments: ${error.message}`);
  }
}

function renderDashboard() {
  renderSummary();
  renderShipments();
  if (currentUser.role === "owner") {
    renderStatusChart();
    renderActivityChart();
    if ($("#notificationDialog").open) renderNotifications();
  }
}

function summarizeEmployeeShipments(items) {
  const counts = Object.fromEntries(["Booked", "In transit", "Out for delivery", "Delivered", "Delivery failed", "Returned to origin", "Exception"].map((status) => [status, 0]));
  const activity = {};
  for (const shipment of items) {
    if (Object.hasOwn(counts, shipment.status)) counts[shipment.status] += 1;
    const day = String(shipment.created_at || "").slice(0, 10);
    if (day) {
      activity[day] ||= { shipments: 0, delivered: 0 };
      activity[day].shipments += 1;
      if (shipment.status === "Delivered") activity[day].delivered += 1;
    }
  }
  const total = items.length;
  const delivered = counts.Delivered;
  return {
    total,
    transit: counts["In transit"],
    outForDelivery: counts["Out for delivery"],
    delivered,
    failed: counts["Delivery failed"],
    rto: counts["Returned to origin"],
    exception: counts.Exception,
    booked: counts.Booked,
    success: total ? delivered / total * 100 : 0,
    activity
  };
}

function renderSummary() {
  $("#totalMetric").textContent = summary.total;
  $("#transitMetric").textContent = summary.transit;
  $("#deliveredMetric").textContent = summary.delivered;
  const isEmployee = currentUser.role === "employee";
  $("#outcomeMetricLabel").textContent = isEmployee ? "Failed deliveries" : "Delivery success";
  $("#successMetric").textContent = isEmployee ? summary.failed : summary.success.toFixed(1);
  $("#outcomeMetricUnit").hidden = isEmployee;
  $("#outcomeMetricNote").innerHTML = isEmployee
    ? "Reasons are saved in delivery history"
    : 'Revenue <b id="revenueMetric">' + new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(summary.revenue) + "</b>";
  $("#donutTotal").textContent = summary.total;
  $("#totalCount").textContent = summary.total;
  $("#navShipmentCount").textContent = summary.total;
  const notificationTotal = currentUser.role === "owner" ? summary.exception + ownerNotifications.filter((item) => !item.read_at).length : summary.exception;
  $("#notificationCount").textContent = notificationTotal > 9 ? "9+" : notificationTotal;
  $("#notificationCount").hidden = notificationTotal === 0;
  $("#filterGroup").innerHTML = [
    ["All", isEmployee ? "All assigned" : "All shipments", summary.total], ["In transit", "In transit", summary.transit], ["Delivered", "Delivered", summary.delivered],
    ["Delivery failed", "Failed", summary.failed], ["Returned to origin", "RTO", summary.rto], ["Exception", "Exception", summary.exception]
  ].map(([key,label,count]) => '<button class="filter-chip ' + (activeFilter === key ? "selected" : "") + '" data-filter="' + key + '">' + label + ' <span' + (key === "All" ? ' id="allFilterCount"' : "") + '>' + count + '</span></button>').join("");
}

function filteredShipments() {
  const query = $("#shipmentSearch").value.trim().toLowerCase();
  const employeeId = Number(currentUser.employee_id);
  return shipments.filter((shipment) => {
    if (currentUser.role === "employee" && (!employeeId || Number(shipment.assigned_employee_id) !== employeeId)) return false;
    const matchesStatus = activeFilter === "All" || shipment.status === activeFilter;
    const searchable = `${shipment.tracking_id} ${shipment.sender} ${shipment.recipient} ${shipment.destination} ${shipment.destination_address || ""} ${shipment.origin_address || ""} ${shipment.destination_pincode} ${shipment.assigned_employee || ""}`.toLowerCase();
    return matchesStatus && searchable.includes(query);
  });
}

function renderShipments() {
  const filtered = filteredShipments();
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  currentPage = Math.min(currentPage, pageCount);
  const start = (currentPage - 1) * PAGE_SIZE;
  const visible = filtered.slice(start, start + PAGE_SIZE);
  const isEmployee = currentUser.role === "employee";
  const shipmentTable = $("#shipmentRows").closest("table");
  shipmentTable.classList.toggle("employee-table", isEmployee);
  shipmentTable.querySelector("thead tr").innerHTML = isEmployee
    ? "<th>TRACKING ID</th><th>RECIPIENT</th><th>DESTINATION / PIN</th><th>STATUS</th><th></th>"
    : "<th>TRACKING ID</th><th>TYPE</th><th>RECIPIENT</th><th>DESTINATION / PIN</th><th>ASSIGNED TO</th><th>STATUS</th><th>AMOUNT</th><th></th>";
  $("#shipmentRows").innerHTML = visible.map((shipment) => {
    const initials = shipment.recipient.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
    const statusClass = shipment.status.toLowerCase().replaceAll(" ", "-");
    const amount = isEmployee ? "" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(shipment.amount);
    const statusOptions = ["Booked","In transit","Out for delivery","Delivered","Delivery failed","Returned to origin","Exception"];
    const inactiveAssignee = employees.find((employee) => Number(employee.id) === Number(shipment.assigned_employee_id) && !employee.active);
    const assigned = '<select class="table-select" data-assignment="' + escapeHTML(shipment.tracking_id) + '" aria-label="Assign ' + escapeHTML(shipment.tracking_id) + '"><option value="">Unassigned</option>' +
      (inactiveAssignee ? '<option value="' + inactiveAssignee.id + '" selected>' + escapeHTML(inactiveAssignee.employee_code + " · inactive") + '</option>' : "") +
      employees.filter((employee) => employee.active).map((employee) => '<option value="' + employee.id + '" ' + (Number(shipment.assigned_employee_id) === Number(employee.id) ? "selected" : "") + '>' + escapeHTML(employee.employee_code) + '</option>').join("") + '</select>';
    const actionButtons = currentUser.role === "owner"
      ? '<button data-history="' + escapeHTML(shipment.tracking_id) + '">Shipment history</button><button data-qr="' + escapeHTML(shipment.tracking_id) + '">QR label</button><button data-edit="' + escapeHTML(shipment.tracking_id) + '">Edit shipment</button><button class="delete-action" data-delete="' + escapeHTML(shipment.tracking_id) + '">Delete shipment</button>'
      : '<button data-history="' + escapeHTML(shipment.tracking_id) + '">Shipment history</button>';
    const statusCell = '<select class="status-select status-' + statusClass + '" data-tracking="' + escapeHTML(shipment.tracking_id) + '" aria-label="Change shipment status for ' + escapeHTML(shipment.tracking_id) + '">' + statusOptions.map((status) => '<option ' + (shipment.status === status ? "selected" : "") + '>' + escapeHTML(status) + '</option>').join("") + '</select>';
    const trackingCell = '<td class="tracking-cell"><span class="tracking">' + escapeHTML(shipment.tracking_id) + '</span><small class="table-secondary">' + escapeHTML(shipment.date) + '</small></td>';
    const recipientContact = isEmployee && shipment.recipient_phone
      ? '<small class="table-secondary"><a class="recipient-phone" href="tel:' + escapeHTML(shipment.recipient_phone) + '">' + escapeHTML(shipment.recipient_phone) + '</a></small>'
      : "";
    const recipientCell = '<td class="recipient-cell"><span class="recipient"><span class="recipient-avatar">' + escapeHTML(initials) + '</span>' + escapeHTML(shipment.recipient) + '</span>' + recipientContact + '</td>';
    const fullAddress = shipment.destination_address || "Full address not recorded";
    const destinationCell = '<td class="destination-cell"><span class="destination-address">' + escapeHTML(fullAddress) + '</span><small class="table-secondary">' + escapeHTML(shipment.destination) + ' · ' + escapeHTML(shipment.destination_pincode || "PIN not recorded") + '</small></td>';
    const directionCell = isEmployee ? "" : '<td class="direction-cell">' + escapeHTML(shipment.direction || "Outgoing") + '</td>';
    const assignedCell = isEmployee ? "" : '<td class="assigned-cell">' + assigned + '</td>';
    const amountCell = isEmployee ? "" : '<td class="amount-cell"><span class="amount">' + amount + '</span></td>';
    return `<tr>${trackingCell}${directionCell}${recipientCell}${destinationCell}${assignedCell}<td class="status-cell">${statusCell}</td>${amountCell}
      <td class="actions-cell"><div class="row-actions"><button class="row-menu" data-menu="${escapeHTML(shipment.tracking_id)}" aria-label="Shipment actions for ${escapeHTML(shipment.tracking_id)}" aria-expanded="false">···</button><div class="row-action-menu" hidden>${actionButtons}</div></div></td>
    </tr>`;
  }).join("");
  $("#emptyState").hidden = filtered.length > 0;
  $("#emptyState").textContent = isEmployee && filtered.length === 0 && !$("#shipmentSearch").value && activeFilter === "All"
    ? "No deliveries are assigned to your account yet."
    : "No shipments match your search.";
  $("#shownCount").textContent = visible.length ? `${start + 1}–${start + visible.length}` : "0";
  $("#totalCount").textContent = filtered.length;
  renderPagination(pageCount);
}

function renderPagination(pageCount) {
  const footer = document.querySelector(".pagination");
  footer.innerHTML = `<button data-page="${currentPage - 1}" ${currentPage <= 1 ? "disabled" : ""} aria-label="Previous page">‹</button>${Array.from({ length: pageCount }, (_, i) => `<button data-page="${i + 1}" class="${currentPage === i + 1 ? "page-current" : ""}">${i + 1}</button>`).join("")}<button data-page="${currentPage + 1}" ${currentPage >= pageCount ? "disabled" : ""} aria-label="Next page">›</button>`;
}

function renderStatusChart() {
  const total = summary.total;
  const values = [
    { key: "Delivered", count: summary.delivered },
    { key: "Booked", count: summary.booked },
    { key: "In transit", count: summary.transit },
    { key: "Out for delivery", count: summary.outForDelivery },
    { key: "Delivery failed", count: summary.failed },
    { key: "Returned to origin", count: summary.rto },
    { key: "Exception", count: summary.exception }
  ];
  const circle = 2 * Math.PI * 42;
  let offset = 0;
  const rings = total ? values.map(({ key, count }) => {
    const segment = count / total * circle;
    const markup = `<circle class="donut-segment" data-status="${key}" cx="60" cy="60" r="42" fill="none" stroke="${COLORS[key]}" stroke-width="16" stroke-dasharray="${Math.max(0, segment - 2)} ${circle}" stroke-dashoffset="${-offset}" transform="rotate(-90 60 60)" tabindex="0" role="button" aria-label="${key}: ${count} shipments"><title>${key}: ${count} shipments — click to filter</title></circle>`;
    offset += segment;
    return markup;
  }).join("") : `<circle cx="60" cy="60" r="42" fill="none" stroke="#eeeef2" stroke-width="16"/>`;
  $("#statusDonut").innerHTML = rings;
  $(".status-legend").innerHTML = values.map(({key,count}) => '<div><span><i class="legend-dot" style="background:' + COLORS[key] + '"></i>' + escapeHTML(key) + '</span><strong>' + count + ' <small>' + (total ? (count / total * 100).toFixed(1) : "0.0") + '%</small></strong></div>').join("");
}

function renderActivityChart() {
  const days = Number($("#periodSelect").value);
  const today = new Date();
  const points = Array.from({ length: days }, (_, index) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (days - 1 - index));
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    return { date: day, key, shipments: summary.activity[key]?.shipments || 0, delivered: summary.activity[key]?.delivered || 0 };
  });
  const max = Math.max(1, ...points.map((point) => Math.max(point.shipments, point.delivered)));
  const scaleMax = Math.ceil(max / 5) * 5;
  const left = 4, right = 676, top = 9, bottom = 176;
  const x = (i) => points.length <= 1 ? (left + right) / 2 : left + i * (right - left) / (points.length - 1);
  const y = (n) => bottom - n / scaleMax * (bottom - top);
  const line = (field) => points.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(point[field]).toFixed(1)}`).join(" ");
  const shipLine = line("shipments");
  const deliveredLine = line("delivered");
  const area = `${shipLine} L${right},${bottom} L${left},${bottom} Z`;
  const pointMarkup = points.map((point, i) => `<circle class="activity-point" data-day="${point.key}" cx="${x(i).toFixed(1)}" cy="${y(point.shipments).toFixed(1)}" r="${days > 30 ? 2.2 : 4}" tabindex="0"><title>${point.date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}: ${point.shipments} bookings, ${point.delivered} delivered</title></circle>`).join("");
  $("#activityChart").innerHTML = `<defs><linearGradient id="fillPurple" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#7157e8" stop-opacity=".18"/><stop offset="1" stop-color="#7157e8" stop-opacity="0"/></linearGradient></defs><path class="area" d="${area}"/><path class="line secondary-line" d="${deliveredLine}"/><path class="line primary-line" d="${shipLine}"/>${pointMarkup}`;
  $("#chartYAxis").innerHTML = [4, 3, 2, 1, 0].map((step) => `<span>${Math.round(scaleMax * step / 4)}</span>`).join("");
  const labelIndexes = [...new Set([0, Math.floor((days - 1) / 3), Math.floor(2 * (days - 1) / 3), days - 1])];
  $("#chartXAxis").innerHTML = labelIndexes.map((i) => `<span>${points[i].date.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>`).join("");
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

function setFilter(status) {
  activeFilter = status;
  currentPage = 1;
  document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("selected", chip.dataset.filter === status));
  renderShipments();
  document.querySelector("#shipments").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#shipmentSearch").addEventListener("input", () => { currentPage = 1; renderShipments(); });
$("#filterGroup").addEventListener("click", (event) => {
  const button = event.target.closest("[data-filter]");
  if (button) setFilter(button.dataset.filter);
});
$("#filterToggle").addEventListener("click", () => {
  $("#shipmentSearch").value = "";
  setFilter("All");
  showToast("Filters cleared.");
});
$(".pagination").addEventListener("click", (event) => {
  const button = event.target.closest("[data-page]");
  if (!button || button.disabled) return;
  currentPage = Number(button.dataset.page);
  renderShipments();
});

$("#shipmentRows").addEventListener("change", async (event) => {
  if (event.target.matches(".status-select")) {
    const select = event.target;
    const tracking = select.dataset.tracking;
    const needsNote = ["Delivery failed", "Exception"].includes(select.value);
    const note = needsNote ? window.prompt(select.value === "Delivery failed" ? "Add the delivery failure reason:" : "Add an exception note:") : "";
    if (needsNote && !note?.trim()) return loadDashboard();
    try {
      await api("shipments/" + encodeURIComponent(tracking), { method: "PATCH", body: JSON.stringify({ status: select.value, note: note || "" }) });
      await refreshShipmentViews();
      showToast(tracking + " updated to " + select.value + ".");
    } catch (error) {
      showToast(error.message);
      await refreshShipmentViews();
    }
  }
  if (event.target.matches("[data-assignment]")) {
    const select = event.target;
    try {
      await api("shipments/" + encodeURIComponent(select.dataset.assignment), { method: "PATCH", body: JSON.stringify({ assignedEmployeeId: select.value }) });
      await refreshShipmentViews();
      showToast("Delivery assignment saved.");
    } catch (error) {
      showToast(error.message);
      await refreshShipmentViews();
    }
  }
});

$("#shipmentRows").addEventListener("click", async (event) => {
  const menuButton = event.target.closest("[data-menu]");
  if (menuButton) {
    const menu = menuButton.parentElement.querySelector(".row-action-menu");
    document.querySelectorAll(".row-action-menu").forEach((item) => { if (item !== menu) item.hidden = true; });
    menu.hidden = !menu.hidden;
    menuButton.setAttribute("aria-expanded", String(!menu.hidden));
    return;
  }
  const historyButton = event.target.closest("[data-history]");
  if (historyButton) {
    const tracking = historyButton.dataset.history;
    try {
      const history = await api("shipments/" + encodeURIComponent(tracking) + "/events");
      $("#historyTitle").textContent = tracking + " · tracking history";
      $("#shipmentHistory").innerHTML = history.length ? history.map((item) =>
        '<article class="timeline-item"><span class="timeline-mark"></span><div><strong>' + escapeHTML(item.event_type) + ' · ' + escapeHTML(item.status) + '</strong><p>' + escapeHTML(item.details || "Status recorded.") + '</p><small>' + escapeHTML(new Date(item.occurred_at).toLocaleString()) + (item.employee_name ? ' · ' + escapeHTML(item.employee_name) : "") + '</small></div></article>'
      ).join("") : '<p class="notification-empty">No events have been recorded.</p>';
      $("#historyDialog").showModal();
    } catch (error) { showToast(error.message); }
    return;
  }
  const qrButton = event.target.closest("[data-qr]");
  if (qrButton) {
    const tracking = qrButton.dataset.qr;
    const url = "/api/shipments/" + encodeURIComponent(tracking) + "/qr.svg";
    $("#qrTitle").textContent = tracking + " · QR label";
    $("#qrPreview").src = url + "?v=" + Date.now();
    $("#qrDownload").href = url;
    $("#qrDownload").download = tracking + "-qr.svg";
    $("#qrDialog").showModal();
    return;
  }
  const editButton = event.target.closest("[data-edit]");
  if (editButton) {
    const shipment = shipments.find((item) => item.tracking_id === editButton.dataset.edit);
    if (!shipment) return;
    editingTracking = shipment.tracking_id;
    const form = $("#shipmentForm");
    form.elements.sender.value = shipment.sender;
    form.elements.senderPhone.value = shipment.sender_phone;
    form.elements.direction.value = shipment.direction || "Outgoing";
    form.elements.origin.value = shipment.origin || "";
    form.elements.originAddress.value = shipment.origin_address || "";
    form.elements.recipient.value = shipment.recipient;
    form.elements.recipientPhone.value = shipment.recipient_phone;
    form.elements.destination.value = shipment.destination;
    form.elements.destinationAddress.value = shipment.destination_address || "";
    form.elements.destinationPincode.value = shipment.destination_pincode || "";
    form.elements.weight.value = shipment.weight;
    form.elements.service.value = shipment.service;
    form.elements.amount.value = shipment.amount;
    form.elements.assignedEmployeeId.value = shipment.assigned_employee_id || "";
    form.elements.deliveryNote.value = shipment.delivery_note || "";
    $("#shipmentDialogTitle").textContent = "Edit shipment";
    $("#shipmentDialogDescription").textContent = `Update the saved details for ${shipment.tracking_id}.`;
    $("#shipmentSubmit").textContent = "Save changes";
    $("#formError").textContent = "";
    $("#shipmentDialog").showModal();
    document.querySelectorAll(".row-actions").forEach((actions) => {
      actions.querySelector(".row-action-menu").hidden = true;
      actions.querySelector(".row-menu").setAttribute("aria-expanded", "false");
    });
    return;
  }
  const deleteButton = event.target.closest("[data-delete]");
  if (deleteButton) {
    const tracking = deleteButton.dataset.delete;
    if (!window.confirm(`Delete shipment ${tracking}? This will permanently remove it from this branch's records.`)) return;
    api(`shipments/${encodeURIComponent(tracking)}`, { method: "DELETE" }).then(async () => {
      await refreshShipmentViews();
      showToast(`${tracking} deleted.`);
    }).catch((error) => showToast(error.message));
  }
});

document.addEventListener("click", (event) => {
  if (event.target.closest(".row-actions")) return;
  document.querySelectorAll(".row-actions").forEach((actions) => {
    actions.querySelector(".row-action-menu").hidden = true;
    actions.querySelector(".row-menu").setAttribute("aria-expanded", "false");
  });
});

$("#periodSelect").addEventListener("change", renderActivityChart);
$("#activityChart").addEventListener("click", (event) => {
  const point = event.target.closest("[data-day]");
  if (!point) return;
  const details = summary.activity[point.dataset.day] || { shipments: 0, delivered: 0 };
  const day = new Date(`${point.dataset.day}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
  showToast(`${day}: ${details.shipments} bookings · ${details.delivered} delivered`);
});
$("#statusDonut").addEventListener("click", (event) => {
  const segment = event.target.closest("[data-status]");
  if (segment) setFilter(segment.dataset.status);
});
$("#statusDonut").addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") && event.target.matches("[data-status]")) setFilter(event.target.dataset.status);
});

const dialog = $("#shipmentDialog");
$("#newShipment").addEventListener("click", () => {
  editingTracking = null;
  $("#shipmentForm").reset();
  $("#shipmentDialogTitle").textContent = "Create a shipment";
  $("#shipmentDialogDescription").textContent = "A branch tracking reference will be assigned.";
  $("#shipmentSubmit").textContent = "Create shipment";
  $("#formError").textContent = "";
  dialog.showModal();
});
$("#closeDialog").addEventListener("click", () => dialog.close());
$("#cancelDialog").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
$("#shipmentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    const shipment = await api(editingTracking ? `shipments/${encodeURIComponent(editingTracking)}` : "shipments", { method: editingTracking ? "PUT" : "POST", body: JSON.stringify(data) });
    const wasEditing = Boolean(editingTracking);
    editingTracking = null;
    dialog.close();
    form.reset();
    $("#shipmentSearch").value = "";
    setFilter("All");
    await refreshShipmentViews();
    showToast(wasEditing ? `${shipment.tracking_id} updated.` : `Shipment created · ${shipment.tracking_id}`);
  } catch (error) {
    $("#formError").textContent = error.message;
  }
});

document.querySelectorAll(".nav-item").forEach((link) => link.addEventListener("click", (event) => {
  if (link.getAttribute("href") === "#customers") {
    event.preventDefault();
    const customers = new Map();
    shipments.forEach((shipment) => {
      if (!customers.has(shipment.sender)) customers.set(shipment.sender, { name: shipment.sender, phone: shipment.sender_phone, count: 0, spend: 0 });
      const customer = customers.get(shipment.sender);
      customer.count += 1;
      customer.spend += Number(shipment.amount);
    });
    $("#customerList").innerHTML = [...customers.values()].sort((a, b) => a.name.localeCompare(b.name)).map((customer) => `<div class="customer-row"><span class="recipient-avatar">${escapeHTML(customer.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase())}</span><span><strong>${escapeHTML(customer.name)}</strong><small>${escapeHTML(customer.phone)} · ${customer.count} shipment${customer.count === 1 ? "" : "s"}</small></span><b>${new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(customer.spend)}</b></div>`).join("") || `<p class="customer-empty">No customer records yet. Add a shipment to get started.</p>`;
    $("#customerDialog").showModal();
  }
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item === link));
}));

$("#closeCustomers").addEventListener("click", () => $("#customerDialog").close());
$("#closeCustomersFooter").addEventListener("click", () => $("#customerDialog").close());
$("#customerDialog").addEventListener("click", (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });

$("#branchButton").addEventListener("click", async () => {
  if (!branchSettings) await loadBranchSettings();
  if (!branchSettings) return;
  $("#branchCity").value = branchSettings.city;
  $("#branchName").value = branchSettings.name;
  $("#branchError").textContent = "";
  $("#branchDialog").showModal();
});
$("#branchForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    branchSettings = await api("branch", { method: "PUT", body: JSON.stringify(data) });
    $("#branchLabel").textContent = branchSettings.city + " · " + branchSettings.name;
    $("#branchEyebrow").innerHTML = '<span class="live-dot"></span> BRANCH OPERATIONS · ' + escapeHTML(branchSettings.city.toUpperCase());
    $("#branchDialog").close();
    showToast("Branch details saved.");
  } catch (error) {
    $("#branchError").textContent = error.message;
  }
});

$("#notificationButton").addEventListener("click", async () => {
  await loadOwnerNotifications(true);
  renderNotifications();
  $("#notificationDialog").showModal();
});
$("#markNotificationsRead").addEventListener("click", async () => {
  try {
    await api("notifications/read", { method: "PATCH", body: "{}" });
    await loadOwnerNotifications(true);
    renderNotifications();
  } catch (error) { showToast(error.message); }
});
$("#printReportButton").addEventListener("click", () => {
  document.body.classList.add("printing-report");
  window.print();
  setTimeout(() => document.body.classList.remove("printing-report"), 500);
});
$("#printQrButton").addEventListener("click", () => {
  document.body.classList.add("printing-qr");
  window.print();
  setTimeout(() => document.body.classList.remove("printing-qr"), 500);
});
$("#printAllQrButton").addEventListener("click", () => {
  if (!shipments.length) {
    showToast("There are no shipments to print QR labels for.");
    return;
  }
  $("#qrBatchGrid").innerHTML = shipments.map((shipment) => {
    const tracking = escapeHTML(shipment.tracking_id);
    const qrUrl = "/api/shipments/" + encodeURIComponent(shipment.tracking_id) + "/qr.svg";
    return '<article class="qr-batch-label"><img src="' + qrUrl + '" alt="QR code for ' + tracking + '" /><strong>' + tracking + '</strong><small>' + escapeHTML(shipment.recipient) + '</small></article>';
  }).join("");
  $("#qrBatchDialog").showModal();
});
$("#printQrBatchButton").addEventListener("click", async () => {
  const images = [...document.querySelectorAll("#qrBatchGrid img")];
  try {
    await Promise.all(images.map((img) => img.decode()));
  } catch {
    showToast("Some QR labels did not load. Check the connection and try again.");
    return;
  }
  document.body.classList.add("printing-qr-batch");
  window.print();
  setTimeout(() => document.body.classList.remove("printing-qr-batch"), 500);
});
$("#viewNotificationShipments").addEventListener("click", () => {
  $("#notificationDialog").close();
  document.querySelector('.nav-item[href="#shipments"]').click();
});

$("#accountButton").addEventListener("click", () => {
  $("#passwordForm").reset();
  $("#passwordError").textContent = "";
  $("#accountDialog .eyebrow").textContent = currentUser.role === "owner" ? "OWNER ACCOUNT" : "EMPLOYEE ACCOUNT";
  $("#accountDialog h2").textContent = "Security settings";
  $("#accountDialog p").textContent = "Change the password used to open this dashboard.";
  $("#signOutButton").textContent = "Sign out";
  $("#accountDialog").showModal();
});
$("#passwordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.elements.newPassword.value !== form.elements.confirmPassword.value) {
    accountPasswordConfirmation?.();
    $("#passwordError").textContent = "The new passwords do not match.";
    return;
  }
  try {
    await api("auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword: form.elements.currentPassword.value, newPassword: form.elements.newPassword.value }) });
    $("#accountDialog").close();
    form.reset();
    showToast("Your password was changed.");
  } catch (error) {
    $("#passwordError").textContent = error.message;
  }
});
$("#signOutButton").addEventListener("click", async () => {
  try {
    await api("auth/logout", { method: "POST", body: "{}" });
    stopDashboardPolling();
    $("#accountDialog").close();
    showAuth(false, "You have signed out.");
  } catch (error) {
    $("#passwordError").textContent = error.message;
  }
});
document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => {
  const target = document.getElementById(button.dataset.closeDialog);
  if (target?.open) target.close();
}));
$("#addEmployeeButton").addEventListener("click", () => {
  editingEmployeeCode = null;
  $("#employeeForm").reset();
  $("#employeeDialogTitle").textContent = "Add delivery employee";
  $("#employeeSubmit").textContent = "Add employee";
  $("#employeePasswordHelp").textContent = "At least 8 characters. Give this temporary password to the employee so they can create their own login.";
  $("#employeeForm").elements.password.required = true;
  $("#employeeError").textContent = "";
  $("#employeeDialog").showModal();
});
$("#employeeRows").addEventListener("click", (event) => {
  const edit = event.target.closest("[data-edit-employee]");
  const toggle = event.target.closest("[data-toggle-employee]");
  const employee = employees.find((item) => item.employee_code === (edit?.dataset.editEmployee || toggle?.dataset.toggleEmployee));
  if (!employee) return;
  if (toggle) {
    api("employees/" + encodeURIComponent(employee.employee_code), {
      method: "PUT", body: JSON.stringify({name:employee.name, phone:employee.phone, email:employee.email, active:toggle.dataset.active !== "1"})
    }).then(async () => {
      await Promise.all([loadEmployees(), loadAnalytics(), loadComplaints()]);
      showToast(employee.name + (toggle.dataset.active === "1" ? " deactivated." : " activated."));
    }).catch((error) => showToast(error.message));
    return;
  }
  editingEmployeeCode = employee.employee_code;
  const form = $("#employeeForm");
  form.reset();
  form.elements.name.value = employee.name;
  form.elements.phone.value = employee.phone;
  form.elements.email.value = employee.email || "";
  form.elements.password.value = "";
  form.elements.password.required = false;
  $("#employeeDialogTitle").textContent = "Edit " + employee.employee_code;
  $("#employeeSubmit").textContent = "Save employee";
  $("#employeePasswordHelp").textContent = "Leave blank to keep it. A new temporary password makes the employee set up their login again.";
  $("#employeeError").textContent = "";
  $("#employeeDialog").showModal();
});
$("#employeeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  const creating = !editingEmployeeCode;
  try {
    const employee = await api(creating ? "employees" : "employees/" + encodeURIComponent(editingEmployeeCode), {
      method: creating ? "POST" : "PUT", body: JSON.stringify(data)
    });
    $("#employeeDialog").close();
    form.reset();
    editingEmployeeCode = null;
    await Promise.all([loadEmployees(), loadAnalytics(), loadComplaints()]);
    showToast(creating ? employee.name + " added as " + employee.employee_code + "." : employee.name + " updated.");
  } catch (error) { $("#employeeError").textContent = error.message; }
});
$("#complaintRows").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-save-complaint]");
  if (!button) return;
  const id = button.dataset.saveComplaint;
  const row = button.closest("tr");
  const data = {
    status: row.querySelector("[data-complaint-status]").value,
    assignedEmployeeId: row.querySelector("[data-complaint-assignee]").value,
    internalNote: row.querySelector("[data-complaint-note]").value
  };
  try {
    await api("complaints/" + id, {method:"PATCH", body:JSON.stringify(data)});
    await Promise.all([loadComplaints(), loadAnalytics()]);
    showToast("Complaint updated.");
  } catch (error) { showToast(error.message); }
});
["branchDialog", "notificationDialog", "accountDialog"].forEach((id) => {
  const target = $("#" + id);
  target.addEventListener("click", (event) => { if (event.target === target) target.close(); });
});

initializeApp();
