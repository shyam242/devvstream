"use client";

import dynamic from "next/dynamic";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Ticket3D from "./components/Ticket3D";
import MoneyAmount from "./components/MoneyAmount";
import CinematicExperience from "./components/CinematicExperience";
import type { VenueSeat } from "./components/Venue3D";
import { formatMoneyLabel } from "./currency";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const DEFAULT_EVENT_ID = "winter-concert";
const Venue3D = dynamic(() => import("./components/Venue3D"), {
  ssr: false,
  loading: () => <div className="venue-loading" role="status">Preparing the 3D venue…</div>
});

type User = { id: string; email: string; role: "customer" | "organizer"; name: string };
type Seat = VenueSeat;
type Hold = { holdId: string; eventId?: string; expiresAt: string; seats: string[] };
type Booking = {
  id: string;
  status: string;
  payable_poisha: number | string;
  created_at: string;
  paid_at: string | null;
  expires_at: string;
  can_cancel: boolean;
  ticket_ready: boolean;
  paymentUrl?: string | null;
  paymentAction?: string | null;
  payment_error?: string | null;
  seats: string[];
};
type CouponQuote = {
  couponCode: string;
  couponStatus: "NONE" | "INVALID_CODE" | "MINIMUM_NOT_MET" | "CUTOFF_PASSED" | "BETTER_DISCOUNT" | "APPLIED";
  price: {
    grossPoisha: number;
    earlyBirdPoisha: number;
    subtotalPoisha: number;
    discountPoisha: number;
    discountName: string | null;
    serviceFeePoisha: number;
    vatPoisha: number;
    payablePoisha: number;
  };
};
type OrganizerBooking = {
  id: string;
  status: string;
  payable_poisha: number | string;
  payment_error: string | null;
  email: string;
  name: string;
};
type OrganizerBookingsPage = {
  bookings: OrganizerBooking[];
  nextCursor: string | null;
};
type WaitlistEntry = {
  id: string;
  section: string;
  seat_count: number;
  status: string;
  created_at: string;
  offer_expires_at: string | null;
  hold_id: string | null;
};
type Notice = {
  id: string;
  kind: string;
  payload: { waitlistId?: string; holdId?: string; seats?: string[]; expiresAt?: string };
  created_at: string;
  read_at: string | null;
};
type ApiError = Error & {
  status: number;
  violations?: { ruleId: string; seats: string[]; message: string }[];
};

async function request<T>(
  path: string,
  options: RequestInit = {},
  csrfToken?: string
): Promise<T> {
  const headers = new Headers(options.headers);
  const method = (options.method || "GET").toUpperCase();
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (csrfToken && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers,
    credentials: "include"
  });
  const text = response.status === 204 ? "" : await response.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`The server returned an unreadable response (${response.status})`);
    }
  }
  if (!response.ok) {
    const error = new Error(String(data.error || `Request failed (${response.status})`)) as ApiError;
    error.status = response.status;
    if (Array.isArray(data.violations)) {
      error.violations = data.violations as ApiError["violations"];
    }
    throw error;
  }
  return data as T;
}

