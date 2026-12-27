"use client";

import { useEffect, useRef, useState } from "react";
import { formatBdt, formatPoisha } from "../currency";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
const barcode = Array.from({ length: 24 }, (_, index) => index);

type EventSummary = {
  name: string;
  starts_at: string;
  sections: { id: string; name: string; price_poisha: number | string }[];
};

function formatEventDate(startsAt: string) {
  const date = new Date(startsAt);
  const day = date.toLocaleDateString("en-BD", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Dhaka"
  }).toUpperCase();
  const time = date.toLocaleTimeString("en-BD", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Dhaka"
  });
  return `${day} · ${time}`;
}

function formatLongEventDate(startsAt: string) {
  return new Date(startsAt).toLocaleDateString("en-BD", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Dhaka"
  }).toUpperCase();
}

export default function CinematicExperience({
  eventId,
  onSkipIntro
}: {
  eventId: string;
  onSkipIntro: () => void;
}) {
  const rootRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const headlineRef = useRef<HTMLHeadingElement>(null);
  const invitationRef = useRef<HTMLDivElement>(null);
  const ticketRef = useRef<HTMLDivElement>(null);
  const ticketSetRef = useRef<HTMLDivElement>(null);
  const beThereRef = useRef<HTMLDivElement>(null);
  const streaksRef = useRef<HTMLDivElement>(null);
  const finaleRef = useRef<HTMLDivElement>(null);
  const chapterRef = useRef<HTMLSpanElement>(null);
  const [event, setEvent] = useState<EventSummary | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`${API}/events/${encodeURIComponent(eventId)}/summary`)
      .then(async response => {
        if (!response.ok) throw new Error(`Event summary request failed (${response.status})`);
        return response.json() as Promise<EventSummary>;
      })
      .then(data => { if (active) setEvent(data); })
      .catch(error => {
        if (active) console.error("Could not load event ticket details:", error);
      });
    return () => { active = false; };
  }, [eventId]);

  useEffect(() => {
    const root = rootRef.current;
    const viewport = viewportRef.current;
    const headline = headlineRef.current;
    const invitation = invitationRef.current;
    const ticket = ticketRef.current;
    const ticketSet = ticketSetRef.current;
    const beThere = beThereRef.current;
    const streaks = streaksRef.current;
    const finale = finaleRef.current;
    const chapter = chapterRef.current;
    if (!root || !viewport || !headline || !invitation || !ticket || !ticketSet || !beThere || !streaks || !finale || !chapter) return;

    let disposed = false;
    let lenis: import("lenis").default | undefined;
    let removeScrollUpdate: (() => void) | undefined;
    let removeTicker: (() => void) | undefined;

    const setup = async () => {
      const [{ gsap }, { ScrollTrigger }, LenisModule] = await Promise.all([
        import("gsap"),
        import("gsap/ScrollTrigger"),
        import("lenis")
      ]);
      if (disposed) return;
      gsap.registerPlugin(ScrollTrigger);

      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!reducedMotion && window.matchMedia("(min-width: 800px)").matches) {
        const Lenis = LenisModule.default;
        lenis = new Lenis({ autoRaf: false });
        const updateScrollTrigger = () => ScrollTrigger.update();
        const updateLenis = (time: number) => lenis?.raf(time * 1000);
        lenis.on("scroll", updateScrollTrigger);
        gsap.ticker.add(updateLenis);
        removeScrollUpdate = () => lenis?.off("scroll", updateScrollTrigger);
        removeTicker = () => gsap.ticker.remove(updateLenis);
      }
      if (reducedMotion) return () => lenis?.destroy();

      gsap.set(ticketSet, { autoAlpha: 0, scale: 0.82, y: 90 });
      gsap.set(beThere, { autoAlpha: 0, scale: 0.74 });
      gsap.set(streaks, { autoAlpha: 0, scale: 0.15 });
      gsap.set(finale, { autoAlpha: 0, y: 32 });

      const timeline = gsap.timeline({
        defaults: { ease: "power2.inOut" },
        scrollTrigger: {
          trigger: root,
          pin: viewport,
          start: "top top",
          end: () => `+=${window.innerHeight * 5}`,
          scrub: 0.8,
          anticipatePin: 1,
          invalidateOnRefresh: true,
          onLeave: onSkipIntro
        }
      });

      timeline.addLabel("invitation", 0);
      timeline.call(() => { chapter.textContent = "02 / ANTICIPATION"; }, [], 0.95);
      timeline.to(headline, { scale: 1.12, letterSpacing: "-0.075em", duration: 0.7 }, 0.15);
      timeline.to(ticket, { rotationY: 360, rotationX: 12, rotationZ: -7, scale: 1.12, y: -14, duration: 1.05 }, 0.15);
      timeline.to(invitation, { autoAlpha: 0, duration: 0.25 }, 0.95);
      timeline.to(ticket, { autoAlpha: 0, y: -70, scale: 0.72, duration: 0.35 }, 1.05);

      timeline.addLabel("choice", 1.2);
      timeline.to(viewport, { backgroundColor: "#e7e4dc", color: "#141414", duration: 0.25 }, 1.2);
      timeline.to(headline, { autoAlpha: 0.18, scale: 0.86, duration: 0.3 }, 1.2);
      timeline.to(ticketSet, { autoAlpha: 1, scale: 1, y: 0, duration: 0.45 }, 1.25);
      if (ticketSet.children.length > 0) {
        timeline.to(Array.from(ticketSet.children), {
          x: index => (index - (ticketSet.children.length - 1) / 2) * 120,
          y: index => (index - (ticketSet.children.length - 1) / 2) * 38,
          rotation: index => (index - (ticketSet.children.length - 1) / 2) * 12,
          duration: 0.42,
          stagger: 0.06
        }, 1.55);
      }
      timeline.call(() => { chapter.textContent = "03 / THE MOMENT"; }, [], 1.95);

      timeline.addLabel("anticipation", 2.15);
      timeline.to(ticketSet, { autoAlpha: 0, scale: 1.16, y: -35, duration: 0.32 }, 2.15);
      timeline.to(headline, { autoAlpha: 0, duration: 0.24 }, 2.2);
      timeline.to(beThere, { autoAlpha: 1, scale: 1, duration: 0.3 }, 2.3);
      timeline.call(() => { chapter.textContent = "04 / BE THERE"; }, [], 2.55);
      timeline.to(chapter, { color: "#efede5", duration: 0.1 }, 2.55);

      timeline.addLabel("immersion", 2.8);
      timeline.to(viewport, { backgroundColor: "#080808", color: "#ff652c", duration: 0.55 }, 2.8);
      timeline.to(beThere, { scale: 11, letterSpacing: "-0.09em", filter: "blur(2px)", duration: 1.05 }, 2.95);
      timeline.to(streaks, { autoAlpha: 0.95, scale: 1, duration: 0.36 }, 3.45);
      timeline.to(Array.from(streaks.children), { scaleY: 1.3, stagger: { each: 0.025, from: "center" }, duration: 0.4 }, 3.52);
      timeline.to(beThere, { autoAlpha: 0, duration: 0.3 }, 3.86);
      timeline.to(streaks, { autoAlpha: 0, scale: 1.65, duration: 0.55 }, 3.96);

      timeline.addLabel("arrival", 4.55);
      timeline.to(viewport, { backgroundColor: "#efede5", color: "#141414", duration: 0.4 }, 4.55);
      timeline.to(finale, { autoAlpha: 1, y: 0, duration: 0.35 }, 4.7);
      timeline.call(() => { chapter.textContent = "05 / YOUR NIGHT"; }, [], 4.75);
      timeline.to(chapter, { color: "#141414", duration: 0.1 }, 4.75);
      timeline.to(finale, { autoAlpha: 1, duration: 0.25 }, 5.25);

      return () => {
        timeline.scrollTrigger?.kill();
        timeline.kill();
        lenis?.destroy();
        lenis = undefined;
      };
    };

    let cleanup: (() => void) | undefined;
    void setup()
      .then(result => { cleanup = result; })
      .catch(error => {
        if (!disposed) console.error("Could not initialize the cinematic intro:", error);
      });

    return () => {
      disposed = true;
      cleanup?.();
      removeScrollUpdate?.();
      removeTicker?.();
    };
  }, [event?.sections.length, onSkipIntro]);

  return (
    <section className="cinematic-shell" ref={rootRef} aria-label="Concert invitation">
      <button className="skip-intro" type="button" onClick={onSkipIntro}>Skip intro</button>
      <div className="cinematic-viewport" ref={viewportRef}>
        <div className="cinematic-meta">
          <span>STAGE.</span>
        </div>

        <div className="cinematic-center">
          <h1 className="cinematic-headline" ref={headlineRef}>LIFE IS<br />BETTER LIVE.</h1>

          <div className="cinematic-invitation" ref={invitationRef}>
            <span>ONE CITY · ONE NIGHT</span>
            <p>{event ? formatLongEventDate(event.starts_at) : "EVENT DETAILS LOADING"}</p>
          </div>

          <div className="cinematic-ticket" ref={ticketRef} aria-hidden="true">
            <div className="cinematic-ticket-main">
              <span>ADMIT ONE</span>
              <strong>{event?.name.toUpperCase() || "LIVE CONCERT."}</strong>
              <small>{event ? formatEventDate(event.starts_at) : "AN EVENING TO REMEMBER"}</small>
            </div>
            <div className="cinematic-ticket-stub">
              <b>STAGE.</b>
              <span className="cinematic-barcode">{barcode.map(index => <i key={index} />)}</span>
              <small>LIVE</small>
            </div>
          </div>

          <div className="cinematic-ticket-set" ref={ticketSetRef} aria-label="Event sections and prices">
            {event?.sections.map((section, index) => (
              <article className={`cinematic-mini-ticket cinematic-tier-${index % 3}`} key={section.id}>
                <span>{section.name} EXPERIENCE</span>
                <b>{event.name.toUpperCase()}</b>
                <small>{formatPoisha(section.price_poisha)} · {formatBdt(section.price_poisha)} · {formatEventDate(event.starts_at)}</small>
              </article>
            ))}
          </div>

          <div className="cinematic-be-there" ref={beThereRef} aria-hidden="true">BE THERE.</div>

          <div className="cinematic-streaks" ref={streaksRef} aria-hidden="true">
            {Array.from({ length: 18 }, (_, index) => <i key={index} />)}
          </div>

          <div className="cinematic-finale" ref={finaleRef}>
            <span>{event ? `${event.name} · ${formatEventDate(event.starts_at)}` : "LIVE · YOUR CITY"}</span>
            <p>THE ROOM<br />IS WAITING.</p>
            <button type="button" onClick={onSkipIntro}>Skip intro</button>
          </div>
        </div>

        <div className="cinematic-footer">
          <span>{event ? formatLongEventDate(event.starts_at) : "EVENT DETAILS LOADING"}</span>
          <span ref={chapterRef}>01 / INVITATION</span>
        </div>
      </div>
    </section>
  );
}
