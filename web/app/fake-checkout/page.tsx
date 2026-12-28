"use client";

import { useCallback, useEffect, useState } from "react";
import MoneyAmount from "../components/MoneyAmount";
import Ticket3D from "../components/Ticket3D";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
type Outcome = "succeed" | "fail" | "duplicate" | "late";
type Checkout = {
  bookingId: string;
  status: string;
  paymentRef: string;
  paymentError: string | null;
  paymentAction: Outcome | null;
  ticketReady: boolean;
  deliveryStatus: "DELIVERED" | "PENDING" | "FAILED" | null;
  deliveryError: string | null;
  eventName: string;
  seats: string[];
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
type ApiError = Error & { status: number };

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API}${path}`, {
    ...options,
    credentials: "include",
    headers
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
    throw error;
  }
  return data as T;
}

const outcomes: { id: Outcome; title: string; description: string }[] = [
  { id: "succeed", title: "Succeed", description: "Send one signed payment.succeeded webhook now." },
  { id: "fail", title: "Fail", description: "Send one signed payment.failed webhook now." },
  { id: "duplicate", title: "Succeed, send webhook three times", description: "Deliver the same event three times in parallel." },
  { id: "late", title: "Succeed after 9 minutes", description: "Delay success until after the 8-minute seat hold expires." }
];

export default function FakeCheckoutPage() {
  const [bookingId, setBookingId] = useState("");
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [csrfToken, setCsrfToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setBookingId(new URLSearchParams(window.location.search).get("bookingId") || "");
  }, []);

  const refresh = useCallback(async () => {
    if (!bookingId) return;
    try {
      const [session, data] = await Promise.all([
        request<{ csrfToken: string }>("/auth/me"),
        request<Checkout>(`/bookings/${encodeURIComponent(bookingId)}/payment`)
      ]);
      setCsrfToken(session.csrfToken);
      setCheckout(data);
      setError("");
    } catch (cause) {
      const apiError = cause as ApiError;
      setError(apiError.status === 401
        ? "Sign in to the booking account before opening this checkout."
        : cause instanceof Error ? cause.message : "Could not load checkout");
    } finally {
      setLoading(false);
    }
  }, [bookingId]);

  useEffect(() => {
    if (!bookingId) return;
    void refresh();
    if (checkout && ["REFUND_MARKED", "CANCELLED"].includes(checkout.status)) {
      return;
    }
    if (checkout?.status === "PAID" && checkout.ticketReady) return;
    if (checkout?.status === "EXPIRED" && !checkout.paymentAction) return;
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => window.clearInterval(timer);
  }, [bookingId, checkout?.status, checkout?.paymentAction, refresh]);

  async function chooseOutcome(outcome: Outcome) {
    if (!checkout) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ action: Outcome; eventId: string; scheduledAt: string }>(
        `/fake-gateway/bookings/${encodeURIComponent(checkout.bookingId)}/action`,
        {
          method: "POST",
          headers: { "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ action: outcome })
        }
      );
      setNotice(outcome === "late"
        ? `Success event scheduled for ${new Date(result.scheduledAt).toLocaleTimeString()}. Keep this page open to see the final result.`
        : "Payment outcome submitted. Waiting for the signed webhook to update your booking.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit fake payment");
    } finally {
      setBusy(false);
    }
  }

  const canChoose = checkout?.status === "PENDING" && !checkout.paymentAction;
  const paymentMessage = checkout?.status === "REFUND_MARKED"
    ? "The organizer has marked your simulated refund complete."
    : checkout?.status === "CANCELLED"
      ? "This booking has been cancelled."
      : checkout?.status === "PAID"
    ? "Payment confirmed by webhook. Your seats are booked."
    : checkout?.status === "REFUND_DUE"
      ? "Payment succeeded, but the seats were no longer available. A refund is due; contact the organizer."
      : checkout?.status === "FAILED"
        ? checkout.paymentError || "The fake gateway reported that payment failed."
        : checkout?.status === "EXPIRED" && !checkout.paymentAction
          ? "The seat hold expired before a payment outcome was submitted."
            : checkout?.paymentAction && checkout.deliveryStatus === "FAILED"
              ? `Webhook delivery failed after five attempts. ${checkout.deliveryError || "Ask the organizer to review this payment."}`
          : checkout?.paymentAction
            ? "Waiting for the payment webhook..."
            : "";

  if (!bookingId) {
    return <main className="checkout-shell"><section className="panel checkout-panel"><h1>Checkout link is incomplete</h1><p>Return to the concert page and start checkout from an active seat hold.</p><a href="/">Back to the concert</a></section></main>;
  }
  if (loading && !checkout) {
    return <main className="checkout-shell"><section className="panel checkout-panel"><p>Loading checkout…</p></section></main>;
  }
  if (!checkout) {
    return <main className="checkout-shell"><section className="panel checkout-panel"><h1>Could not open checkout</h1>{error && <div className="error" role="alert">{error}</div>}<a href="/">Back to the concert</a></section></main>;
  }

  return (
    <main className="checkout-shell">
      <header className="checkout-heading">
        <p className="checkout-kicker">Development payment simulator</p>
        <h1>Fake payment checkout</h1>
        <p className="subtle">No real payment or card details are collected.</p>
      </header>

      {error && <div className="error" role="alert">{error}</div>}
      {notice && <div className="success" role="status">{notice}</div>}

      <section className="panel checkout-panel">
        <div className="checkout-summary">
          <div>
            <p className="subtle">{checkout.eventName}</p>
            <h2>{checkout.seats.join(", ")}</h2>
            <p className="subtle">Payment reference: {checkout.paymentRef}</p>
          </div>
          <div className="checkout-total">
            <span>Total · integer poisha</span>
            <MoneyAmount poisha={checkout.price.payablePoisha} />
          </div>
        </div>

        <h2>Price breakdown</h2>
        <dl className="price-breakdown">
          <dt>Gross</dt><dd><MoneyAmount compact poisha={checkout.price.grossPoisha} /></dd>
          <dt>Early bird</dt><dd><span className="money-negative">−<MoneyAmount compact poisha={checkout.price.earlyBirdPoisha} /></span></dd>
          <dt>Subtotal</dt><dd><MoneyAmount compact poisha={checkout.price.subtotalPoisha} /></dd>
          <dt>Discount{checkout.price.discountName ? ` (${checkout.price.discountName})` : ""}</dt><dd><span className="money-negative">−<MoneyAmount compact poisha={checkout.price.discountPoisha} /></span></dd>
          <dt>Service fee</dt><dd><MoneyAmount compact poisha={checkout.price.serviceFeePoisha} /></dd>
          <dt>VAT</dt><dd><MoneyAmount compact poisha={checkout.price.vatPoisha} /></dd>
          <dt className="price-payable">Payable</dt><dd className="price-payable"><MoneyAmount compact poisha={checkout.price.payablePoisha} /></dd>
        </dl>

        {paymentMessage && <div className={checkout.status === "PAID" ? "success" : checkout.status === "REFUND_DUE" || checkout.status === "FAILED" || checkout.deliveryStatus === "FAILED" ? "error" : "hold-card"} role="status">{paymentMessage}</div>}
        {checkout.status === "PAID" && checkout.ticketReady && (
          <Ticket3D bookingId={checkout.bookingId} seats={checkout.seats} amountPoisha={checkout.price.payablePoisha} />
        )}
        {checkout.status === "PAID" && !checkout.ticketReady && <p className="subtle">Your payment is confirmed. Preparing your ticket…</p>}

        {canChoose && (
          <>
            <h2>Choose a test outcome</h2>
            <div className="fake-outcomes">
              {outcomes.map(outcome => (
                <button
                  key={outcome.id}
                  type="button"
                  className={outcome.id === "succeed" ? "primary" : "secondary"}
                  disabled={busy || !csrfToken}
                  onClick={() => { void chooseOutcome(outcome.id); }}
                >
                  <b>{busy ? "Submitting…" : outcome.title}</b>
                  <span>{outcome.description}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <a className="checkout-back" href="/">Return to the concert and bookings</a>
      </section>
    </main>
  );
}