function formatCountdown(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export default function Page() {
  const [eventId, setEventId] = useState(DEFAULT_EVENT_ID);
  const [eventDetails,setEventDetails] = useState<{name:string;starts_at:string}|null>(null);
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("eventId");
    if (requested) setEventId(requested);
  }, []);
  const eventPath = encodeURIComponent(eventId);
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [showIntro, setShowIntro] = useState(true);
  const [csrfToken, setCsrfToken] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [seats, setSeats] = useState<Seat[]>([]);
  const [seatDataLoaded, setSeatDataLoaded] = useState(false);
  const [maxSeats, setMaxSeats] = useState(0);
  const [activeSection, setActiveSection] = useState("all");
  const [seatMapMode, setSeatMapMode] = useState<"3d" | "2d">("3d");
  const [selected, setSelected] = useState<string[]>([]);
  const selectedRef = useRef(selected);
  const pendingHoldSeatIdsRef = useRef<string[]>([]);
  const holdAttemptRef = useRef<{ selection: string; key: string } | null>(null);
  const holdInFlight = useRef(false);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [clockTick, setClockTick] = useState(Date.now());
  const [activeHold, setActiveHold] = useState<Hold | null>(null);
  const [couponQuote, setCouponQuote] = useState<CouponQuote | null>(null);
  const activeHoldRef = useRef(activeHold);
  const expiredHoldRefreshRef = useRef<string | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [openTicketId, setOpenTicketId] = useState<string | null>(null);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [notifications, setNotifications] = useState<Notice[]>([]);
  const [dailyReport, setDailyReport] = useState<{ day: string; bookings: number; revenue_poisha: number | string; refunds_paid_poisha: number | string }[]>([]);
  const [sectionReport, setSectionReport] = useState<{ id: string; name: string; capacity: number; sold: number; occupancy: number }[]>([]);
  const [organizerBookings, setOrganizerBookings] = useState<OrganizerBooking[]>([]);
  const [organizerBookingsNextCursor, setOrganizerBookingsNextCursor] = useState<string | null>(null);
  const [organizerBookingSearch, setOrganizerBookingSearch] = useState("");
  const [organizerBookingStatus, setOrganizerBookingStatus] = useState("");
  const [organizerBookingFrom, setOrganizerBookingFrom] = useState("");
  const [organizerBookingTo, setOrganizerBookingTo] = useState("");
  const [organizerBookingsLoading, setOrganizerBookingsLoading] = useState(false);
  const [reportFrom, setReportFrom] = useState("2026-01-15");
  const [reportTo, setReportTo] = useState("2027-01-15");
  const reportRangeRef = useRef({from:reportFrom,to:reportTo});
  useEffect(()=>{reportRangeRef.current={from:reportFrom,to:reportTo};},[reportFrom,reportTo]);
  useEffect(()=>{
    let active=true;
    request<{name:string;starts_at:string}>(`/events/${eventPath}/summary`).then(event=>{
      if(!active)return;
      setEventDetails(event);
      const to=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(event.starts_at));
      const from=new Date(Date.parse(to+"T00:00:00Z")-365*86400000).toISOString().slice(0,10);
      reportRangeRef.current={from,to};
      setReportFrom(from);setReportTo(to);
    }).catch(()=>{if(active)setEventDetails(null);});
    return()=>{active=false};
  },[eventPath]);
  const eventDate=eventDetails?new Date(eventDetails.starts_at).toLocaleDateString("en-BD",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Dhaka"}):"Event booking";
  const [reportLoading, setReportLoading] = useState(false);
  const [organizerTab, setOrganizerTab] = useState<"overview" | "bookings" | "seats" | "analytics">("overview");
  const [organizerSeatId, setOrganizerSeatId] = useState<string | null>(null);
  const [cancelSelections, setCancelSelections] = useState<Record<string, string[]>>({});
  const [waitlistSection, setWaitlistSection] = useState("");
  const [waitlistCount, setWaitlistCount] = useState(1);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => { selectedRef.current = selected; }, [selected]);
  const holdSecondsRemaining = activeHold
    ? Math.max(0, Math.ceil((Date.parse(activeHold.expiresAt) - (clockTick + serverOffsetMs)) / 1000))
    : 0;
  const [couponCode, setCouponCode] = useState("");
  const normalizedCoupon = couponCode.trim().toUpperCase();
  const couponReady = !normalizedCoupon || couponQuote?.couponCode === normalizedCoupon;
  const couponMessage = couponQuote?.couponCode === normalizedCoupon
    ? ({
      APPLIED: `${normalizedCoupon} applied.`,
      BETTER_DISCOUNT: `${normalizedCoupon} is eligible, but the ${couponQuote.price.discountName || "current"} discount is at least as good. That discount remains active.`,
      MINIMUM_NOT_MET: `This booking does not meet ${normalizedCoupon}’s minimum subtotal.`,
      CUTOFF_PASSED: `${normalizedCoupon} is not active at the time this hold was created.`,
      INVALID_CODE: "That code is not recognized for this event.",
      NONE: ""
    } as const)[couponQuote.couponStatus]
    : "";
  useEffect(() => { activeHoldRef.current = activeHold; }, [activeHold]);
  const skipIntro = useCallback(() => {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    setShowIntro(false);
  }, []);

  useEffect(() => {
    if (showIntro) return;
    const booking = document.getElementById("booking");
    booking?.scrollIntoView({ behavior: "smooth", block: "start" });
    booking?.focus({ preventScroll: true });
  }, [showIntro]);

  const sections = Array.from(new Map(seats.map(seat => [
    seat.section_id,
    { id: seat.section_id, name: seat.section, price_poisha: Number(seat.price_poisha) }
  ])).values());
  const visibleSeats = activeSection === "all"
    ? seats
    : seats.filter(seat => seat.section_id === activeSection);
  const rows = [...new Set(visibleSeats.map(seat => seat.row))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const selectedGrossPoisha = seats
    .filter(seat => selected.includes(seat.id))
    .reduce((sum, seat) => sum + Number(seat.price_poisha), 0);

  const refreshData = useCallback(async () => {
    if (!user) return;
    try {
      const [seatData, holdData, bookingData, waitlistData, notificationData] = await Promise.all([
        request<{ seats: Seat[]; maxSeats: number; serverTime: string }>(`/events/${eventPath}/seats`),
        request<{ holds: Hold[]; serverTime: string }>("/holds"),
        request<{ bookings: Booking[] }>("/bookings"),
        request<{ entries: WaitlistEntry[] }>("/waitlist"),
        request<{ notifications: Notice[] }>("/notifications")
      ]);
      const serverTimeMs = Date.parse(holdData.serverTime);
      if (Number.isFinite(serverTimeMs)) setServerOffsetMs(serverTimeMs - Date.now());
      setClockTick(Date.now());
      setSeats(seatData.seats);
      setSeatDataLoaded(true);
      setMaxSeats(seatData.maxSeats);
      const sectionIds = [...new Set(seatData.seats.map(seat => seat.section_id))];
      setWaitlistSection(current => sectionIds.includes(current) ? current : sectionIds[0] || "");
      setActiveSection(current => current === "all" || sectionIds.includes(current) ? current : "all");
      setWaitlistCount(current => Math.min(current, seatData.maxSeats));
      const unavailable = selectedRef.current.filter(id => seatData.seats.some(seat => seat.id === id && seat.status !== "AVAILABLE") && !pendingHoldSeatIdsRef.current.includes(id));
      if (unavailable.length) setMessage(`${unavailable.join(", ")} no longer available. Your other selected seats were kept.`);
      setSelected(current => current.filter(id => seatData.seats.some(seat => seat.id === id && seat.status === "AVAILABLE")));
      holdData.holds = holdData.holds.filter(hold => hold.eventId === eventId);
      const currentHold = activeHoldRef.current;
      if (currentHold
        && !holdData.holds.some(hold => hold.holdId === currentHold.holdId)
        && Date.parse(currentHold.expiresAt) <= serverTimeMs) {
        setMessage("Your hold expired and the seats were released. Select available seats to try again.");
      }
      setActiveHold(current => current && holdData.holds.some(hold => hold.holdId === current.holdId)
        ? holdData.holds.find(hold => hold.holdId === current.holdId) || null
        : holdData.holds[0] || null);
      setBookings(bookingData.bookings);
      setWaitlist(waitlistData.entries);
      setNotifications(notificationData.notifications);

      if (user.role === "organizer") {
        const [daily, bySection, bookingList] = await Promise.all([
          request<{ days: typeof dailyReport }>(`/organizer/events/${eventPath}/reports/daily?${new URLSearchParams(reportRangeRef.current)}`),
          request<{ sections: typeof sectionReport }>(`/organizer/events/${eventPath}/reports/sections`),
          request<OrganizerBookingsPage>(`/organizer/events/${eventPath}/bookings?limit=100`)
        ]);
        setDailyReport(daily.days);
        setSectionReport(bySection.sections);
        setOrganizerBookings(bookingList.bookings);
        setOrganizerBookingsNextCursor(bookingList.nextCursor);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not refresh account data");
    }
  }, [user, eventId, eventPath]);

  async function loadOrganizerBookings(append: boolean) {
    if (organizerBookingsLoading) return;
    setOrganizerBookingsLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (organizerBookingSearch.trim()) params.set("search", organizerBookingSearch.trim());
      if (organizerBookingStatus) params.set("status", organizerBookingStatus);
      if (organizerBookingFrom) params.set("from", organizerBookingFrom);
      if (organizerBookingTo) params.set("to", organizerBookingTo);
      if (append && organizerBookingsNextCursor) params.set("cursor", organizerBookingsNextCursor);
      const result = await request<OrganizerBookingsPage>(
        `/organizer/events/${eventPath}/bookings?${params.toString()}`
      );
      setOrganizerBookings(current => append
        ? [...current, ...result.bookings]
        : result.bookings);
      setOrganizerBookingsNextCursor(result.nextCursor);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load organizer bookings");
    } finally {
      setOrganizerBookingsLoading(false);
    }
  }

  async function loadOrganizerReportRange() {
    setReportLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ from: reportFrom, to: reportTo });
      const result = await request<{ days: typeof dailyReport }>(
        `/organizer/events/${eventPath}/reports/daily?${params.toString()}`
      );
      setDailyReport(result.days);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load report range");
    } finally {
      setReportLoading(false);
    }
  }

  useEffect(() => {
    if (!activeHold) return;
    const timer = window.setInterval(() => setClockTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeHold?.holdId]);

  useEffect(() => {
    if (!activeHold || holdSecondsRemaining > 0 || expiredHoldRefreshRef.current === activeHold.holdId) return;
    expiredHoldRefreshRef.current = activeHold.holdId;
    void refreshData();
  }, [activeHold, holdSecondsRemaining, refreshData]);

  useEffect(() => {
    let mounted = true;
    request<{ user: User; csrfToken: string }>("/auth/me")
      .then(data => {
        if (mounted) {
          setUser(data.user);
          setCsrfToken(data.csrfToken);
        }
      })
      .catch(cause => {
        if (mounted && (cause as ApiError).status !== 401) {
          setError(cause instanceof Error ? cause.message : "Could not restore your session");
        }
      })
      .finally(() => {
        if (mounted) setAuthChecked(true);
      });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!user) return;
    void refreshData();
    let stopped = false;
    let socketOpen = false;
    let retryDelay = 500;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    const connect = () => {
      if (stopped) return;
      const nextSocket = new WebSocket(`${API.replace(/^http/, "ws")}/ws?eventId=${encodeURIComponent(eventId)}`);
      socket = nextSocket;
      nextSocket.onopen = () => {
        if (socket !== nextSocket) return;
        socketOpen = true;
        retryDelay = 500;
        setConnected(true);
        void refreshData();
      };
      nextSocket.onmessage = event => {
        let payload: {
          type?: string;
          eventId?: string;
          changes?: { seatId: string; status: string }[];
        };
        try {
          payload = JSON.parse(String(event.data));
        } catch (cause) {
          console.error("Could not parse live seat update:", cause);
          return;
        }
        if (payload.type === "resync") {
          void refreshData();
          return;
        }
        if (payload.type === "seat_changed" && payload.eventId === eventId && payload.changes) {
          const changes = new Map(payload.changes.map(change => [change.seatId, change.status]));
          const ownPendingHold = new Set(pendingHoldSeatIdsRef.current);
          const newlyUnavailable = payload.changes.filter(change =>
            change.status !== "AVAILABLE"
            && selectedRef.current.includes(change.seatId)
            && !(change.status === "HELD" && ownPendingHold.has(change.seatId))
          );
          setSeats(current => current.map(seat => changes.has(seat.id)
            ? { ...seat, status: changes.get(seat.id)! }
            : seat));
          if (newlyUnavailable.length) {
            const unavailableIds = new Set(newlyUnavailable.map(change => change.seatId));
            setSelected(current => current.filter(seatId => !unavailableIds.has(seatId)));
            setMessage(`${[...unavailableIds].join(", ")} ${unavailableIds.size === 1 ? "is" : "are"} no longer available. Your other selected seats were kept.`);
          }
          return;
        }
        if (payload.type === "booking_changed") void refreshData();
      };
      nextSocket.onclose = () => {
        if (socket !== nextSocket) return;
        socketOpen = false;
        setConnected(false);
        if (!stopped) {
          void refreshData();
          reconnectTimer = window.setTimeout(connect, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 10_000);
        }
      };
      nextSocket.onerror = () => nextSocket.close();
    };
    connect();
    const fallbackSync = window.setInterval(() => {
      if (!socketOpen) void refreshData();
    }, 2000);
    return () => {
      stopped = true;
      window.clearInterval(fallbackSync);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [user, refreshData, eventId]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await request<{ user: User; csrfToken: string }>(
        `/auth/${authMode === "register" ? "register" : "login"}`,
        {
          method: "POST",
          body: JSON.stringify(authMode === "register" ? { name, email, password } : { email, password })
        }
      );
      setUser(data.user);
      setCsrfToken(data.csrfToken);
      setPassword("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await request("/auth/logout", { method: "POST", body: "{}" }, csrfToken);
      setUser(null);
      setCsrfToken("");
      setSeats([]);
      setSelected([]);
      setActiveHold(null);
      setBookings([]);
      setMessage("Signed out.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign out");
    } finally {
      setBusy(false);
    }
  }

  async function holdSeats() {
    if (holdInFlight.current) return;
    holdInFlight.current = true;
    const selection = JSON.stringify([eventId, ...[...selected].sort()]);
    if (holdAttemptRef.current?.selection !== selection) holdAttemptRef.current = { selection, key: crypto.randomUUID() };
    const key = holdAttemptRef.current.key;
    setBusy(true);
    setError("");
    pendingHoldSeatIdsRef.current = [...selected];
    try {
      const hold = await request<Hold>("/holds", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({ eventId, seats: selected })
      }, csrfToken);
      holdAttemptRef.current = null;
      setActiveHold(hold);
      setSelected([]);
      setCouponCode("");
      setCouponQuote(null);
      setMessage(`Seats held until ${new Date(hold.expiresAt).toLocaleTimeString()}.`);
      await refreshData();
    } catch (cause) {
      const apiError = cause as ApiError;
      if (apiError.status >= 400 && apiError.status < 500) holdAttemptRef.current = null;
      const conflicts = apiError.violations?.filter(violation => violation.ruleId === "SEAT_TAKEN") || [];
      const unavailable = [...new Set(conflicts.flatMap(violation => violation.seats))];
      if (unavailable.length) {
        await refreshData();
        setError(`${unavailable.join(", ")} ${unavailable.length === 1 ? "is" : "are"} no longer available. Your other available seats remain selected.`);
      } else {
        const ruleMessage = apiError.violations?.map(violation => violation.message).join(". ");
        setError(ruleMessage || (cause instanceof Error ? cause.message : "Could not hold these seats"));
      }
    } finally {
      pendingHoldSeatIdsRef.current = [];
      holdInFlight.current = false;
      setBusy(false);
    }
  }

  async function applyCoupon() {
    if (!activeHold || !normalizedCoupon) return;
    setBusy(true);
    setError("");
    try {
      const quote = await request<Omit<CouponQuote, "couponCode">>(
        `/holds/${encodeURIComponent(activeHold.holdId)}/price`,
        { method: "POST", body: JSON.stringify({ coupon: normalizedCoupon }) },
        csrfToken
      );
      setCouponQuote({ ...quote, couponCode: normalizedCoupon });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not apply coupon");
      if ((cause as ApiError).status === 410) await refreshData();
    } finally {
      setBusy(false);
    }
  }

  async function beginCheckout(hold: Hold) {
    setBusy(true);
    setError("");
    try {
      const checkout = await request<{ paymentUrl: string }>("/bookings", {
        method: "POST",
        body: JSON.stringify({
          holdId: hold.holdId,
          coupon: couponQuote?.couponStatus === "APPLIED" && couponQuote.couponCode === normalizedCoupon
            ? normalizedCoupon
            : null
        })
      }, csrfToken);
      window.location.assign(checkout.paymentUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start fake checkout");
      setBusy(false);
    }
  }

  async function joinWaitlist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await request<{ position: number }>("/waitlist", {
        method: "POST",
        body: JSON.stringify({ eventId, sectionId: waitlistSection, seatCount: waitlistCount })
      }, csrfToken);
      setMessage(`Added to the ${sections.find(section => section.id === waitlistSection)?.name} waitlist at position ${result.position}.`);
      await refreshData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not join the waitlist");
    } finally {
      setBusy(false);
    }
  }

  async function claimOffer(entryId: string) {
    setBusy(true);
    try {
      const hold = await request<Hold>(`/waitlist/${encodeURIComponent(entryId)}/claim`, {
        method: "POST",
        body: "{}"
      }, csrfToken);
      setActiveHold(hold);
      setSelected([]);
      setMessage("Seat offer claimed. Continue to fake checkout before the hold expires.");
      await refreshData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not claim this offer");
    } finally {
      setBusy(false);
    }
  }

  async function cancelWaitlist(entryId: string) {
    try {
      await request(`/waitlist/${encodeURIComponent(entryId)}`, { method: "DELETE" }, csrfToken);
      await refreshData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not cancel waitlist entry");
    }
  }

  async function markRead(notificationId: string) {
    try {
      await request(`/notifications/${encodeURIComponent(notificationId)}/read`, { method: "PATCH", body: "{}" }, csrfToken);
      setNotifications(items => items.map(item => item.id === notificationId ? { ...item, read_at: new Date().toISOString() } : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update notification");
    }
  }

  async function cancelBooking(booking: Booking, seatIds: string[]) {
    try {
      const result = await request<{ refundPoisha: number }>(`/bookings/${encodeURIComponent(booking.id)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ seats: seatIds })
      }, csrfToken);
      setMessage(`Booking cancelled. Simulated refund amount: ${formatMoneyLabel(result.refundPoisha)}.`);
      await refreshData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not cancel booking");
    }
  }

  async function setOrganizerSeatStatus(seat: Seat, status: "AVAILABLE" | "SOLD") {
    setBusy(true);
    setError("");
    try {
      await request<{ seatId: string; status: string }>(
        `/organizer/events/${eventPath}/seats/${encodeURIComponent(seat.id)}/status`,
        { method: "PATCH", body: JSON.stringify({ status }) },
        csrfToken
      );
      setSeats(current => current.map(item => item.id === seat.id ? { ...item, status } : item));
      setMessage(`${seat.id} marked ${status.toLowerCase()}.`);
      setOrganizerSeatId(null);
      await refreshData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not update ${seat.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function markRefundComplete(bookingId: string) {
    setBusy(true);
    setError("");
    try {
      const result = await request<{ refundPoisha: number }>(
        `/organizer/events/${eventPath}/bookings/${encodeURIComponent(bookingId)}/refund/complete`,
        { method: "PATCH", body: "{}" },
        csrfToken
      );
      setMessage(`Simulated refund marked complete: ${formatMoneyLabel(result.refundPoisha)}.`);
      await refreshData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete the simulated refund");
    } finally {
      setBusy(false);
    }
  }

  if (!authChecked) {
    return (
      <>
        {showIntro && <CinematicExperience eventId={eventId} onSkipIntro={skipIntro} />}
        <main id="booking" className="auth-shell" tabIndex={-1}>
          <p className="subtle" role="status">Checking your session…</p>
        </main>
      </>
    );
  }

  if (!user) {
    return (
      <>
        {showIntro && <CinematicExperience eventId={eventId} onSkipIntro={skipIntro} />}
        <main id="booking" className="auth-shell" tabIndex={-1}>
          <span className="booking-kicker">{eventDate}</span>
          <h1>Be there.</h1>
          <p className="subtle">Sign in to choose your seats and manage your booking.</p>
          {error && <div className="error" role="alert">{error}</div>}
          <form className="panel auth-form" onSubmit={submitAuth}>
            <h2>{authMode === "register" ? "Create customer account" : "Sign in"}</h2>
            {authMode === "register" && (
              <label>Name<input value={name} onChange={event => setName(event.target.value)} required maxLength={100} autoComplete="name" /></label>
            )}
            <label>Email<input type="email" value={email} onChange={event => setEmail(event.target.value)} required autoComplete="email" /></label>
            <label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={authMode === "register" ? 12 : 1} autoComplete={authMode === "register" ? "new-password" : "current-password"} /></label>
            {authMode === "register" && <p className="subtle">Use at least 12 characters. Organizer accounts are provisioned separately.</p>}
            <button className="primary" disabled={busy}>{busy ? "Please wait…" : authMode === "register" ? "Create account" : "Sign in"}</button>
            <button className="text-button" type="button" onClick={() => setAuthMode(authMode === "register" ? "login" : "register")}>
              {authMode === "register" ? "Already registered? Sign in" : "New customer? Create an account"}
            </button>
          </form>
        </main>
      </>
    );
  }

  if (user.role === "organizer") {
    const totalRevenuePoisha = dailyReport.reduce((sum, day) => sum + BigInt(day.revenue_poisha), BigInt(0));
    const totalBookings = dailyReport.reduce((sum, day) => sum + day.bookings, 0);
    const totalCapacity = sectionReport.reduce((sum, section) => sum + section.capacity, 0);
    const totalSold = sectionReport.reduce((sum, section) => sum + section.sold, 0);
    const occupancy = totalCapacity ? Math.round((totalSold / totalCapacity) * 1000) / 10 : 0;
    const maxDailyRevenue = Math.max(1, ...dailyReport.map(day => Number(day.revenue_poisha)));
    const organizerVisibleSeats = activeSection === "all"
      ? seats
      : seats.filter(seat => seat.section_id === activeSection);
    const organizerRows = [...new Set(organizerVisibleSeats.map(seat => seat.row))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const focusedSeat = seats.find(seat => seat.id === organizerSeatId) || null;

    return (
      <main id="booking" className="organizer-shell" tabIndex={-1}>
          <aside className="organizer-sidebar">
            <strong className="organizer-brand">STAGE.</strong>
            <span className="organizer-sidebar-label">EVENT MANAGEMENT</span>
            <nav aria-label="Organizer dashboard">
              {([
                ["overview", "Overview"],
                ["bookings", "Bookings"],
                ["seats", "Seat view"],
                ["analytics", "Analytics"]
              ] as const).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  className={organizerTab === tab ? "organizer-nav-active" : ""}
                  aria-current={organizerTab === tab ? "page" : undefined}
                  onClick={() => { setOrganizerTab(tab); setOrganizerSeatId(null); }}
                >{label}</button>
              ))}
            </nav>
            <div className="organizer-sidebar-footer">
              <span>{user.name}</span>
              <button type="button" className="text-button" onClick={signOut} disabled={busy}>Sign out</button>
            </div>
          </aside>

          <div className="organizer-content">
            <header className="organizer-header">
              <div>
                <span className="booking-kicker">{eventDetails?.name ?? "Event"} · ORGANIZER</span>
                <h1>{organizerTab === "overview" ? "BEHIND THE STAGE." : organizerTab.toUpperCase()}</h1>
                <p className="subtle">Manage bookings, live seating and event performance.</p>
              </div>
              <span className={connected ? "online" : "offline"}>{connected ? "Live" : "Reconnecting"}</span>
            </header>
            {error && <div className="error" role="alert">{error}</div>}
            {message && <div className="success" role="status">{message}</div>}

            {organizerTab === "overview" && (
              <>
                <div className="organizer-metrics">
                  <article className="organizer-metric organizer-metric-primary"><span>PAYABLE REVENUE</span><MoneyAmount poisha={totalRevenuePoisha} className="money-amount-emphasis" /><small>Confirmed booking payable before refunds</small></article>
                  <article className="organizer-metric"><span>BOOKINGS</span><strong>{totalBookings}</strong><small>Confirmed bookings</small></article>
                  <article className="organizer-metric"><span>SEATS SOLD</span><strong>{totalSold}<small> / {totalCapacity}</small></strong><small>{occupancy}% occupancy</small></article>
                </div>
                <div className="organizer-overview-grid">
                  <section className="panel organizer-chart">
                    <div className="organizer-section-heading"><span>01 / REVENUE</span><h2>Sales in motion.</h2></div>
                    {dailyReport.length
                      ? <div className="organizer-bars" aria-label="Daily paid revenue">
                        {dailyReport.slice(-14).map(day => (
                          <div className="organizer-bar-column" key={day.day} title={`${day.day}: ${formatMoneyLabel(day.revenue_poisha)}`}>
                            <span style={{ height: `${Math.max(6, Number(day.revenue_poisha) / maxDailyRevenue * 100)}%` }} />
                            <small>{day.day.slice(5)}</small>
                          </div>
                        ))}
                      </div>
                      : <p className="subtle">No paid sales yet. Sales will appear here after a payment webhook confirms a booking.</p>}
                  </section>
                  <section className="panel organizer-fill">
                    <div className="organizer-section-heading"><span>02 / SECTIONS</span><h2>Fill the room.</h2></div>
                    {sectionReport.map(section => (
                      <div className="organizer-fill-row" key={section.id}>
                        <span>{section.name}</span><b>{section.occupancy}%</b>
                        <div><i style={{ width: `${section.occupancy}%` }} /></div>
                      </div>
                    ))}
                    {!sectionReport.length && <p className="subtle">Section data is loading.</p>}
                  </section>
                </div>
                <section className="panel organizer-recent">
                  <div className="organizer-section-heading"><span>03 / RECENT ACTIVITY</span><h2>The guest list.</h2></div>
                  {organizerBookings.length
                    ? <div className="table-wrap"><table><thead><tr><th>Guest</th><th>Booking</th><th>Status</th><th>Amount</th><th>Payment issue</th><th>Action</th></tr></thead>
                      <tbody>{organizerBookings.slice(0, 6).map(booking => <tr key={booking.id}><td>{booking.name} · {booking.email}</td><td>{booking.id}</td><td><span className={`booking-status status-${booking.status.toLowerCase()}`}>{booking.status}</span></td><td><MoneyAmount compact poisha={booking.payable_poisha} /></td><td>{booking.payment_error || "—"}</td><td>{booking.status === "REFUND_DUE" && <button type="button" className="secondary small" disabled={busy} onClick={() => markRefundComplete(booking.id)}>Mark refund complete</button>}</td></tr>)}</tbody>
                    </table></div>
                    : <p className="subtle">No bookings yet.</p>}
                </section>
              </>
            )}

            {organizerTab === "bookings" && (
              <section className="panel organizer-recent">
                <div className="organizer-section-heading"><span>01 / GUEST LIST</span><h2>Bookings.</h2></div>
                <form className="organizer-report-filters" onSubmit={event => {
                  event.preventDefault();
                  setOrganizerBookings([]);
                  setOrganizerBookingsNextCursor(null);
                  void loadOrganizerBookings(false);
                }}>
                  <label>Email search
                    <input type="search" value={organizerBookingSearch} onChange={event => setOrganizerBookingSearch(event.target.value)} maxLength={254} placeholder="guest@example.com" />
                  </label>
                  <label>Status
                    <select value={organizerBookingStatus} onChange={event => setOrganizerBookingStatus(event.target.value)}>
                      <option value="">All statuses</option>
                      {["PENDING","PAID","FAILED","EXPIRED","REFUND_DUE","REFUND_MARKED","CANCELLED"].map(status => <option key={status} value={status}>{status}</option>)}
                    </select>
                  </label>
                  <label>From
                    <input type="date" value={organizerBookingFrom} onChange={event => setOrganizerBookingFrom(event.target.value)} />
                  </label>
                  <label>To
                    <input type="date" value={organizerBookingTo} onChange={event => setOrganizerBookingTo(event.target.value)} />
                  </label>
                  <button className="secondary" type="submit" disabled={organizerBookingsLoading}>Apply filters</button>
                </form>
                {organizerBookings.length
                  ? <div className="table-wrap"><table><thead><tr><th>Guest</th><th>Booking ID</th><th>Status</th><th>Amount</th><th>Payment issue</th><th>Action</th></tr></thead>
                    <tbody>{organizerBookings.map(booking => <tr key={booking.id}><td>{booking.name} · {booking.email}</td><td>{booking.id}</td><td><span className={`booking-status status-${booking.status.toLowerCase()}`}>{booking.status}</span></td><td><MoneyAmount compact poisha={booking.payable_poisha} /></td><td>{booking.payment_error || "—"}</td><td>{booking.status === "REFUND_DUE" && <button type="button" className="secondary small" disabled={busy} onClick={() => markRefundComplete(booking.id)}>Mark refund complete</button>}</td></tr>)}</tbody>
                  </table></div>
                  : <p className="subtle" role="status">{organizerBookingsLoading ? "Loading bookings…" : "No bookings match these filters."}</p>}
                {organizerBookingsNextCursor && <button type="button" className="secondary" disabled={organizerBookingsLoading} onClick={() => { void loadOrganizerBookings(true); }}>
                  {organizerBookingsLoading ? "Loading…" : "Load more bookings"}
                </button>}
              </section>
            )}

            {organizerTab === "seats" && (
              <section className="panel organizer-seat-view">
                <div className="seat-map-heading">
                  <div><span className="booking-kicker">LIVE SEAT INVENTORY</span><h2>Seat view.</h2></div>
                  <div className="seat-view-switch" aria-label="Seat map view">
                    <button type="button" className={seatMapMode === "3d" ? "view-active" : ""} aria-pressed={seatMapMode === "3d"} onClick={() => setSeatMapMode("3d")}>3D venue</button>
                    <button type="button" className={seatMapMode === "2d" ? "view-active" : ""} aria-pressed={seatMapMode === "2d"} onClick={() => setSeatMapMode("2d")}>2D map</button>
                  </div>
                </div>
                <label className="organizer-section-select">Section
                  <select value={activeSection} onChange={event => setActiveSection(event.target.value)}>
                    <option value="all">All sections</option>
                    {sections.map(section => <option key={section.id} value={section.id}>{section.name}</option>)}
                  </select>
                </label>
                <div className="legend"><span><i className="key available" />Available (A)</span><span><i className="key unavailable" />Held or taken (H/S)</span></div>
                {!seatDataLoaded
                  ? <p className="subtle" role="status">Loading the live seat map…</p>
                  : !organizerVisibleSeats.length
                    ? <p className="subtle" role="status">No seats were found for this event or section.</p>
                    : seatMapMode === "3d"
                      ? <Venue3D seats={organizerVisibleSeats} selected={[]} onToggle={() => {}} onSeatActivate={setOrganizerSeatId} />
                      : <div className="map organizer-seat-map">
                        {organizerRows.map(row => <div className="seat-row" key={row}><b>{row}</b><div className="seat-list">
                          {organizerVisibleSeats.filter(seat => seat.row === row).sort((a, b) => a.number - b.number).map(seat => (
                            <button key={seat.id} type="button" className={`seat ${seat.status.toLowerCase()}`} aria-label={`${seat.id}, ${seat.status.toLowerCase()}`} aria-pressed={organizerSeatId === seat.id} onClick={() => setOrganizerSeatId(seat.id)}>
                              <span>{seat.number}</span><small>{seat.status === "AVAILABLE" ? "A" : seat.status === "HELD" ? "H" : "S"}</small>
                            </button>
                          ))}
                        </div></div>)}
                      </div>}
                {organizerVisibleSeats.length > 0 && <p className="subtle">Select a seat to change availability. Active customer holds and paid bookings are protected from manual changes.</p>}
                {focusedSeat && (
                  <div className="organizer-seat-editor">
                    <div><strong>{focusedSeat.id}</strong><span>{focusedSeat.section} · {focusedSeat.status.toLowerCase()}</span><MoneyAmount compact poisha={focusedSeat.price_poisha} /></div>
                    {focusedSeat.status === "HELD"
                      ? <p className="subtle">This seat has an active customer hold and cannot be changed.</p>
                      : <div className="notice-actions">
                        {focusedSeat.status === "AVAILABLE"
                          ? <button type="button" className="primary" disabled={busy} onClick={() => setOrganizerSeatStatus(focusedSeat, "SOLD")}>Mark taken</button>
                          : <button type="button" className="secondary" disabled={busy} onClick={() => setOrganizerSeatStatus(focusedSeat, "AVAILABLE")}>Make available</button>}
                        <button type="button" className="text-button" onClick={() => setOrganizerSeatId(null)}>Close</button>
                      </div>}
                  </div>
                )}
              </section>
            )}

            {organizerTab === "analytics" && (
              <>
              <form className="organizer-report-filters" onSubmit={event => { event.preventDefault(); void loadOrganizerReportRange(); }}>
                <label>From <input type="date" value={reportFrom} onChange={event => setReportFrom(event.target.value)} required /></label>
                <label>To <input type="date" value={reportTo} onChange={event => setReportTo(event.target.value)} required /></label>
                <button className="secondary" type="submit" disabled={reportLoading}>{reportLoading ? "Loading…" : "Update date range"}</button>
              </form>
              <div className="organizer-overview-grid">
                <section className="panel organizer-chart">
                  <div className="organizer-section-heading"><span>01 / DAILY SALES</span><h2>Revenue.</h2></div>
                  <div className="table-wrap"><table><thead><tr><th>Date</th><th>Paid bookings</th><th>Revenue</th><th>Refunds</th></tr></thead>
                    <tbody>{dailyReport.map(day => <tr key={day.day}><td>{day.day}</td><td>{day.bookings}</td><td><MoneyAmount compact poisha={day.revenue_poisha} /></td><td><MoneyAmount compact poisha={day.refunds_paid_poisha} /></td></tr>)}</tbody>
                  </table></div>
                </section>
                <section className="panel organizer-fill">
                  <div className="organizer-section-heading"><span>02 / OCCUPANCY</span><h2>By section.</h2></div>
                  <div className="table-wrap"><table><thead><tr><th>Section</th><th>Capacity</th><th>Sold</th><th>Occupancy</th></tr></thead>
                    <tbody>{sectionReport.map(section => <tr key={section.id}><td>{section.name}</td><td>{section.capacity}</td><td>{section.sold}</td><td>{section.occupancy}%</td></tr>)}</tbody>
                  </table></div>
                </section>
              </div>
              </>
            )}
          </div>
      </main>
    );
  }

  const unreadCount = notifications.filter(item => !item.read_at).length;

  return (
    <>
    {showIntro && <CinematicExperience eventId={eventId} onSkipIntro={skipIntro} />}
    <main id="booking" className="consumer-shell" tabIndex={-1}>
      <header className="topbar consumer-topbar">
        <span className="consumer-brand">STAGE.</span>
        <div className="consumer-event-title">
          <span className="booking-kicker">{eventDate}</span>
          <h1>{eventDetails?.name ?? "Concert booking"}</h1>
          <p>Signed in as {user.name}</p>
        </div>
        <div className="top-actions">
          <span className={connected ? "consumer-live online" : "consumer-live offline"}><i aria-hidden="true" />{connected ? "Live seat map" : "Reconnecting"}</span>
          <button className="secondary" onClick={signOut} disabled={busy}>Sign out</button>
        </div>
      </header>

      {error && <div className="error" role="alert">{error}</div>}
      {message && <div className="success" role="status">{message}</div>}

      <div className="main-grid">
        <section className="panel seat-panel">
          <div className="seat-map-heading">
            <div>
              <span className="booking-kicker">Choose your view</span>
              <h2>Find your place.</h2>
            </div>
            <div className="seat-view-switch" aria-label="Seat map view">
              <button type="button" className={seatMapMode === "3d" ? "view-active" : ""} aria-pressed={seatMapMode === "3d"} onClick={() => setSeatMapMode("3d")}>3D venue</button>
              <button type="button" className={seatMapMode === "2d" ? "view-active" : ""} aria-pressed={seatMapMode === "2d"} onClick={() => setSeatMapMode("2d")}>2D map</button>
            </div>
          </div>
          <div className="section-filters" aria-label="Filter seats by section">
            <button type="button" className={activeSection === "all" ? "section-filter-active" : ""} aria-pressed={activeSection === "all"} onClick={() => setActiveSection("all")}>All sections</button>
            {sections.map(section => (
              <button key={section.id} type="button" className={activeSection === section.id ? "section-filter-active" : ""} aria-pressed={activeSection === section.id} onClick={() => setActiveSection(section.id)}>
                <span>{section.name}</span><small>{formatMoneyLabel(section.price_poisha)}</small>
              </button>
            ))}
          </div>
          {seatMapMode === "3d" ? (
            <Venue3D
              seats={visibleSeats}
              selected={selected.filter(id => visibleSeats.some(seat => seat.id === id))}
              onToggle={seatId => setSelected(current => current.includes(seatId) ? current.filter(id => id !== seatId) : [...current, seatId])}
            />
          ) : (
            <>
              <div className="legend"><b>Stage</b><span><i className="key available" />Available</span><span><i className="key unavailable" />Held/Sold</span><span><i className="key chosen" />Selected</span></div>
              <div className="map">
                {rows.map(row => (
                  <div className="seat-row" key={row}>
                    <b>{row}</b>
                    <div className="seat-list">
                      {visibleSeats.filter(seat => seat.row === row).sort((a, b) => a.number - b.number).map(seat => {
                        const chosen = seat.status === "AVAILABLE" && selected.includes(seat.id);
                        return (
                          <button
                            key={seat.id}
                            type="button"
                            aria-label={`${seat.id}, ${seat.section}, ${seat.status.toLowerCase()}, ${formatMoneyLabel(seat.price_poisha)}${chosen ? ", selected" : ""}`}
                            aria-pressed={chosen}
                            disabled={seat.status !== "AVAILABLE" || busy}
                            className={`seat ${seat.status.toLowerCase()}${chosen ? " selected" : ""}`}
                            onClick={() => setSelected(current => current.includes(seat.id) ? current.filter(id => id !== seat.id) : [...current, seat.id])}
                          ><span>{seat.number}</span>{chosen ? <i aria-hidden="true">✓</i> : seat.status !== "AVAILABLE" ? <i aria-hidden="true">×</i> : null}</button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <p className="subtle">{maxSeats ? `Choose up to ${maxSeats} seats.` : "Loading event seating…"} Availability and prices come from the event.</p>
        </section>

        <aside className="panel actions">
          <span className="booking-kicker">YOUR ORDER</span>
          <h2>Selection <span className="selection-count">{selected.length}</span></h2>
          {selected.length
            ? <>
              <ul>{selected.map(id => <li key={id}>{id}</li>)}</ul>
              <div className="selection-total">
                <span>Seat total before discounts</span>
                <MoneyAmount compact poisha={selectedGrossPoisha} />
              </div>
            </>
            : <p className="subtle">Choose an available seat to get started.</p>}
          <button className="primary" disabled={!selected.length || selected.length > maxSeats || busy} onClick={holdSeats}>Hold selected seats</button>
          {activeHold && (
            <div className="hold-card">
              <span className="booking-kicker">SEATS RESERVED TEMPORARILY</span>
              <h3>Active hold</h3>
              <p><strong>{activeHold.seats.join(", ")}</strong></p>
              {holdSecondsRemaining > 0
                ? <p className="hold-countdown">Time remaining <strong>{formatCountdown(holdSecondsRemaining)}</strong></p>
                : <p className="error" role="status">Hold expired. Refreshing seat availability…</p>}
              <div className="coupon-controls">
                <label htmlFor="coupon-code">Coupon code
                  <input
                    id="coupon-code"
                    value={couponCode}
                    onChange={event => {
                      setCouponCode(event.target.value);
                      setCouponQuote(null);
                    }}
                    maxLength={40}
                    placeholder="Optional"
                  />
                </label>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || holdSecondsRemaining === 0 || !normalizedCoupon}
                  onClick={() => { void applyCoupon(); }}
                >{busy ? "Checking…" : "Apply coupon"}</button>
              </div>
              {couponQuote?.couponCode === normalizedCoupon && (
                <div className={`coupon-feedback${couponQuote.couponStatus === "APPLIED" ? " coupon-applied" : ""}`} role="status">
                  <strong>{couponMessage}</strong>
                  <dl>
                    <dt>Gross</dt><dd><MoneyAmount compact poisha={couponQuote.price.grossPoisha} /></dd>
                    <dt>Early bird</dt><dd><MoneyAmount compact poisha={couponQuote.price.earlyBirdPoisha} /></dd>
                    <dt>Subtotal</dt><dd><MoneyAmount compact poisha={couponQuote.price.subtotalPoisha} /></dd>
                    <dt>Discount{couponQuote.price.discountName ? ` (${couponQuote.price.discountName})` : ""}</dt><dd><MoneyAmount compact poisha={couponQuote.price.discountPoisha} /></dd>
                    <dt>Service fee</dt><dd><MoneyAmount compact poisha={couponQuote.price.serviceFeePoisha} /></dd>
                    <dt>VAT</dt><dd><MoneyAmount compact poisha={couponQuote.price.vatPoisha} /></dd>
                    <dt className="coupon-payable">Payable</dt><dd className="coupon-payable"><MoneyAmount compact poisha={couponQuote.price.payablePoisha} /></dd>
                  </dl>
                </div>
              )}
              <button
                className="primary"
                disabled={busy || holdSecondsRemaining === 0 || !couponReady}
                onClick={() => beginCheckout(activeHold)}
              >Continue to fake checkout</button>
            </div>
          )}

          <form className="waitlist-form" onSubmit={joinWaitlist}>
            <h3>Join the waitlist</h3>
            <label>Section
              <select value={waitlistSection} onChange={event => setWaitlistSection(event.target.value)}>
                {sections.map(section => <option key={section.id} value={section.id}>{section.name}</option>)}
              </select>
            </label>
            <label>Seats
              <select value={waitlistCount} onChange={event => setWaitlistCount(Number(event.target.value))}>
                {Array.from({ length: maxSeats }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count}</option>)}
              </select>
            </label>
            <button className="secondary" disabled={busy}>Join waitlist</button>
          </form>
        </aside>
      </div>

      <div className="lower-grid consumer-lower-grid">
        <section className="panel consumer-info-card">
          <h2>Notifications {unreadCount > 0 && <span className="count">{unreadCount}</span>}</h2>
          {notifications.length === 0 && <p className="subtle">No notifications yet.</p>}
          {notifications.map(item => (
            <div className={`notice${item.read_at ? " read" : ""}`} key={item.id}>
              <div>
                <b>{item.kind === "WAITLIST_OFFER" ? "Seats available" : "Waitlist update"}</b>
                {item.kind === "WAITLIST_OFFER" && <p>{item.payload.seats?.join(", ")} · offer ends {item.payload.expiresAt ? new Date(item.payload.expiresAt).toLocaleTimeString() : "soon"}</p>}
                {item.kind === "WAITLIST_EXPIRED" && <p>Your seat offer expired.</p>}
              </div>
              <div className="notice-actions">
                {item.kind === "WAITLIST_OFFER" && item.payload.waitlistId && (
                  <button className="primary small" disabled={busy} onClick={() => claimOffer(item.payload.waitlistId!)}>Claim seats</button>
                )}
                {!item.read_at && <button className="text-button" onClick={() => markRead(item.id)}>Mark read</button>}
              </div>
            </div>
          ))}
        </section>

        <section className="panel consumer-info-card">
          <h2>Your waitlist</h2>
          {waitlist.length === 0 && <p className="subtle">You have no waitlist entries.</p>}
          {waitlist.map(item => (
            <div className="list-item" key={item.id}>
              <div><b>{item.section}</b><p>{item.seat_count} seat(s) · {item.status.toLowerCase()}{item.offer_expires_at ? ` until ${new Date(item.offer_expires_at).toLocaleTimeString()}` : ""}</p></div>
              {["WAITING", "OFFERED"].includes(item.status) && <button className="text-button" onClick={() => cancelWaitlist(item.id)}>Cancel</button>}
            </div>
          ))}
        </section>
      </div>

      <section className="panel bookings consumer-bookings">
        <div className="consumer-section-heading">
          <div><span className="booking-kicker">YOUR TICKETS</span><h2>Your bookings.</h2></div>
          <span className="consumer-booking-count">{bookings.length} {bookings.length === 1 ? "booking" : "bookings"}</span>
        </div>
        {bookings.length === 0 && <div className="consumer-empty"><strong>No bookings yet.</strong><p>Choose your seats above and your tickets will appear here.</p></div>}
        {bookings.map(booking => (
          <div className="booking-entry" key={booking.id}>
            <div className="consumer-booking-heading">
              <div className="consumer-booking-copy">
                <span className={`booking-status status-${booking.status.toLowerCase()}`}>{booking.status.replaceAll("_", " ")}</span>
                <h3>{booking.seats.length ? booking.seats.join(", ") : "Booking seats"}</h3>
                <small>Created {new Date(booking.created_at).toLocaleString()}</small>
              </div>
              <div className="consumer-booking-total">
                <span>Total · integer poisha</span>
                <MoneyAmount poisha={booking.payable_poisha} />
              </div>
            </div>
            {booking.seats.length > 0 && <p className="consumer-booking-seats">Seats: {booking.seats.join(" · ")}</p>}
            <div className="consumer-booking-actions">
              {booking.payment_error && <p className="error">{booking.payment_error}</p>}
                {booking.status === "PENDING" && booking.paymentUrl && <button className="secondary" onClick={() => window.location.assign(booking.paymentUrl!)}>Continue to fake checkout</button>}
                {booking.status === "PAID" && booking.ticket_ready && (
                  <button
                    className="secondary small"
                    aria-expanded={openTicketId === booking.id}
                    onClick={() => setOpenTicketId(current => current === booking.id ? null : booking.id)}
                  >{openTicketId === booking.id ? "Hide ticket" : "View 3D ticket"}</button>
                )}
                {booking.status === "PAID" && !booking.ticket_ready && <span className="subtle">Preparing your ticket…</span>}
                {booking.status === "PAID" && booking.can_cancel && (
                  <div className="cancel-seat-choice">
                    <span>Choose seats to cancel</span>
                    <div>{booking.seats.map(seatId => {
                      const selectedSeats = (cancelSelections[booking.id] ?? booking.seats)
                        .filter(id => booking.seats.includes(id));
                      return (
                        <label key={seatId}>
                          <input
                            type="checkbox"
                            checked={selectedSeats.includes(seatId)}
                            onChange={event => setCancelSelections(current => {
                              const next = new Set((current[booking.id] ?? booking.seats)
                                .filter(id => booking.seats.includes(id)));
                              if (event.target.checked) next.add(seatId);
                              else next.delete(seatId);
                              return { ...current, [booking.id]: [...next] };
                            })}
                          />
                          {seatId}
                        </label>
                      );
                    })}</div>
                    <button
                      className="secondary"
                      disabled={busy || !(cancelSelections[booking.id] ?? booking.seats).some(id => booking.seats.includes(id))}
                      onClick={() => cancelBooking(
                        booking,
                        (cancelSelections[booking.id] ?? booking.seats).filter(id => booking.seats.includes(id))
                      )}
                    >Cancel selected seats</button>
                  </div>
                )}
            </div>
            {booking.status === "PAID" && booking.ticket_ready && openTicketId === booking.id && (
              <Ticket3D bookingId={booking.id} seats={booking.seats} amountPoisha={booking.payable_poisha} />
            )}
          </div>
        ))}
      </section>

    </main>
    </>
  );
}
