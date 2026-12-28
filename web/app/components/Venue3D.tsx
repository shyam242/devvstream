"use client";

import { useEffect, useRef, useState } from "react";
import { formatBdt, formatPoisha } from "../currency";

export type VenueSeat = {
  id: string;
  row: string;
  number: number;
  status: string;
  section: string;
  section_id: string;
  price_poisha: number | string;
};

type Venue3DProps = {
  seats: VenueSeat[];
  selected: string[];
  onToggle: (seatId: string) => void;
  onSeatActivate?: (seatId: string) => void;
};

type Tooltip = { x: number; y: number; seat: VenueSeat } | null;

export default function Venue3D({ seats, selected, onToggle, onSeatActivate }: Venue3DProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef(onToggle);
  const activateRef = useRef(onSeatActivate);
  const selectedRef = useRef(selected);
  const refreshSeatColorsRef = useRef<(() => void) | null>(null);
  const [tooltip, setTooltip] = useState<Tooltip>(null);
  const [error, setError] = useState("");
  const seatSignature = seats.map(seat => `${seat.id}:${seat.row}:${seat.number}:${seat.status}:${seat.section_id}:${seat.section}:${seat.price_poisha}`).join("|");

  useEffect(() => { toggleRef.current = onToggle; }, [onToggle]);
  useEffect(() => { activateRef.current = onSeatActivate; }, [onSeatActivate]);
  useEffect(() => {
    selectedRef.current = selected;
    refreshSeatColorsRef.current?.();
  }, [selected]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element || seats.length === 0) return;

    let disposed = false;
    let frame = 0;
    let observer: ResizeObserver | undefined;
    let renderer: import("three").WebGLRenderer | undefined;
    let scene: import("three").Scene | undefined;
    let camera: import("three").PerspectiveCamera | undefined;
    let auditorium: import("three").Group | undefined;
    let seatGeometry: import("three").BoxGeometry | undefined;
    let backGeometry: import("three").BoxGeometry | undefined;
    let seatMaterial: import("three").MeshStandardMaterial | undefined;
    let backMaterial: import("three").MeshStandardMaterial | undefined;
    const instanceMeshes: import("three").InstancedMesh[] = [];

    const initialize = async () => {
      const THREE = await import("three");
      if (disposed || !element) return;

      const rows = [...new Set(seats.map(seat => seat.row))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const sections = [...new Set(seats.map(seat => seat.section_id))];
      const maxNumber = Math.max(...seats.map(seat => seat.number));
      const colorFor = (seat: VenueSeat, selectedIds = selectedRef.current) => {
        if (selectedIds.includes(seat.id)) return new THREE.Color("#ff652c");
        if (seat.status !== "AVAILABLE") return new THREE.Color("#62615d");
        const sectionIndex = sections.indexOf(seat.section_id);
        return new THREE.Color().setHSL(0.09 + sectionIndex * 0.14, 0.48, 0.63);
      };
      const colorForHover = (seat: VenueSeat) => {
        if (seat.status !== "AVAILABLE") return colorFor(seat);
        if (selectedRef.current.includes(seat.id)) return new THREE.Color("#ff652c");
        return new THREE.Color("#fff0cf");
      };

      scene = new THREE.Scene();
      scene.background = new THREE.Color("#efede5");
      scene.fog = new THREE.Fog("#efede5", 18, 38);
      camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
      camera.position.set(0, 11, 17);
      auditorium = new THREE.Group();
      scene.add(auditorium);

      const spanX = Math.max(12, maxNumber * 0.9);
      const spanZ = Math.max(8, rows.length * 0.95);
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(spanX + 8, spanZ + 12),
        new THREE.MeshStandardMaterial({ color: "#d8d4c9", roughness: 0.95 })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.13;
      floor.position.z = 0;
      auditorium.add(floor);

      const stage = new THREE.Mesh(
        new THREE.BoxGeometry(spanX * 0.7, 0.35, 2.5),
        new THREE.MeshStandardMaterial({ color: "#191817", roughness: 0.6 })
      );
      stage.position.set(0, 0.04, -spanZ / 2 - 2.1);
      auditorium.add(stage);

      const stageTop = new THREE.Mesh(
        new THREE.BoxGeometry(spanX * 0.58, 0.045, 1.7),
        new THREE.MeshStandardMaterial({
          color: "#ff652c",
          emissive: "#e4421d",
          emissiveIntensity: 0.35,
          roughness: 0.48
        })
      );
      stageTop.position.set(0, 0.24, -spanZ / 2 - 2.15);
      auditorium.add(stageTop);

      for (let index = 0; index < Math.max(12, maxNumber); index++) {
        const light = new THREE.Mesh(
          new THREE.BoxGeometry(0.075, 2.1, 0.075),
          new THREE.MeshBasicMaterial({ color: index % 3 === 0 ? "#cba24c" : "#ff652c" })
        );
        light.position.set((index - (Math.max(12, maxNumber) - 1) / 2) * 0.58, 1.35, -spanZ / 2 - 3.5);
        auditorium.add(light);
      }

      seatGeometry = new THREE.BoxGeometry(0.63, 0.15, 0.52);
      backGeometry = new THREE.BoxGeometry(0.63, 0.37, 0.13);
      seatMaterial = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.68, metalness: 0.03 });
      backMaterial = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.68, metalness: 0.03 });
      const seatMesh = new THREE.InstancedMesh(seatGeometry, seatMaterial, seats.length);
      const backMesh = new THREE.InstancedMesh(backGeometry, backMaterial, seats.length);
      const dummy = new THREE.Object3D();

      seats.forEach((seat, index) => {
        const rowIndex = rows.indexOf(seat.row);
        const x = (seat.number - (maxNumber + 1) / 2) * 0.9;
        const z = rowIndex * 0.95 - (rows.length - 1) * 0.475;
        dummy.position.set(x, 0.02, z);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        seatMesh.setMatrixAt(index, dummy.matrix);
        seatMesh.setColorAt(index, colorFor(seat));

        dummy.position.set(x, 0.27, z + 0.18);
        dummy.updateMatrix();
        backMesh.setMatrixAt(index, dummy.matrix);
        backMesh.setColorAt(index, colorFor(seat));
      });

      seatMesh.instanceMatrix.needsUpdate = true;
      backMesh.instanceMatrix.needsUpdate = true;
      seatMesh.userData.seatIds = seats.map(seat => seat.id);
      backMesh.userData.seatIds = seats.map(seat => seat.id);
      auditorium.add(seatMesh, backMesh);
      instanceMeshes.push(seatMesh, backMesh);

      scene.add(new THREE.HemisphereLight("#fff8e8", "#8f8879", 2.1));
      const keyLight = new THREE.DirectionalLight("#fff4dc", 2.5);
      keyLight.position.set(-5, 11, 6);
      scene.add(keyLight);
      const stageLight = new THREE.SpotLight("#ff8a55", 90, 22, Math.PI / 5, 0.6, 1.4);
      stageLight.position.set(0, 8, -spanZ / 2 - 5);
      stageLight.target.position.set(0, 0, 0);
      scene.add(stageLight, stageLight.target);

      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "low-power" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.setAttribute("aria-label", "Interactive 3D concert venue preview. Use the 2D seat map for keyboard seat selection.");
      renderer.domElement.style.touchAction = "pan-y";
      element.replaceChildren(renderer.domElement);

      const resize = () => {
        if (!renderer || !camera || !element) return;
        const bounds = element.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        renderer.setSize(bounds.width, bounds.height, false);
        camera.aspect = bounds.width / bounds.height;
        camera.updateProjectionMatrix();
      };
      observer = new ResizeObserver(resize);
      observer.observe(element);
      resize();

      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const intersectedSeat = (event: PointerEvent) => {
        if (!renderer || !camera) return null;
        const bounds = renderer.domElement.getBoundingClientRect();
        pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
        pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObjects(instanceMeshes, false)[0];
        const seatId = hit?.instanceId === undefined
          ? null
          : (hit.object.userData.seatIds as string[] | undefined)?.[hit.instanceId] || null;
        return seatId ? { seatId, x: event.clientX - bounds.left, y: event.clientY - bounds.top } : null;
      };

      let hoveredSeatId: string | null = null;
      const seatIndexById = new Map(seats.map((seat, index) => [seat.id, index]));
      const setSeatColor = (seatId: string, color: import("three").Color) => {
        const index = seatIndexById.get(seatId);
        if (index === undefined) return;
        seatMesh.setColorAt(index, color);
        backMesh.setColorAt(index, color);
        if (seatMesh.instanceColor) seatMesh.instanceColor.needsUpdate = true;
        if (backMesh.instanceColor) backMesh.instanceColor.needsUpdate = true;
      };
      refreshSeatColorsRef.current = () => {
        seats.forEach(seat => {
          const color = seat.id === hoveredSeatId ? colorForHover(seat) : colorFor(seat);
          setSeatColor(seat.id, color);
        });
      };
      let pointerDown: { x: number; y: number; moved: boolean; pan: boolean } | null = null;
      const onPointerDown = (event: PointerEvent) => {
        pointerDown = { x: event.clientX, y: event.clientY, moved: false, pan: event.shiftKey };
        renderer?.domElement.setPointerCapture(event.pointerId);
      };
      const onPointerMove = (event: PointerEvent) => {
        if (pointerDown) {
          const deltaX = event.clientX - pointerDown.x;
          const deltaY = event.clientY - pointerDown.y;
          if (Math.abs(deltaX) + Math.abs(deltaY) > 5) pointerDown.moved = true;
          if (pointerDown.moved && auditorium) {
            if (pointerDown.pan) {
              auditorium.position.x += deltaX * 0.01;
              auditorium.position.z += deltaY * 0.01;
            } else {
              auditorium.rotation.y += deltaX * 0.004;
              auditorium.rotation.x = Math.max(-0.15, Math.min(0.12, auditorium.rotation.x + deltaY * 0.001));
            }
          }
          pointerDown.x = event.clientX;
          pointerDown.y = event.clientY;
          return;
        }
        const hit = intersectedSeat(event);
        const seat = hit ? seats.find(item => item.id === hit.seatId) : undefined;
        if (hoveredSeatId && hoveredSeatId !== seat?.id) {
          const previousSeat = seats.find(item => item.id === hoveredSeatId);
          if (previousSeat) setSeatColor(previousSeat.id, colorFor(previousSeat));
        }
        hoveredSeatId = seat?.id || null;
        if (seat) setSeatColor(seat.id, colorForHover(seat));
        setTooltip(seat && hit ? { x: hit.x, y: hit.y, seat } : null);
        if (renderer) renderer.domElement.style.cursor = seat?.status === "AVAILABLE" ? "pointer" : "grab";
      };
      const onPointerUp = (event: PointerEvent) => {
        if (!pointerDown) return;
        const wasDrag = pointerDown.moved;
        pointerDown = null;
        if (wasDrag) return;
        const hit = intersectedSeat(event);
        const seat = hit ? seats.find(item => item.id === hit.seatId) : undefined;
        if (!seat) return;
        if (activateRef.current) activateRef.current(seat.id);
        else if (seat.status === "AVAILABLE") toggleRef.current(seat.id);
      };
      const onPointerLeave = () => {
        pointerDown = null;
        setTooltip(null);
      };
      const onWheel = (event: WheelEvent) => {
        if (!camera) return;
        event.preventDefault();
        camera.position.z = Math.max(10, Math.min(26, camera.position.z + event.deltaY * 0.012));
        camera.position.y = Math.max(6, Math.min(16, camera.position.y + event.deltaY * 0.006));
        camera.lookAt(0, 0, 0);
      };
      renderer.domElement.addEventListener("pointerdown", onPointerDown);
      renderer.domElement.addEventListener("pointermove", onPointerMove);
      renderer.domElement.addEventListener("pointerup", onPointerUp);
      renderer.domElement.addEventListener("pointerleave", onPointerLeave);
      renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

      const reset = () => {
        if (auditorium) {
          auditorium.rotation.set(0, 0, 0);
          auditorium.position.set(0, 0, 0);
        }
        camera?.position.set(0, 11, 17);
        camera?.lookAt(0, 0, 0);
      };
      element.addEventListener("venue-reset", reset);

      const render = () => {
        if (disposed || !renderer || !scene || !camera) return;
        renderer.render(scene, camera);
        frame = window.requestAnimationFrame(render);
      };
      frame = window.requestAnimationFrame(render);

      return () => {
        window.cancelAnimationFrame(frame);
        renderer?.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer?.domElement.removeEventListener("pointermove", onPointerMove);
        renderer?.domElement.removeEventListener("pointerup", onPointerUp);
        renderer?.domElement.removeEventListener("pointerleave", onPointerLeave);
        renderer?.domElement.removeEventListener("wheel", onWheel);
        element?.removeEventListener("venue-reset", reset);
      };
    };

    let cleanup: (() => void) | undefined;
    void initialize()
      .then(result => { cleanup = result; })
      .catch(cause => {
        if (disposed) return;
        console.error("Could not render the 3D venue:", cause);
        setError(cause instanceof Error ? cause.message : "WebGL is unavailable");
      });

    return () => {
      disposed = true;
      refreshSeatColorsRef.current = null;
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      cleanup?.();
      for (const mesh of instanceMeshes) mesh.dispose();
      seatGeometry?.dispose();
      backGeometry?.dispose();
      seatMaterial?.dispose();
      backMaterial?.dispose();
      const geometries = new Set<import("three").BufferGeometry>();
      const materials = new Set<import("three").Material>();
      scene?.traverse(object => {
        if (!(object as import("three").Mesh).isMesh) return;
        const mesh = object as import("three").Mesh;
        if (mesh.geometry !== seatGeometry && mesh.geometry !== backGeometry) geometries.add(mesh.geometry);
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (material !== seatMaterial && material !== backMaterial) materials.add(material);
        }
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
    };
  }, [seatSignature]);

  function resetCamera() {
    stageRef.current?.dispatchEvent(new Event("venue-reset"));
  }

  return (
    <div className="venue-3d-wrap">
      <div className="venue-3d-toolbar">
        <span>3D venue · drag to orbit · scroll to zoom</span>
        <button type="button" className="secondary small" onClick={resetCamera}>Reset view</button>
      </div>
      <div className="venue-3d-stage" ref={stageRef}>
        {tooltip && (
          <div className="venue-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
            <strong>{tooltip.seat.id}</strong>
            <span>{tooltip.seat.section} · {tooltip.seat.status.toLowerCase()}</span>
            <span>{formatPoisha(tooltip.seat.price_poisha)}</span>
            <span>{formatBdt(tooltip.seat.price_poisha)}</span>
          </div>
        )}
        {error && <div className="venue-webgl-error" role="status">3D view unavailable: {error} Switch to 2D to select seats.</div>}
      </div>
      <ul className="venue-legend" aria-label="Seat status">
        <li><i className="venue-dot available-dot" />Available</li>
        <li><i className="venue-dot selected-dot" />Selected</li>
        <li><i className="venue-dot unavailable-dot" />Held or sold</li>
      </ul>
      {selected.length > 0 && <p className="subtle">Selected: {selected.join(", ")}</p>}
    </div>
  );
}
