"use client";

import { useEffect, useRef, useState } from "react";
import { formatBdt, formatMoneyLabel, formatPoisha } from "../currency";

type Ticket3DProps = {
  bookingId: string;
  seats: string[];
  amountPoisha: number | string;
};

function drawTicketFace(bookingId: string, seats: string[], amountPoisha: number | string) {
  const face = document.createElement("canvas");
  face.width = 1400;
  face.height = 720;
  const context = face.getContext("2d");
  if (!context) throw new Error("Could not create the ticket artwork");

  const width = face.width;
  const height = face.height;
  context.clearRect(0, 0, width, height);
  context.beginPath();
  context.moveTo(34, 0);
  context.lineTo(width - 34, 0);
  context.quadraticCurveTo(width, 0, width, 34);
  context.lineTo(width, height - 34);
  context.quadraticCurveTo(width, height, width - 34, height);
  context.lineTo(34, height);
  context.quadraticCurveTo(0, height, 0, height - 34);
  context.lineTo(0, 34);
  context.quadraticCurveTo(0, 0, 34, 0);
  context.closePath();
  context.fillStyle = "#ff642f";
  context.fill();

  context.fillStyle = "#171613";
  context.textBaseline = "alphabetic";
  context.font = "700 30px Arial, sans-serif";
  context.fillText(`ADMIT ${seats.length}  /  STAGE.`, 78, 88);

  context.font = "900 112px Arial, sans-serif";
  context.fillText("DHAKA", 72, 265);
  context.fillText("WINTER", 72, 385);
  context.fillText("CONCERT.", 72, 505);

  context.font = "700 28px Arial, sans-serif";
  context.fillText(`SEATS  ${seats.join("  ·  ")}`, 80, 590);
  context.font = "700 25px Arial, sans-serif";
  context.fillText("15 JAN 2027  ·  7 PM  ·  DHAKA", 80, 650);

  const stubX = 1040;
  context.save();
  context.setLineDash([10, 12]);
  context.strokeStyle = "#171613";
  context.lineWidth = 3;
  context.beginPath();
  context.moveTo(stubX, 28);
  context.lineTo(stubX, height - 28);
  context.stroke();
  context.restore();

  context.font = "800 27px Arial, sans-serif";
  context.fillText("ENTRY PASS", stubX + 54, 92);
  context.font = "700 22px Arial, sans-serif";
  context.fillText("BOOKING", stubX + 54, 138);
  context.font = "700 20px Arial, sans-serif";
  context.fillText(bookingId.slice(0, 12).toUpperCase(), stubX + 54, 170);

  const reference = bookingId || "ticket";
  let barcodeX = stubX + 58;
  for (let index = 0; index < 36; index++) {
    const code = reference.charCodeAt(index % reference.length) + index * 13;
    const barWidth = code % 4 === 0 ? 5 : 3;
    const gap = code % 5 === 0 ? 6 : 3;
    if (index % 2 === 0) {
      context.fillRect(barcodeX, 225, barWidth, 180 + (code % 3) * 18);
    }
    barcodeX += barWidth + gap;
    if (barcodeX > width - 48) break;
  }
  context.font = "700 22px Arial, sans-serif";
  context.fillText("TOTAL · INTEGER POISHA", stubX + 54, 535);
  context.font = "900 26px Arial, sans-serif";
  context.fillText(formatPoisha(amountPoisha).toUpperCase(), stubX + 54, 580);
  context.font = "700 20px Arial, sans-serif";
  context.fillText(formatBdt(amountPoisha), stubX + 54, 615);
  context.font = "700 18px Arial, sans-serif";
  context.fillText("KEEP THIS PASS", stubX + 54, 660);
  return face;
}

