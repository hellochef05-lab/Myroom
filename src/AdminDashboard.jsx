import { apiFetch, readLocalJson } from "./appRequests.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { adminViewFromHash, adminViewTitles, navigateAdminView } from "./adminNavigation.js";
import "./App.css";

const inputClass = "admin-field";

const adminInputStyle = {
  width: "100%",
  minHeight: 44,
  borderRadius: 12,
  border: "1px solid #d1d5db",
  background: "#fff",
  padding: "10px 12px",
  fontSize: 14,
  outline: "none",
  color: "#0f172a",
  boxSizing: "border-box",
  marginBottom: 10,
};

function formatDate(value) {
  if (!value) return "N/A";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString();
}

function formatDateTime(value, timeZone) {
  if (!value) return "N/A";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  if (timeZone) {
    const options = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
    try {
      return date.toLocaleString(undefined, { ...options, timeZone });
    } catch {
      return date.toLocaleString(undefined, { ...options, timeZone: "UTC" });
    }
  }
  return date.toLocaleString();
}

function deviceType(deviceName = "") {
  const value = String(deviceName).toLowerCase();
  if (/iphone|ipad|ios/.test(value)) return "iOS";
  if (/android/.test(value)) return "Android";
  if (/macintosh|mac os|macbook/.test(value)) return "Mac";
  if (/windows/.test(value)) return "Windows";
  if (/linux/.test(value)) return "Linux";
  return "Other";
}

function StatCard({ label, value, accent, onClick, subtitle }) {
  return (
    <button
      type="button"
      className="admin-stat-card"
      style={{ "--accent": accent }}
      onClick={onClick}
    >
      <span className="admin-stat-value">{value}</span>
      <span className="admin-stat-label">{label}</span>
      {subtitle ? <span className="admin-stat-subtitle">{subtitle}</span> : null}
    </button>
  );
}

function EmptyState({ children }) {
  return <div className="admin-empty">{children}</div>;
}