export default function Ticket3D({ bookingId, seats, amountPoisha }: Ticket3DProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [fallback, setFallback] = useState(false);
  const seatLabel = seats.join(" · ");
  const amountLabel = formatMoneyLabel(amountPoisha);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    let disposed = false;
    let frame = 0;
    let renderer: import("three").WebGLRenderer | undefined;
    let scene: import("three").Scene | undefined;
    let camera: import("three").PerspectiveCamera | undefined;
    let group: import("three").Group | undefined;
    let geometry: import("three").ExtrudeGeometry | undefined;
    let overlayGeometry: import("three").PlaneGeometry | undefined;
    let bodyMaterial: import("three").MeshStandardMaterial | undefined;
    let faceMaterial: import("three").MeshBasicMaterial | undefined;
    let texture: import("three").CanvasTexture | undefined;
    let observer: ResizeObserver | undefined;

    const initialize = async () => {
      const THREE = await import("three");
      if (disposed || !stage) return;

      const width = 7.4;
      const height = 3.8;
      const depth = 0.12;
      const radius = 0.22;
      const shape = new THREE.Shape();
      shape.moveTo(-width / 2 + radius, -height / 2);
      shape.lineTo(width / 2 - radius, -height / 2);
      shape.quadraticCurveTo(width / 2, -height / 2, width / 2, -height / 2 + radius);
      shape.lineTo(width / 2, height / 2 - radius);
      shape.quadraticCurveTo(width / 2, height / 2, width / 2 - radius, height / 2);
      shape.lineTo(-width / 2 + radius, height / 2);
      shape.quadraticCurveTo(-width / 2, height / 2, -width / 2, height / 2 - radius);
      shape.lineTo(-width / 2, -height / 2 + radius);
      shape.quadraticCurveTo(-width / 2, -height / 2, -width / 2 + radius, -height / 2);

      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
      camera.position.set(0, 0, 10.2);
      group = new THREE.Group();
      scene.add(group);

      geometry = new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: true,
        bevelSegments: 4,
        bevelSize: 0.055,
        bevelThickness: 0.055,
        curveSegments: 12
      });
      bodyMaterial = new THREE.MeshStandardMaterial({
        color: "#542315",
        metalness: 0.16,
        roughness: 0.4
      });
      group.add(new THREE.Mesh(geometry, bodyMaterial));

      const artwork = drawTicketFace(bookingId, seatLabel.split(" · "), amountPoisha);
      texture = new THREE.CanvasTexture(artwork);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      overlayGeometry = new THREE.PlaneGeometry(width - 0.08, height - 0.08);
      faceMaterial = new THREE.MeshBasicMaterial({ map: texture, transparent: true });
      const face = new THREE.Mesh(overlayGeometry, faceMaterial);
      face.position.z = depth + 0.07;
      group.add(face);

      scene.add(new THREE.AmbientLight(0xffffff, 2.1));
      const keyLight = new THREE.DirectionalLight(0xfff0d6, 3.4);
      keyLight.position.set(-4, 6, 8);
      scene.add(keyLight);
      const rimLight = new THREE.DirectionalLight(0xff744a, 2.2);
      rimLight.position.set(5, -3, 4);
      scene.add(rimLight);

      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.setAttribute("aria-hidden", "true");
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      renderer.domElement.style.cursor = "grab";
      stage.replaceChildren(renderer.domElement);

      const resize = () => {
        if (!renderer || !camera || !stage) return;
        const bounds = stage.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        renderer.setSize(bounds.width, bounds.height, false);
        camera.aspect = bounds.width / bounds.height;
        camera.updateProjectionMatrix();
      };
      observer = new ResizeObserver(resize);
      observer.observe(stage);
      resize();

      let targetX = -0.08;
      let targetY = -0.16;
      const onPointerMove = (event: PointerEvent) => {
        const bounds = renderer?.domElement.getBoundingClientRect();
        if (!bounds) return;
        targetY = ((event.clientX - bounds.left) / bounds.width - 0.5) * 0.55;
        targetX = ((event.clientY - bounds.top) / bounds.height - 0.5) * 0.24;
      };
      const onPointerLeave = () => {
        targetX = -0.08;
        targetY = -0.16;
      };
      renderer.domElement.addEventListener("pointermove", onPointerMove);
      renderer.domElement.addEventListener("pointerleave", onPointerLeave);

      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const render = (time: number) => {
        if (disposed || !renderer || !scene || !camera || !group) return;
        const seconds = time / 1000;
        const idleY = reduceMotion ? 0 : Math.sin(seconds * 0.48) * 0.055;
        group.rotation.y += (targetY + idleY - group.rotation.y) * 0.045;
        group.rotation.x += (targetX - group.rotation.x) * 0.045;
        group.rotation.z = reduceMotion ? 0 : Math.sin(seconds * 0.35) * 0.012;
        group.position.y = reduceMotion ? 0 : Math.sin(seconds * 0.8) * 0.045;
        renderer.render(scene, camera);
        frame = window.requestAnimationFrame(render);
      };
      frame = window.requestAnimationFrame(render);

      return () => {
        renderer?.domElement.removeEventListener("pointermove", onPointerMove);
        renderer?.domElement.removeEventListener("pointerleave", onPointerLeave);
      };
    };

    let removePointerListeners: (() => void) | undefined;
    initialize()
      .then(cleanup => { removePointerListeners = cleanup; })
      .catch(error => {
        if (!disposed) {
          console.error("Could not render the 3D ticket:", error);
          setFallback(true);
        }
      });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      removePointerListeners?.();
      geometry?.dispose();
      overlayGeometry?.dispose();
      bodyMaterial?.dispose();
      faceMaterial?.dispose();
      texture?.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
    };
  }, [bookingId, seatLabel, amountPoisha]);

  return (
    <div className="ticket-display">
      {fallback
        ? (
          <div className="ticket-flat" role="img" aria-label={`Dhaka Winter Concert ticket for ${seatLabel}, ${amountLabel}`}>
            <small>ADMIT {seats.length} · STAGE.</small>
            <strong>DHAKA<br />WINTER<br />CONCERT.</strong>
            <span>{seatLabel}</span>
            <span className="ticket-poisha">{formatPoisha(amountPoisha)}</span>
            <small>{formatBdt(amountPoisha)}</small>
          </div>
        )
        : <div className="ticket-stage" ref={stageRef} aria-hidden="true" />}
      <p className="ticket-accessible">Dhaka Winter Concert ticket. Seats: {seatLabel}. Total: {amountLabel}. Booking reference: {bookingId}.</p>
    </div>
  );
}