export default function AdminDashboard({ API_BASE, onBack }) {
  const [adminPin, setAdminPin] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [engineSaving, setEngineSaving] = useState(false);
  const [engineWarning, setEngineWarning] = useState("");
  const [isAdminOnline, setIsAdminOnline] = useState(() => navigator.onLine);
  const [activeView, setActiveView] = useState(() => adminViewFromHash(window.location.hash));
  const headingRef = useRef(null);
  const showOverview = activeView === "overview";
  const [search, setSearch] = useState("");
  const [appErrors, setAppErrors] = useState([]);
  const [appErrorsNotice, setAppErrorsNotice] = useState("");
  const [seenAppErrorsAt, setSeenAppErrorsAt] = useState(() => Number(readLocalJson("sayup_admin_app_errors_seen", 0)) || 0);
  const lastAppErrorAt = appErrors[0]?.lastSeenAt || 0;
  const unreadAppErrors = activeView === "app_errors" ? 0 : appErrors.filter(entry => entry.lastSeenAt > seenAppErrorsAt).length;
  const [seenAlertsAt, setSeenAlertsAt] = useState(() => Number(readLocalJson("sayup_admin_alerts_seen_at", 0)) || 0);

  const [dashboard, setDashboard] = useState({
    totalUsers: 0,
    onlineNow: 0,
    joinedThisWeek: 0,
    countries: 0,
    activeUsers: 0,
    expiredUsers: 0,
    pendingPayments: 0,
    openSupport: 0,
    closedSupport: 0,
    totalRooms: 0,
    totalDevices: 0,
    topCountries: [],
    deviceSummary: [],
  });

  const [users, setUsers] = useState([]);
  const [devices, setDevices] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [savingRoomCalls, setSavingRoomCalls] = useState({});
  const [payments, setPayments] = useState([]);
  const [support, setSupport] = useState([]);
  const [plans, setPlans] = useState(() => {
    const savedPlans = readLocalJson("sayup_public_plans", []);
    return Array.isArray(savedPlans) ? savedPlans : [];
  });
  const [currencySettings, setCurrencySettings] = useState({
    currencyCode: "AED",
    currencyName: "UAE Dirham",
  });
  const [userDrafts, setUserDrafts] = useState({});
  const [planDrafts, setPlanDrafts] = useState({});
  const [replyDrafts, setReplyDrafts] = useState({});
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState([]);
  const [selectedRoomIds, setSelectedRoomIds] = useState([]);
  const [adminDeleteKey, setAdminDeleteKey] = useState("");
  const accessAlerts = dashboard.accessAlerts || [];
  const latestAlertAt = Date.parse(accessAlerts[0]?.createdAt) || 0;
  const unreadAlerts = activeView === "access_alerts" ? 0 : accessAlerts.filter(alert =>
    Date.parse(alert.createdAt) > seenAlertsAt,
  ).length;

  const markAlertsSeen = useCallback(() => {
    if (!latestAlertAt) return;
    setSeenAlertsAt(current => Math.max(current, latestAlertAt));
    try {
      const stored = Number(readLocalJson("sayup_admin_alerts_seen_at", 0)) || 0;
      if (latestAlertAt > stored) localStorage.setItem("sayup_admin_alerts_seen_at", String(latestAlertAt));
    } catch { /* Keep the current session's value. */ }
  }, [latestAlertAt]);

  useEffect(() => {
    const restoreView = () => {
      const nextView = adminViewFromHash(window.location.hash);
      if (activeView === "access_alerts" || nextView === "access_alerts") markAlertsSeen();
      setActiveView(nextView);
    };
    window.addEventListener("popstate", restoreView);
    window.addEventListener("hashchange", restoreView);
    return () => {
      window.removeEventListener("popstate", restoreView);
      window.removeEventListener("hashchange", restoreView);
    };
  }, [activeView, markAlertsSeen]);

  useLayoutEffect(() => {
    if (!authenticated) return;
    window.scrollTo({ top: 0, behavior: "instant" });
    headingRef.current?.focus({ preventScroll: true });
  }, [authenticated, activeView]);

  const headers = useMemo(
    () => ({
      "Content-Type": "application/json",
      "x-admin-pin": adminPin,
    }),
    [adminPin]
  );

  useEffect(() => {
    const handleOnline = () => setIsAdminOnline(true);
    const handleOffline = () => setIsAdminOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!authenticated || !isAdminOnline) return;
    const controller = new AbortController();
    let running = false;
    async function refresh() {
      if (running || controller.signal.aborted) return;
      running = true;
      try {
        const response = await fetch(`${API_BASE}/api/admin/app-errors`, {
          headers, signal: controller.signal, cache: "no-store",
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setAppErrorsNotice(data.error || "App errors are temporarily unavailable.");
          return;
        }
        setAppErrors(Array.isArray(data.errors) ? data.errors : []);
        setAppErrorsNotice("");
      } catch {
        if (!controller.signal.aborted) setAppErrorsNotice("App errors are temporarily unavailable.");
      } finally { running = false; }
    }
    void refresh();
    const interval = setInterval(refresh, 30000);
    return () => { controller.abort(); clearInterval(interval); };
  }, [authenticated, isAdminOnline, API_BASE, headers]);

  useEffect(() => {
    if (activeView !== "app_errors" || !lastAppErrorAt || lastAppErrorAt <= seenAppErrorsAt) return;
    setSeenAppErrorsAt(lastAppErrorAt);
    try { localStorage.setItem("sayup_admin_app_errors_seen", String(lastAppErrorAt)); } catch { /* Session still works. */ }
  }, [activeView, lastAppErrorAt, seenAppErrorsAt]);

  async function request(path, options = {}) {
    if (!navigator.onLine) {
      const offlineError = new Error(
        "Admin is offline. Restore the internet connection and try again.",
      );
      offlineError.code = "ADMIN_OFFLINE";
      throw offlineError;
    }

    const response = await apiFetch(
      `${API_BASE}${path}`,
      {
        ...options,
        headers: {
          ...headers,
          ...(options.headers || {}),
        },
      },
      { retries: 1, timeoutMs: 30000 },
    );

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || "Request failed");
    }
    return data;
  }

  async function updateEngine(enabled) {
    if (engineSaving) return;
    if (!enabled && dashboard.engineEnabled && !window.confirm("Turn off Sayup? The public link will close and active calls will end.")) return;
    setEngineSaving(true);
    setEngineWarning("");
    try {
      const result = await request("/api/admin/engine", { method: "PUT", body: JSON.stringify({ enabled }) });
      setDashboard(current => ({ ...current, engineEnabled: result.enabled }));
      setEngineWarning(result.warning || "");
    } catch (error) {
      setEngineWarning(error.message);
      void request("/api/admin/dashboard").then(setDashboard).catch(() => {});
    } finally {
      setEngineSaving(false);
    }
  }

  function buildUserDrafts(nextUsers) {
    setUserDrafts(
      nextUsers.reduce((acc, user) => {
        acc[user.id] = {
          username: user.username || "",
          contact: user.contact || "",
          accessKey: user.accessKey || "",
          subscriptionEnd: user.subscriptionEnd || "",
          deviceLimit: user.deviceLimit || 2,
          status: user.status || "active",
          subscriptionStatus: user.subscriptionStatus || "active",
        };
        return acc;
      }, {})
    );
  }

  async function loadAll() {
    if (!adminPin.trim()) {
      alert("Enter admin PIN");
      return;
    }

    if (!navigator.onLine) {
      setIsAdminOnline(false);
      alert("Admin is offline. In Chrome DevTools, change Offline to No throttling, then try again.");
      return;
    }

    setLoading(true);
    try {
      const [dashboardData, usersData, devicesData, roomsData, paymentsData, supportData, plansData, paymentSettingsData] =
        await Promise.all([
          request("/api/admin/dashboard"),
          request("/api/admin/users"),
          request("/api/admin/devices"),
          request("/api/admin/rooms"),
          request("/api/admin/payments"),
          request("/api/admin/support"),
          request("/api/plans"),
          request("/api/payment-settings"),
        ]);

      const nextUsers = Array.isArray(usersData) ? usersData : [];
      const nextPlans = Array.isArray(plansData) ? plansData : [];

      setDashboard(dashboardData);
      setUsers(nextUsers);
      setDevices(Array.isArray(devicesData) ? devicesData : []);
      setRooms(Array.isArray(roomsData) ? roomsData : []);
      setPayments(Array.isArray(paymentsData) ? paymentsData : []);
      setSupport(Array.isArray(supportData) ? supportData : []);
      setPlans(nextPlans);
      setCurrencySettings({
        currencyCode: paymentSettingsData.currencyCode || "AED",
        currencyName: paymentSettingsData.currencyName || "UAE Dirham",
      });
      setSelectedUserIds([]);
      setSelectedDeviceIds([]);
      setSelectedRoomIds([]);
      buildUserDrafts(nextUsers);
      setPlanDrafts(
        nextPlans.reduce((acc, plan) => {
          acc[plan.id] = {
            name: plan.name || "",
            price: plan.price ?? 0,
            days: plan.days ?? 30,
            active: plan.active !== false,
          };
          return acc;
        }, {})
      );
      setAuthenticated(true);
    } catch (error) {
      if (error?.code !== "ADMIN_OFFLINE") setAuthenticated(false);
      alert(error.message || "Failed to load admin data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!authenticated) return undefined;
    const refreshDashboard = () => {
      if (!navigator.onLine || document.hidden) return;
      request("/api/admin/dashboard")
        .then(setDashboard)
        .catch(() => {});
    };
    const id = setInterval(refreshDashboard, 30000);
    document.addEventListener("visibilitychange", refreshDashboard);
    window.addEventListener("online", refreshDashboard);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", refreshDashboard);
      window.removeEventListener("online", refreshDashboard);
    };
    // request uses the current PIN already listed above; recreating the timer on
    // every render would make the dashboard refresh unstable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, adminPin]);

  const normalizedSearch = search.trim().toLowerCase();

  const filteredUsers = users.filter((user) => {
    if (!normalizedSearch) return true;
    return [user.username, user.contact, user.accessKey, user.subscriptionStatus, user.status]
      .some((value) => String(value || "").toLowerCase().includes(normalizedSearch));
  });

  const onlineUsers = users.filter((user) => user.isOnline);
  const joinedThisWeekUsers = users.filter((user) => user.joinedThisWeek);
  const expiredUsers = users.filter((user) => user.subscriptionStatus === "expired");
  const activeUsers = users.filter(
    (user) => user.status === "active" && user.subscriptionStatus !== "expired"
  );
  const pendingPayments = payments.filter((payment) => payment.status === "pending");
  const openSupport = support.filter(
    (ticket) => !["closed", "solved", "archived"].includes(ticket.status)
  );
  const closedSupport = support.filter(
    (ticket) => ticket.status === "closed"
  );

  async function saveUser(userId) {
    const draft = userDrafts[userId];
    if (!draft) return;
    try {
      await request(`/api/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...draft,
          deviceLimit: Number(draft.deviceLimit) || 2,
        }),
      });
      await loadAll();
      alert("User updated");
    } catch (error) {
      alert(error.message);
    }
  }

  async function extendUser(userId, days) {
    try {
      await request(`/api/admin/users/${userId}/extend`, {
        method: "POST",
        body: JSON.stringify({ days }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function removeDevice(deviceId) {
    if (!window.confirm("Delete this device permanently? The device will disappear immediately and may log in again if the Access Key still has space.")) return;
    try {
      await request(`/api/admin/devices/${encodeURIComponent(deviceId)}`, {
        method: "DELETE",
      });
      setDevices((current) => current.filter((device) => device.id !== deviceId));
      setSelectedDeviceIds((current) => current.filter((id) => id !== deviceId));
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  function toggleDeviceSelection(deviceId) {
    setSelectedDeviceIds((current) =>
      current.includes(deviceId)
        ? current.filter((id) => id !== deviceId)
        : [...current, deviceId]
    );
  }

  function toggleAllDevices() {
    const ids = devices.map((device) => device.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedDeviceIds.includes(id));
    setSelectedDeviceIds(allSelected ? [] : ids);
  }

  async function deleteSelectedDevices() {
    if (!selectedDeviceIds.length) {
      alert("Select at least one device");
      return;
    }
    if (!window.confirm(`Delete ${selectedDeviceIds.length} selected device(s) permanently?`)) return;
    try {
      await request("/api/admin/devices/delete-multiple", {
        method: "POST",
        body: JSON.stringify({ deviceIds: selectedDeviceIds }),
      });
      setDevices((current) => current.filter((device) => !selectedDeviceIds.includes(device.id)));
      setSelectedDeviceIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteAllDevices() {
    if (!devices.length) return;
    if (!adminDeleteKey.trim()) {
      alert("Enter the Admin Delete Key first");
      return;
    }
    if (!window.confirm(`Delete all ${devices.length} devices permanently?`)) return;
    try {
      await request("/api/admin/devices/delete-all", {
        method: "POST",
        headers: { "x-admin-key": adminDeleteKey.trim() },
        body: JSON.stringify({ adminDeleteKey: adminDeleteKey.trim() }),
      });
      setDevices([]);
      setSelectedDeviceIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function toggleRoomCalls(room) {
    setSavingRoomCalls(current => ({ ...current, [room.id]: true }));
    try {
      const { callsEnabled } = await request(`/api/admin/rooms/${encodeURIComponent(room.id)}/calls`, {
        method: "PATCH",
        body: JSON.stringify({ callsEnabled: room.callsEnabled === false }),
      });
      setRooms(current => current.map(item => item.id === room.id ? { ...item, callsEnabled } : item));
    } catch (error) {
      alert(error.message);
    } finally {
      setSavingRoomCalls(current => ({ ...current, [room.id]: false }));
    }
  }

  async function deleteRoom(roomId) {
    if (!window.confirm(`Delete room ${roomId}?`)) return;
    try {
      await request(`/api/admin/rooms/${encodeURIComponent(roomId)}`, {
        method: "DELETE",
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  function toggleRoomSelection(roomId) {
    setSelectedRoomIds((current) =>
      current.includes(roomId)
        ? current.filter((id) => id !== roomId)
        : [...current, roomId]
    );
  }

  function toggleAllRooms() {
    const ids = rooms.map((room) => room.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedRoomIds.includes(id));
    setSelectedRoomIds(allSelected ? [] : ids);
  }

  async function deleteSelectedRooms() {
    if (!selectedRoomIds.length) {
      alert("Select at least one room");
      return;
    }
    if (!window.confirm(`Delete ${selectedRoomIds.length} selected room(s)? Their Stream channels and messages will also be deleted.`)) return;
    try {
      await request("/api/admin/rooms/delete-multiple", {
        method: "POST",
        body: JSON.stringify({ roomIds: selectedRoomIds }),
      });
      setRooms((current) => current.filter((room) => !selectedRoomIds.includes(room.id)));
      setSelectedRoomIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteAllRooms() {
    if (!rooms.length) return;
    if (!adminDeleteKey.trim()) {
      alert("Enter the Admin Delete Key first");
      return;
    }
    if (!window.confirm(`Delete all ${rooms.length} rooms across every Access Key? Stream channels and messages will also be deleted.`)) return;
    try {
      await request("/api/admin/rooms/delete-all", {
        method: "POST",
        headers: { "x-admin-key": adminDeleteKey.trim() },
        body: JSON.stringify({ adminDeleteKey: adminDeleteKey.trim() }),
      });
      setRooms([]);
      setSelectedRoomIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  function toggleUserSelection(userId) {
    setSelectedUserIds((current) =>
      current.includes(userId)
        ? current.filter((id) => id !== userId)
        : [...current, userId]
    );
  }

  function toggleAllVisibleUsers() {
    const ids = userListForView.map((user) => user.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedUserIds.includes(id));
    setSelectedUserIds(allSelected ? [] : ids);
  }

  async function deleteSelectedUsers() {
    if (!selectedUserIds.length) {
      alert("Select at least one user");
      return;
    }
    if (!window.confirm(
      `Delete ${selectedUserIds.length} selected user(s)? Their Access Keys, rooms, Stream channels, devices and support records will also be deleted.`
    )) return;
    try {
      await request("/api/admin/users/delete-multiple", {
        method: "POST",
        body: JSON.stringify({ userIds: selectedUserIds }),
      });
      setUsers((current) => current.filter((user) => !selectedUserIds.includes(user.id)));
      setSelectedUserIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteOneUser(userId, username) {
    if (!window.confirm(`Delete ${username || "this user"}? Their Access Key, devices, rooms, Stream channels and support records will also be deleted.`)) return;
    try {
      await request(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      setUsers((current) => current.filter((user) => user.id !== userId));
      setSelectedUserIds((current) => current.filter((id) => id !== userId));
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteAllUsers() {
    if (!users.length) return;
    if (!adminDeleteKey.trim()) {
      alert("Enter the Admin Delete Key first");
      return;
    }
    if (!window.confirm(`Delete all ${users.length} users? This also deletes all Access Keys, devices, rooms, Stream channels and support records.`)) return;
    try {
      await request("/api/admin/users/delete-all", {
        method: "POST",
        headers: { "x-admin-key": adminDeleteKey.trim() },
        body: JSON.stringify({ adminDeleteKey: adminDeleteKey.trim() }),
      });
      setUsers([]);
      setDevices([]);
      setRooms([]);
      setSelectedUserIds([]);
      setSelectedDeviceIds([]);
      setSelectedRoomIds([]);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function approvePayment(paymentId) {
    if (!window.confirm("Approve payment and generate Access Key?")) return;
    try {
      const result = await request(`/api/admin/payments/${paymentId}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      alert(`Approved. Access Key: ${result.accessKey || result.user?.accessKey}`);
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function rejectPayment(paymentId) {
    const reason = window.prompt("Rejection reason", "Payment not verified");
    if (reason === null) return;
    try {
      await request(`/api/admin/payments/${paymentId}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function replySupport(requestId) {
    const message = String(replyDrafts[requestId] || "").trim();
    if (!message) {
      alert("Write a reply first");
      return;
    }
    try {
      await request(`/api/admin/support/${requestId}/reply`, {
        method: "POST",
        body: JSON.stringify({ message }),
      });
      setReplyDrafts((current) => ({ ...current, [requestId]: "" }));
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function updateTicketStatus(requestId, status) {
    try {
      await request(`/api/admin/support/${requestId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function savePlan(planId) {
    const draft = planDrafts[planId];
    if (!draft) return;
    try {
      await request(`/api/admin/plans/${planId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: draft.name,
          price: Number(draft.price),
          days: Number(draft.days),
          active: Boolean(draft.active),
        }),
      });
      await loadAll();
    } catch (error) {
      alert(error.message);
    }
  }

  async function saveCurrencySettings() {
    const currencyCode = currencySettings.currencyCode.trim().toUpperCase();
    const currencyName = currencySettings.currencyName.trim();

    if (!currencyCode || !currencyName) {
      alert("Enter a 3-letter currency code and the currency name");
      return;
    }

    try {
      const result = await request("/api/admin/payment-settings", {
        method: "PATCH",
        body: JSON.stringify({ currencyCode, currencyName }),
      });
      setCurrencySettings({
        currencyCode: result.currencyCode,
        currencyName: result.currencyName,
      });
      alert("Currency updated everywhere");
    } catch (error) {
      alert(error.message);
    }
  }

  function openView(view) {
    if (view === activeView) return;
    if (view === "access_alerts" || activeView === "access_alerts") markAlertsSeen();
    const nextView = navigateAdminView(window, view);
    if (nextView) setActiveView(nextView);
  }

  const userListForView =
    activeView === "online"
      ? onlineUsers
      : activeView === "joined"
        ? joinedThisWeekUsers
        : activeView === "expired"
          ? expiredUsers
          : activeView === "active"
            ? activeUsers
            : filteredUsers;

  return (
    <div className="admin-page-shell">
      <main className="admin-dashboard">
        <header className="admin-topbar">
          <h1 id="admin-page-heading" ref={headingRef} tabIndex={-1}>
            {authenticated ? adminViewTitles[activeView] : adminViewTitles.overview}
          </h1>
          <button type="button" className="admin-back-button" onClick={showOverview ? onBack : () => openView("overview")}>
            {showOverview ? "Back to App" : "Back to dashboard"}
          </button>
        </header>

        {!isAdminOnline && (
          <div className="admin-offline-notice" role="alert">
            <strong>Admin is offline.</strong>
            <span>Restore the connection, or change Chrome DevTools from Offline to No throttling.</span>
          </div>
        )}

        <section className="admin-login-panel">
          <input
            type="password"
            value={adminPin}
            onChange={(event) => setAdminPin(event.target.value)}
            placeholder="Admin PIN"
            onKeyDown={(event) => {
              if (event.key === "Enter") loadAll();
            }}
          />
          <button type="button" onClick={loadAll} disabled={loading || !isAdminOnline}>
            {!isAdminOnline
              ? "Offline"
              : loading
                ? "Loading..."
                : authenticated
                  ? "Refresh Data"
                  : "Open Dashboard"}
          </button>
        </section>

        {authenticated && showOverview && (
          <>
            <section className="admin-login-panel" aria-label="Sayup Engine">
              <div>
                <strong>Engine {dashboard.engineEnabled === undefined ? "status unavailable" : dashboard.engineEnabled ? "on" : "off"}</strong>
                {engineWarning && <p role="status">{engineWarning}</p>}
              </div>
              <button type="button" disabled={engineSaving || !isAdminOnline || dashboard.engineEnabled === undefined}
                onClick={() => updateEngine(!dashboard.engineEnabled)}>
                {engineSaving ? "Saving…" : dashboard.engineEnabled === false ? "Turn engine on" : "Turn engine off"}
              </button>
              {engineWarning && dashboard.engineEnabled === false && (
                <button type="button" disabled={engineSaving} onClick={() => updateEngine(false)}>Retry shutdown</button>
              )}
            </section>
            <section className="admin-stat-grid">
              <StatCard label="Access alerts" value={accessAlerts.length} accent="#0f766e"
                onClick={() => openView("access_alerts")}
                subtitle={<span role="status">{unreadAlerts ? `${unreadAlerts} new` : "Login and sign-up"}</span>} />
              <StatCard label="Total users" value={dashboard.totalUsers} accent="#27c3cf" onClick={() => openView("users")} />
              <StatCard label="Online now" value={dashboard.onlineNow} accent="#36b875" onClick={() => openView("online")} />
              <StatCard label="Joined this week" value={dashboard.joinedThisWeek} accent="#ff765a" onClick={() => openView("joined")} />
              <StatCard label="Countries" value={dashboard.countries} accent="#9468db" onClick={() => openView("countries")} />
              <StatCard label="Active users" value={dashboard.activeUsers} accent="#3b82f6" onClick={() => openView("active")} />
              <StatCard label="Expired users" value={dashboard.expiredUsers} accent="#ef4444" onClick={() => openView("expired")} />
              <StatCard label="Rooms" value={dashboard.totalRooms} accent="#f59e0b" onClick={() => openView("rooms")} />
              <StatCard label="Devices" value={dashboard.totalDevices} accent="#14b8a6" onClick={() => openView("devices")} />
              <StatCard label="Pending payments" value={dashboard.pendingPayments} accent="#8b5cf6" onClick={() => openView("payments")} />
              <StatCard label="Currency" value={currencySettings.currencyCode} accent="#b58a48" onClick={() => openView("currency")} />
              <StatCard label="Open support" value={dashboard.openSupport} accent="#ec4899" onClick={() => openView("support")} />
              <StatCard label="Closed tickets" value={dashboard.closedSupport || 0} accent="#64748b" onClick={() => openView("closed_support")} />
            </section>

            <section className="admin-overview-grid">
              <button className="admin-overview-card" type="button" onClick={() => openView("countries")}>
                <div className="admin-card-heading"><h2>Top countries</h2><span>{dashboard.totalUsers} located</span></div>
                {(dashboard.topCountries || []).length ? dashboard.topCountries.map((item) => (
                  <div className="admin-progress-row" key={item.country}>
                    <strong>{item.country || "Unknown"}</strong>
                    <span className="admin-progress-track"><span style={{ width: `${Math.max(8, item.percentage || 0)}%` }} /></span>
                    <em>{item.count}</em>
                  </div>
                )) : <EmptyState>No country data yet.</EmptyState>}
              </button>

              <button className="admin-overview-card" type="button" onClick={() => openView("devices")}>
                <div className="admin-card-heading"><h2>Devices</h2><span>Latest login</span></div>
                {(dashboard.deviceSummary || []).length ? dashboard.deviceSummary.map((item) => (
                  <div className="admin-progress-row" key={item.type}>
                    <strong>{item.type}</strong>
                    <span className="admin-progress-track"><span style={{ width: `${Math.max(8, item.percentage || 0)}%` }} /></span>
                    <em>{item.count}</em>
                  </div>
                )) : <EmptyState>No device data yet.</EmptyState>}
              </button>
            </section>

            <nav className="admin-quick-nav" aria-label="Admin sections">
              <button onClick={() => openView("access_alerts")}>Access alerts</button>
              <button onClick={() => openView("app_errors")}>
                App errors{unreadAppErrors ? ` (${unreadAppErrors} new)` : ""}
              </button>
              <button onClick={() => openView("users")}>Users</button>
              <button onClick={() => openView("devices")}>Devices</button>
              <button onClick={() => openView("rooms")}>Rooms</button>
              <button onClick={() => openView("payments")}>Payments</button>
              <button onClick={() => openView("support")}>Open Support</button>
              <button onClick={() => openView("closed_support")}>Closed Tickets</button>
              <button onClick={() => openView("plans")}>Plans</button>
              <button onClick={() => openView("currency")}>Currency</button>
            </nav>
          </>
        )}

        {authenticated && !showOverview && (
            <section className="admin-detail-panel" aria-labelledby="admin-page-heading">
              {["users", "online", "joined", "active", "expired"].includes(activeView) && (
                <div className="admin-detail-heading">
                  <input aria-label="Search users" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, contact or Access Key" />
                </div>
              )}

              {activeView === "app_errors" && (
                <div className="admin-record-list">
                  <p>Repeated errors are grouped by type. No chat content or account details are collected.</p>
                  {appErrorsNotice && <p role="status">{appErrorsNotice}</p>}
                  {appErrors.length ? appErrors.map(entry => (
                    <article className="admin-user-card" key={entry.code}>
                      <div className="admin-user-card-top">
                        <div>
                          <h3>{entry.label}</h3>
                          <p>Last seen {formatDateTime(entry.lastSeenAt)}</p>
                        </div>
                        <span className="admin-status danger">{entry.count} report{entry.count === 1 ? "" : "s"}</span>
                      </div>
                    </article>
                  )) : !appErrorsNotice && <EmptyState>No recent app errors.</EmptyState>}
                </div>
              )}

              {activeView === "access_alerts" && (
                <div className="admin-record-list">
                  {accessAlerts.length ? accessAlerts.map((entry) => (
                    <article className="admin-user-card" key={entry.id}>
                      <div className="admin-user-card-top">
                        <div>
                          <h3>{entry.displayName}</h3>
                          <p>{entry.type === "signup" ? "Sign-up request" : "Login attempt"}</p>
                        </div>
                        <span className={`admin-status ${entry.type === "signup" ? "warning" : entry.allowed ? "success" : "danger"}`}>
                          {entry.type === "signup" ? "Submitted" : entry.allowed ? "Access granted" : "Access denied"}
                        </span>
                      </div>
                      <div className="admin-meta-grid">
                        <span>{formatDateTime(entry.createdAt, entry.timezone || "UTC")}</span>
                        <span>{entry.country || "Country unavailable"}</span>
                        {entry.type === "signup" ? (
                          <>
                            {entry.contact && <span style={{ overflowWrap: "anywhere" }}>{entry.contact}</span>}
                            {entry.planName && <span>{entry.planName}</span>}
                          </>
                        ) : entry.roomCode && <span>Room {entry.roomCode}</span>}
                      </div>
                    </article>
                  )) : <EmptyState>{dashboard.accessAlertsEnabled === false
                    ? "Set a custom Admin PIN to view access alerts."
                    : "No recent access alerts."}</EmptyState>}
                </div>
              )}

              {["users", "online", "joined", "active", "expired", "devices", "rooms"].includes(activeView) && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) auto",
                    gap: 10,
                    marginBottom: 16,
                    padding: 14,
                    borderRadius: 14,
                    background: "#fff7ed",
                    border: "1px solid #fed7aa",
                  }}
                >
                  <input
                    type="password"
                    value={adminDeleteKey}
                    onChange={(event) => setAdminDeleteKey(event.target.value)}
                    placeholder="Admin Delete Key — required only for Delete All"
                    style={{ ...adminInputStyle, marginBottom: 0 }}
                  />
                  <span style={{ alignSelf: "center", color: "#9a3412", fontWeight: 800, fontSize: 12 }}>
                    Permanent actions
                  </span>
                </div>
              )}

              {["users", "online", "joined", "active", "expired"].includes(activeView) && (
                <div className="admin-record-list">
                  <div className="admin-actions" style={{ marginBottom: 14 }}>
                    <button type="button" className="secondary" onClick={toggleAllVisibleUsers}>
                      {userListForView.length > 0 && userListForView.every((user) => selectedUserIds.includes(user.id)) ? "Clear selection" : "Select all visible"}
                    </button>
                    <button type="button" className="danger-button" disabled={!selectedUserIds.length} onClick={deleteSelectedUsers}>
                      Delete selected users ({selectedUserIds.length})
                    </button>
                    <button type="button" className="danger-button" disabled={!users.length} onClick={deleteAllUsers}>
                      Delete all users ({users.length})
                    </button>
                  </div>
                  {userListForView.length ? userListForView.map((user) => {
                    const draft = userDrafts[user.id] || {};
                    return (
                      <article className="admin-user-card" key={user.id}>
                        <div className="admin-user-card-top">
                          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, marginRight: 12 }}>
                            <input type="checkbox" checked={selectedUserIds.includes(user.id)} onChange={() => toggleUserSelection(user.id)} />
                            Select
                          </label>
                          <div>
                            <h3>{user.username || "Unnamed user"}</h3>
                            <p>Access Key: <strong>{user.accessKey}</strong></p>
                          </div>
                          <span className={`admin-status ${user.subscriptionStatus === "expired" || user.status === "blocked" ? "danger" : "success"}`}>
                            {user.status === "blocked" ? "Blocked" : user.subscriptionStatus || "active"}
                          </span>
                        </div>

                        <div className="admin-edit-grid">
                          <label>Username<input className={inputClass} value={draft.username || ""} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], username: e.target.value } }))} /></label>
                          <label>Contact<input className={inputClass} value={draft.contact || ""} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], contact: e.target.value } }))} /></label>
                          <label>Access Key<input className={inputClass} value={draft.accessKey || ""} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], accessKey: e.target.value } }))} /></label>
                          <label>Expiry<input className={inputClass} type="date" value={String(draft.subscriptionEnd || "").slice(0, 10)} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], subscriptionEnd: e.target.value } }))} /></label>
                          <label>Device limit<input className={inputClass} type="number" min="1" value={draft.deviceLimit || 2} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], deviceLimit: e.target.value } }))} /></label>
                          <label>Account status<select className={inputClass} value={draft.status || "active"} onChange={(e) => setUserDrafts((current) => ({ ...current, [user.id]: { ...current[user.id], status: e.target.value } }))}><option value="active">Active</option><option value="blocked">Blocked</option></select></label>
                        </div>

                        <div className="admin-meta-grid">
                          <span>Joined: {formatDate(user.createdAt)}</span>
                          <span>Last login: {formatDateTime(user.lastLoginAt)}</span>
                          <span>Country: {user.country || "Unknown"}</span>
                          <span>Devices: {user.devicesUsed || 0}/{user.deviceLimit || 2}</span>
                          <span>Rooms: {user.roomsCount || 0}</span>
                          <span>{user.isOnline ? "Online now" : "Offline"}</span>
                        </div>

                        <div className="admin-actions">
                          <button onClick={() => saveUser(user.id)}>Save changes</button>
                          <button className="secondary" onClick={() => extendUser(user.id, 30)}>+1 month</button>
                          <button className="secondary" onClick={() => extendUser(user.id, 90)}>+3 months</button>
                          <button className="secondary" onClick={() => extendUser(user.id, 365)}>+1 year</button>
                          <button className="danger-button" onClick={() => deleteOneUser(user.id, user.username)}>Delete user</button>
                        </div>
                      </article>
                    );
                  }) : <EmptyState>No matching users.</EmptyState>}
                </div>
              )}

              {activeView === "countries" && (
                <div className="admin-table-wrap"><table><thead><tr><th>Country</th><th>Users</th><th>Percentage</th></tr></thead><tbody>{(dashboard.topCountries || []).map((item) => <tr key={item.country}><td>{item.country || "Unknown"}</td><td>{item.count}</td><td>{item.percentage || 0}%</td></tr>)}</tbody></table></div>
              )}

              {activeView === "devices" && (
                <div>
                  <div className="admin-actions" style={{ marginBottom: 14 }}>
                    <button type="button" className="secondary" onClick={toggleAllDevices}>
                      {devices.length > 0 && devices.every((device) => selectedDeviceIds.includes(device.id)) ? "Clear selection" : "Select all devices"}
                    </button>
                    <button type="button" className="danger-button" disabled={!selectedDeviceIds.length} onClick={deleteSelectedDevices}>
                      Delete selected ({selectedDeviceIds.length})
                    </button>
                    <button type="button" className="danger-button" disabled={!devices.length} onClick={deleteAllDevices}>
                      Delete all devices ({devices.length})
                    </button>
                  </div>
                  <div className="admin-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th><input type="checkbox" checked={devices.length > 0 && devices.every((device) => selectedDeviceIds.includes(device.id))} onChange={toggleAllDevices} /></th>
                          <th>User</th><th>Access Key</th><th>Type</th><th>Device</th><th>Country</th><th>Last login</th><th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {devices.map((device) => (
                          <tr key={device.id}>
                            <td><input type="checkbox" checked={selectedDeviceIds.includes(device.id)} onChange={() => toggleDeviceSelection(device.id)} /></td>
                            <td>{device.username || "Unknown"}</td>
                            <td>{device.accessKey}</td>
                            <td>{device.deviceType || deviceType(device.deviceName)}</td>
                            <td>{device.deviceName || "Unknown"}</td>
                            <td>{device.country || "Unknown"}</td>
                            <td>{formatDateTime(device.lastLoginAt)}</td>
                            <td><button className="table-danger" onClick={() => removeDevice(device.id)}>Delete</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeView === "rooms" && (
                <div>
                  <div className="admin-actions" style={{ marginBottom: 14 }}>
                    <button type="button" className="secondary" onClick={toggleAllRooms}>
                      {rooms.length > 0 && rooms.every((room) => selectedRoomIds.includes(room.id)) ? "Clear selection" : "Select all rooms"}
                    </button>
                    <button type="button" className="danger-button" disabled={!selectedRoomIds.length} onClick={deleteSelectedRooms}>
                      Delete selected ({selectedRoomIds.length})
                    </button>
                    <button type="button" className="danger-button" disabled={!rooms.length} onClick={deleteAllRooms}>
                      Delete all rooms ({rooms.length})
                    </button>
                  </div>
                  <div className="admin-table-wrap">
                    <table>
                      <thead><tr><th><input type="checkbox" checked={rooms.length > 0 && rooms.every((room) => selectedRoomIds.includes(room.id))} onChange={toggleAllRooms} /></th><th>Room</th><th>Owner</th><th>Access Key</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
                      <tbody>{rooms.map((room) => (
                        <tr key={room.id}>
                          <td><input type="checkbox" checked={selectedRoomIds.includes(room.id)} onChange={() => toggleRoomSelection(room.id)} /></td>
                          <td>
                            <div className="admin-room-name">{room.roomName || room.roomId}</div>
                            <button
                              type="button"
                              className="room-calls-toggle"
                              role="switch"
                              aria-label={`Calls for room ${room.roomName || room.roomId}`}
                              aria-checked={room.callsEnabled !== false}
                              disabled={Boolean(savingRoomCalls[room.id])}
                              onClick={() => toggleRoomCalls(room)}
                            >
                              {savingRoomCalls[room.id] ? "Saving…" : room.callsEnabled === false ? "Calls off" : "Calls on"}
                            </button>
                          </td>
                          <td>{room.username || room.ownerName || "Unknown"}</td>
                          <td>{room.accessKey}</td>
                          <td>{room.status || "active"}</td>
                          <td>{formatDate(room.createdAt)}</td>
                          <td><button className="table-danger" onClick={() => deleteRoom(room.id)}>Delete</button></td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeView === "payments" && (
                <div className="admin-record-list">{pendingPayments.length ? pendingPayments.map((payment) => <article className="admin-user-card" key={payment.id}><div className="admin-user-card-top"><div><h3>{payment.username}</h3><p>{payment.contact}</p></div><span className="admin-status warning">Pending</span></div><div className="admin-meta-grid"><span>Plan: {payment.planName}</span><span>Amount: {payment.currencyCode || currencySettings.currencyCode} {payment.amount}</span><span>UPI ref: {payment.upiReference}</span><span>Submitted: {formatDateTime(payment.createdAt)}</span></div><div className="admin-actions"><button onClick={() => approvePayment(payment.id)}>Approve & generate key</button><button className="danger-button" onClick={() => rejectPayment(payment.id)}>Reject</button></div></article>) : <EmptyState>No pending payments.</EmptyState>}</div>
              )}

              {["support", "closed_support"].includes(activeView) && (
                <div className="admin-record-list">
                  {(activeView === "closed_support" ? closedSupport : openSupport).length ?
                    (activeView === "closed_support" ? closedSupport : openSupport).map((ticket) => {
                      const isClosed = ["closed", "solved", "archived"].includes(ticket.status);
                      return (
                        <article className="admin-user-card" key={ticket.id}>
                          <div className="admin-user-card-top">
                            <div><h3>{ticket.issueType || "Support"}</h3><p>{ticket.username || ticket.guestName || "Guest"} · {ticket.accessKey || "Public"}</p></div>
                            <select className={inputClass} value={ticket.status || "open"} onChange={(e) => updateTicketStatus(ticket.id, e.target.value)}>
                              <option value="open">Open / Reopen</option>
                              <option value="in_progress">In progress</option>
                              <option value="waiting_for_user">Waiting for user</option>
                              <option value="solved">Solved</option>
                              <option value="closed">Closed</option>
                            </select>
                          </div>
                          <div className="admin-message-thread">{(ticket.messages || []).map((message) => <div className={message.senderType === "admin" ? "admin-message admin" : "admin-message"} key={message.id}><strong>{message.senderType === "admin" ? "Admin" : "User"}</strong><p>{message.message}</p><small>{formatDateTime(message.createdAt)}</small></div>)}</div>
                          {isClosed ? (
                            <div className="admin-empty">This ticket is closed. Reopen it to send a reply.</div>
                          ) : (
                            <>
                              <textarea className={inputClass} rows="3" value={replyDrafts[ticket.id] || ""} onChange={(e) => setReplyDrafts((current) => ({ ...current, [ticket.id]: e.target.value }))} placeholder="Reply to user" />
                              <div className="admin-actions"><button onClick={() => replySupport(ticket.id)}>Send reply</button></div>
                            </>
                          )}
                        </article>
                      );
                    }) : <EmptyState>{activeView === "closed_support" ? "No closed tickets." : "No open support tickets."}</EmptyState>}
                </div>
              )}

              {activeView === "plans" && (
                <div className="admin-record-list">{plans.map((plan) => { const draft = planDrafts[plan.id] || {}; return <article className="admin-user-card" key={plan.id}><h3>{plan.name}</h3><div className="admin-edit-grid"><label>Name<input className={inputClass} value={draft.name || ""} onChange={(e) => setPlanDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], name: e.target.value } }))} /></label><label>Price<input className={inputClass} type="number" value={draft.price ?? 0} onChange={(e) => setPlanDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], price: e.target.value } }))} /></label><label>Days<input className={inputClass} type="number" value={draft.days ?? 30} onChange={(e) => setPlanDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], days: e.target.value } }))} /></label></div><div className="admin-actions"><button onClick={() => savePlan(plan.id)}>Save plan</button></div></article>; })}</div>
              )}

              {activeView === "currency" && (
                <div className="admin-record-list">
                  <article className="admin-user-card">
                    <div className="admin-user-card-top">
                      <div>
                        <h3>Currency settings</h3>
                        <p>Used for plans, subscription screens, and new payment requests.</p>
                      </div>
                      <span className="admin-status success">{currencySettings.currencyCode}</span>
                    </div>
                    <div className="admin-edit-grid">
                      <label>
                        Currency code
                        <input
                          className={inputClass}
                          value={currencySettings.currencyCode}
                          maxLength={3}
                          placeholder="AED"
                          onChange={(event) => setCurrencySettings((current) => ({
                            ...current,
                            currencyCode: event.target.value,
                          }))}
                        />
                      </label>
                      <label>
                        Currency name
                        <input
                          className={inputClass}
                          value={currencySettings.currencyName}
                          maxLength={60}
                          placeholder="UAE Dirham"
                          onChange={(event) => setCurrencySettings((current) => ({
                            ...current,
                            currencyName: event.target.value,
                          }))}
                        />
                      </label>
                    </div>
                    <div className="admin-meta-grid">
                      <span>Preview: {currencySettings.currencyCode || "AED"} 99</span>
                      <span>{currencySettings.currencyName || "Currency name"}</span>
                    </div>
                    <div className="admin-actions">
                      <button type="button" onClick={saveCurrencySettings}>Save currency</button>
                    </div>
                  </article>
                </div>
              )}
            </section>
        )}

        {!authenticated && (
          <div className="admin-locked-state">
            <div>🔐</div>
            <h2>Enter the Admin PIN</h2>
            <p>The dashboard will load users, devices, rooms, payments and support data.</p>
          </div>
        )}
      </main>
    </div>
  );
}
