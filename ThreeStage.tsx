import * as React from 'react';
import * as THREE from 'three';
import { useHeroAnimationFrame } from '@crazygl/core';

/* Per-toy click handler — see skill's "button → URL or callback" pattern.
   ONE prop name, two value types. Function → called with the event.
   Non-empty string → treated as URL, navigated to. Empty / undefined →
   no-op. Duplicated here from index.tsx to avoid a circular import
   between the React.lazy stage chunk and the index module. */
function makeClickHandler(
	prop: string | ((e: any) => void) | undefined | null,
) {
	return (e: any) => {
		if (typeof prop === 'function') { prop(e); return; }
		if (typeof prop === 'string' && prop.length > 0) {
			if (typeof window !== 'undefined') window.location.href = prop;
			return;
		}
		// undefined / empty → no-op
	};
}

function isToyClickable(
	prop: string | ((e: any) => void) | undefined | null,
): boolean {
	return typeof prop === 'function' || (typeof prop === 'string' && prop.length > 0);
}

/* ─────────────────────────────────────────────────────────────────────────
   Carousel of Product Toys — Three.js stage.

   See index.tsx for the full design + click pattern. Highlights:
     • Turntable group rotates slowly around Y. Tilted ~10° forward
       around X so the audience sees the toys from slightly above.
     • Per toy: a chunky primitive (cylinder / capsule / cone / rounded
       box), MeshPhysicalMaterial with high-ish roughness for matte
       plastic + a hint of clearcoat. A canvas-rendered face texture
       (emoji + label) sits on the front-facing side, attached as a
       separate Mesh inside the toy's group so it always faces outward
       from the turntable centre (i.e. the toy "looks at" the camera
       from the carousel's perspective).
     • Hover focus: raycast on pointermove → identify hovered toy →
       spring `focusT` toward 1 for that toy, others toward 0. focusT
       drives scale (× hoverScale), Y lift (+0.25), forward Z offset
       (+0.35), and a small tilt back so the front face leans toward
       the camera. Auto-rotation pauses while any toy has focusT > 0.05.
     • Soft contact shadows: a horizontal radial-gradient PlaneGeometry
       under each toy (RGBA texture, alpha-blended). The shadow scales
       with the toy and tracks focus lift.
     • Confetti: a single THREE.Points with N small sparkle particles
       wandering on independent slow trajectories, additive blending,
       no near-plane fade needed (no perspective issue at this depth).
     • Background: a NDC full-bleed gradient plane sampled top→bottom +
       a radial vignette, with a hint of multi-step grain. Skipped when
       `transparentBackground` is true.
     • Lighting: warm key (DirectionalLight from upper-left, slightly
       warm), cool fill (DirectionalLight from upper-back-right), low
       rim. Soft HemisphereLight ambient for the toy-shop ambience.

   References
     - three.js MeshPhysicalMaterial source (Cook-Torrance BRDF + Schlick).
     - Three's PMREMGenerator docs (we skip PMREM here — these toys
       are matte plastic, not chrome, so plain lights are enough).
     - iq's "Smooth Minimum / SDF round-box" for the rounded-box helper.

   Coordinate spaces
     world     — three world units. Turntable centred at origin (y=0).
                 Toy positions live on a circle of radius `R_RING` (2.2)
                 in the X/Z plane. Each toy's BASE sits at world y = 0
                 (the turntable surface). Camera at (0, 1.6, 6.0),
                 lookAt (0, 0.9, 0). Heading copy is centred vertically
                 in the canvas → the visible toy centroid (~y = 0.9)
                 matches the headline's vertical mid (skill rule:
                 "subject and content overlap").
     ndc       — three NDC for raycasting from pointer coords.
     u_input   — wrapper pointer 0..1 (top-left origin); used for
                 camera parallax (±0.4 world units around look-at).
   ───────────────────────────────────────────────────────────────────────── */

type ToyShape = 'cylinder' | 'capsule' | 'cone' | 'box';

type ToySlot = {
	label: string;
	color: string;
	emoji: string;
	shape: ToyShape;
	onClick: string | ((e: any) => void) | undefined | null;
};

interface StageProps {
	rootRef: React.RefObject<HTMLElement | null>;
	size: { width: number; height: number; dpr: number };
	input: { x: number; y: number; active: boolean };
	reducedMotion: boolean;

	toyCount: number;
	rotationSpeed: number;
	hoverScale: number;
	turntableTilt: number;
	pointerParallax: number;

	toys: ToySlot[];
	confettiCount: number;

	bgTop: string;
	bgBottom: string;
	transparentBackground: boolean;
}

/* Constants — geometry / layout. */
const R_RING = 1.85;         // turntable ring radius (world units)
const TURNTABLE_R = 2.45;    // turntable plate radius
const TURNTABLE_H = 0.18;    // turntable plate thickness
const TOY_BASE_R = 0.34;     // approximate base footprint of a toy
const TOY_HEIGHT = 0.92;     // approximate visible height of a toy

/* Build a canvas texture for the toy face (emoji + label).
   Drawn at 512×512, opaque background = the user's toy color so we can
   apply it as an emissive-tinted decal on a flat panel sitting on the
   front face of the toy. */
function drawToyFace(opts: {
	bgColor: string;
	label: string;
	emoji: string;
	size?: number;
}): HTMLCanvasElement {
	const size = opts.size ?? 512;
	const cv = document.createElement('canvas');
	cv.width = size;
	cv.height = size;
	const ctx = cv.getContext('2d')!;
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'high';

	// Floodfill body color so the front cap reads as a continuous toy face.
	ctx.fillStyle = opts.bgColor;
	ctx.fillRect(0, 0, size, size);

	// A subtle inner highlight — a soft top-down gradient on top of the
	// flat colour gives the front face a "domed plastic" feel.
	const sheen = ctx.createLinearGradient(0, 0, 0, size);
	sheen.addColorStop(0.0, 'rgba(255,255,255,0.28)');
	sheen.addColorStop(0.35, 'rgba(255,255,255,0.05)');
	sheen.addColorStop(1.0, 'rgba(0,0,0,0.18)');
	ctx.fillStyle = sheen;
	ctx.fillRect(0, 0, size, size);

	// Emoji glyph — large, centred vertically in the upper 60%.
	const emoji = opts.emoji || '✨';
	const emojiPx = Math.round(size * 0.52);
	const emojiFont = `${emojiPx}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", system-ui, sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.font = emojiFont;
	ctx.fillStyle = '#ffffff';
	ctx.fillText(emoji, size / 2, size * 0.40);

	// Label — chunky lowercase rounded display face, drawn near the
	// bottom of the face plate. Auto-shrink if it's too wide.
	const label = (opts.label || '').trim();
	if (label) {
		let labelPx = Math.round(size * 0.16);
		const family = '"Inter", "Helvetica Neue", system-ui, sans-serif';
		const maxW = size * 0.86;
		for (let i = 0; i < 10; i++) {
			ctx.font = `800 ${labelPx}px ${family}`;
			if (ctx.measureText(label).width <= maxW) break;
			labelPx = Math.round(labelPx * 0.92);
		}
		ctx.font = `800 ${labelPx}px ${family}`;
		// Pill behind the label for legibility — half-transparent black.
		const labelW = ctx.measureText(label).width;
		const padX = size * 0.06;
		const padY = size * 0.025;
		const pillW = labelW + padX * 2;
		const pillH = labelPx + padY * 2;
		const pillX = (size - pillW) / 2;
		const pillY = size * 0.78 - pillH / 2;
		ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
		const r = pillH / 2;
		ctx.beginPath();
		ctx.moveTo(pillX + r, pillY);
		ctx.lineTo(pillX + pillW - r, pillY);
		ctx.quadraticCurveTo(pillX + pillW, pillY, pillX + pillW, pillY + r);
		ctx.lineTo(pillX + pillW, pillY + pillH - r);
		ctx.quadraticCurveTo(pillX + pillW, pillY + pillH, pillX + pillW - r, pillY + pillH);
		ctx.lineTo(pillX + r, pillY + pillH);
		ctx.quadraticCurveTo(pillX, pillY + pillH, pillX, pillY + pillH - r);
		ctx.lineTo(pillX, pillY + r);
		ctx.quadraticCurveTo(pillX, pillY, pillX + r, pillY);
		ctx.closePath();
		ctx.fill();

		ctx.fillStyle = '#ffffff';
		ctx.fillText(label, size / 2, size * 0.78);
	}

	return cv;
}

/* Build a soft circular shadow texture — radial gradient, dark in the
   centre, fully transparent at the edge. Used as an alpha map on a
   horizontal PlaneGeometry below each toy. */
function makeShadowTexture(): HTMLCanvasElement {
	const S = 256;
	const cv = document.createElement('canvas');
	cv.width = S;
	cv.height = S;
	const ctx = cv.getContext('2d')!;
	const grad = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
	grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.55)');
	grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.22)');
	grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, S, S);
	return cv;
}

/* Confetti sparkle — small 4-pointed white twinkle on a transparent bg. */
function makeConfettiTexture(): HTMLCanvasElement {
	const S = 64;
	const cv = document.createElement('canvas');
	cv.width = S;
	cv.height = S;
	const ctx = cv.getContext('2d')!;
	const cx = S / 2;
	const cy = S / 2;
	const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, S * 0.45);
	halo.addColorStop(0.0, 'rgba(255,255,255,0.95)');
	halo.addColorStop(0.45, 'rgba(255,255,255,0.20)');
	halo.addColorStop(1.0, 'rgba(255,255,255,0.0)');
	ctx.fillStyle = halo;
	ctx.fillRect(0, 0, S, S);
	ctx.globalCompositeOperation = 'lighter';
	const drawBlade = (vertical: boolean) => {
		const grad = vertical
			? ctx.createLinearGradient(cx, 0, cx, S)
			: ctx.createLinearGradient(0, cy, S, cy);
		grad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
		grad.addColorStop(0.5, 'rgba(255,255,255,1.0)');
		grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
		ctx.fillStyle = grad;
		if (vertical) {
			ctx.beginPath();
			ctx.moveTo(cx, 0); ctx.lineTo(cx + 1.5, cy);
			ctx.lineTo(cx, S); ctx.lineTo(cx - 1.5, cy); ctx.closePath();
			ctx.fill();
		} else {
			ctx.beginPath();
			ctx.moveTo(0, cy); ctx.lineTo(cx, cy + 1.5);
			ctx.lineTo(S, cy); ctx.lineTo(cx, cy - 1.5); ctx.closePath();
			ctx.fill();
		}
	};
	drawBlade(true);
	drawBlade(false);
	ctx.globalCompositeOperation = 'source-over';
	return cv;
}

/* Build the geometry for a toy shape. Each returns the THREE.BufferGeometry
   plus the "face anchor" (a local-space point + outward-facing normal
   where the front decal panel should sit). For axially-symmetric shapes
   (cylinder, capsule, cone) the decal sits on the FRONT (-Z relative
   to the toy's local frame after the toy is oriented to face outward).
   For the box, the decal sits on the front face. */
type ToyGeomBundle = {
	bodyGeom: THREE.BufferGeometry;
	// Local-space transform for the face decal plane (relative to the toy
	// group origin, which sits at the toy's BASE on the turntable, with
	// +Y up and -Z forward/outward).
	faceTransform: { x: number; y: number; z: number; w: number; h: number };
	// Approximate base half-extent and visible top height (for shadow + lift).
	baseFootprint: number;
	visibleHeight: number;
};

function buildToyGeometry(shape: ToyShape): ToyGeomBundle {
	const baseFootprint = TOY_BASE_R;
	const visibleHeight = TOY_HEIGHT;

	if (shape === 'cylinder') {
		const r = TOY_BASE_R;
		const h = TOY_HEIGHT;
		const g = new THREE.CylinderGeometry(r, r, h, 48, 1, false);
		// Cylinder is centred on origin (y ∈ [-h/2, +h/2]); translate so
		// the BASE sits at y=0, top at y=h.
		g.translate(0, h / 2, 0);
		return {
			bodyGeom: g,
			// Face panel: slightly outside the front of the cylinder (-Z)
			// so it doesn't z-fight. Width ~ 1.1·r·sqrt(2), height ~ 0.7·h.
			faceTransform: { x: 0, y: h * 0.5, z: -(r + 0.005), w: r * 1.55, h: h * 0.62 },
			baseFootprint,
			visibleHeight,
		};
	}

	if (shape === 'capsule') {
		const r = TOY_BASE_R * 0.95;
		const length = TOY_HEIGHT - r * 2; // cylindrical portion
		const g = new THREE.CapsuleGeometry(r, length, 8, 24);
		// Capsule centred on origin; translate base to y=0.
		g.translate(0, TOY_HEIGHT / 2, 0);
		return {
			bodyGeom: g,
			faceTransform: { x: 0, y: TOY_HEIGHT * 0.52, z: -(r + 0.005), w: r * 1.5, h: length * 0.92 },
			baseFootprint: r,
			visibleHeight: TOY_HEIGHT,
		};
	}

	if (shape === 'cone') {
		const r = TOY_BASE_R * 1.05;
		const h = TOY_HEIGHT * 1.05;
		const g = new THREE.ConeGeometry(r, h, 48, 1, false);
		g.translate(0, h / 2, 0);
		return {
			bodyGeom: g,
			// Cone's front slope tilts inward — keep the decal compact
			// and shift it slightly upward where the cone is widest enough.
			faceTransform: { x: 0, y: h * 0.36, z: -(r * 0.72), w: r * 1.10, h: h * 0.5 },
			baseFootprint: r,
			visibleHeight: h,
		};
	}

	// shape === 'box' — chunky rounded box. THREE.BoxGeometry is plenty
	// chunky; we don't need actual rounded bevels for a toy block.
	const w = TOY_BASE_R * 1.7;
	const h = TOY_HEIGHT * 0.95;
	const d = TOY_BASE_R * 1.7;
	const g = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
	g.translate(0, h / 2, 0);
	return {
		bodyGeom: g,
		faceTransform: { x: 0, y: h * 0.5, z: -(d / 2 + 0.005), w: w * 0.92, h: h * 0.78 },
		baseFootprint: Math.max(w, d) / 2,
		visibleHeight: h,
	};
}

function hexColor(c: string): THREE.Color {
	return new THREE.Color(c);
}

export default function ThreeStage(props: StageProps) {
	const {
		rootRef,
		size,
		input,
		reducedMotion,
		toyCount,
		rotationSpeed,
		hoverScale,
		turntableTilt,
		pointerParallax,
		toys,
		confettiCount,
		bgTop,
		bgBottom,
		transparentBackground,
	} = props;

	const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
	const rendererRef = React.useRef<THREE.WebGLRenderer | null>(null);
	const sceneRef = React.useRef<THREE.Scene | null>(null);
	const cameraRef = React.useRef<THREE.PerspectiveCamera | null>(null);

	// Carousel
	const carouselGroupRef = React.useRef<THREE.Group | null>(null);
	const tiltGroupRef = React.useRef<THREE.Group | null>(null);
	const turntableMeshRef = React.useRef<THREE.Mesh | null>(null);

	type ToyEntry = {
		group: THREE.Group;          // outermost — placed on the ring
		facing: THREE.Group;          // child of group — rotates the toy so its
		                              // front face points outward (away from centre)
		focusInner: THREE.Group;      // child of facing — animated for focus
		                              // (scale + Y lift + back-tilt)
		body: THREE.Mesh;             // the toy body itself
		face: THREE.Mesh;             // the face-decal panel
		shadow: THREE.Mesh;           // contact shadow (under the toy, on the turntable)
		shape: ToyShape;
		baseAngle: number;            // baseline ring angle (radians)
		bodyGeomKey: string;
		focusT: number;               // 0..1 — eased focus state
		bodyMaterial: THREE.MeshPhysicalMaterial;
		faceMaterial: THREE.MeshBasicMaterial;
		faceTexture: THREE.CanvasTexture | null;
		geomBundle: ToyGeomBundle;
		labelKey: string;             // change-detection for face redraw
	};
	const toyEntriesRef = React.useRef<ToyEntry[]>([]);
	const hoveredIndexRef = React.useRef<number>(-1);

	// Confetti
	const confettiPointsRef = React.useRef<THREE.Points | null>(null);
	const confettiDataRef = React.useRef<{
		positions: Float32Array;
		bases: Float32Array;
		phases: Float32Array;
		periods: Float32Array;
		amplitudes: Float32Array;
		count: number;
	} | null>(null);
	const confettiTexRef = React.useRef<THREE.CanvasTexture | null>(null);
	const shadowTexRef = React.useRef<THREE.CanvasTexture | null>(null);

	// Background
	const bgMeshRef = React.useRef<THREE.Mesh | null>(null);
	const bgMatRef = React.useRef<THREE.ShaderMaterial | null>(null);

	// State
	const autoYawRef = React.useRef(0);
	const cameraYawRef = React.useRef(0);
	const cameraPitchRef = React.useRef(0);
	const raycasterRef = React.useRef<THREE.Raycaster | null>(null);

	// Track per-slot click handlers in a ref so the pointer-event listener
	// always sees fresh values without re-attaching every prop change.
	const clickPropsRef = React.useRef<Array<ToySlot['onClick']>>([]);
	clickPropsRef.current = toys.slice(0, 8).map((t) => t.onClick);

	const [stageReady, setStageReady] = React.useState(false);

	/* ── Renderer + scene init (one-shot) ─────────────────────────────── */
	React.useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const renderer = new THREE.WebGLRenderer({
			canvas,
			antialias: true,
			alpha: true,
			premultipliedAlpha: false,
			powerPreference: 'high-performance',
		});
		renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
		renderer.outputColorSpace = THREE.SRGBColorSpace;
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.0;
		renderer.setClearColor(0x000000, 0);
		rendererRef.current = renderer;

		const scene = new THREE.Scene();
		// scene.background stays null — gradient plane handles backdrop.
		// (Skill anti-pattern: never `scene.background = equirectTexture`.)
		scene.background = null;
		sceneRef.current = scene;

		const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
		camera.position.set(0, 1.45, 6.6);
		camera.lookAt(0, 0.72, 0);
		cameraRef.current = camera;

		// Lights — warm key, cool fill, soft rim, ambient hemisphere.
		// Intensities are roughly π× the legacy values to match the
		// physical-units convention introduced in three r155 (no IBL is
		// used here, so direct lights have to do all the lifting and the
		// old r150 numbers undershoot midtone brightness noticeably).
		const ambient = new THREE.HemisphereLight(0xfff1d8, 0xb78b9a, 1.7);
		scene.add(ambient);

		const key = new THREE.DirectionalLight(0xfff0d8, 5.0);
		key.position.set(-3.5, 5.5, 4.5);
		scene.add(key);

		const fill = new THREE.DirectionalLight(0xc8e2ff, 2.0);
		fill.position.set(4.5, 4.0, -2.5);
		scene.add(fill);

		const rim = new THREE.DirectionalLight(0xffe1ee, 1.2);
		rim.position.set(0.0, 2.5, -5.0);
		scene.add(rim);

		// Background gradient — full-bleed NDC quad.
		const bgGeom = new THREE.PlaneGeometry(2, 2);
		const bgMat = new THREE.ShaderMaterial({
			vertexShader: BG_VERT,
			fragmentShader: BG_FRAG,
			depthWrite: false,
			depthTest: false,
			uniforms: {
				u_top: { value: hexColor(bgTop) },
				u_bot: { value: hexColor(bgBottom) },
				u_time: { value: 0 },
				u_transparent: { value: transparentBackground ? 1.0 : 0.0 },
			},
			// Keep the backdrop in Three's opaque render pass. Transparent
			// materials are sorted into the late transparent pass; with a
			// full-screen quad that means the background paints over the
			// opaque toy meshes, leaving only later transparent confetti
			// visible. For transparentBackground we hide the mesh entirely
			// instead of relying on alpha 0.
			transparent: false,
		});
		const bgMesh = new THREE.Mesh(bgGeom, bgMat);
		bgMesh.frustumCulled = false;
		bgMesh.renderOrder = -10;
		bgMesh.visible = !transparentBackground;
		scene.add(bgMesh);
		bgMeshRef.current = bgMesh;
		bgMatRef.current = bgMat;

		// Tilt group — wraps the carousel + turntable so the whole stage
		// tilts together. Carousel spins inside the tilt frame.
		const tiltGroup = new THREE.Group();
		scene.add(tiltGroup);
		tiltGroupRef.current = tiltGroup;

		const carouselGroup = new THREE.Group();
		tiltGroup.add(carouselGroup);
		carouselGroupRef.current = carouselGroup;

		// Turntable — a wide flat cylinder that the toys stand on.
		// Surface colour is a creamy off-white with a touch of warmth.
		const turntableGeom = new THREE.CylinderGeometry(TURNTABLE_R, TURNTABLE_R, TURNTABLE_H, 64, 1, false);
		// Translate so the TOP of the turntable sits at y=0 (i.e. the toys
		// stand on y=0 with their base meshes already translated to y=0).
		turntableGeom.translate(0, -TURNTABLE_H / 2, 0);
		const turntableMat = new THREE.MeshPhysicalMaterial({
			color: new THREE.Color('#f6e7d5'),
			roughness: 0.65,
			metalness: 0.0,
			clearcoat: 0.25,
			clearcoatRoughness: 0.45,
		});
		const turntable = new THREE.Mesh(turntableGeom, turntableMat);
		tiltGroup.add(turntable);
		turntableMeshRef.current = turntable;

		// Shadow + confetti textures (built once, reused).
		const shadowCanvas = makeShadowTexture();
		const shadowTex = new THREE.CanvasTexture(shadowCanvas);
		shadowTex.colorSpace = THREE.SRGBColorSpace;
		shadowTex.minFilter = THREE.LinearFilter;
		shadowTex.magFilter = THREE.LinearFilter;
		shadowTexRef.current = shadowTex;

		const confettiCanvas = makeConfettiTexture();
		const confettiTex = new THREE.CanvasTexture(confettiCanvas);
		confettiTex.colorSpace = THREE.SRGBColorSpace;
		confettiTex.minFilter = THREE.LinearFilter;
		confettiTex.magFilter = THREE.LinearFilter;
		confettiTexRef.current = confettiTex;

		raycasterRef.current = new THREE.Raycaster();

		setStageReady(true);

		return () => {
			cancelAnimationFrame(0);
			// Toys
			for (const t of toyEntriesRef.current) {
				t.body.geometry?.dispose?.();
				t.face.geometry?.dispose?.();
				t.shadow.geometry?.dispose?.();
				t.bodyMaterial?.dispose?.();
				t.faceMaterial?.dispose?.();
				t.faceTexture?.dispose?.();
				(t.shadow.material as THREE.MeshBasicMaterial | undefined)?.dispose?.();
			}
			toyEntriesRef.current = [];
			// Confetti
			confettiPointsRef.current?.geometry?.dispose?.();
			(confettiPointsRef.current?.material as THREE.PointsMaterial | undefined)?.dispose?.();
			confettiTexRef.current?.dispose?.();
			shadowTexRef.current?.dispose?.();
			// Turntable
			turntableMeshRef.current?.geometry?.dispose?.();
			(turntableMeshRef.current?.material as THREE.Material | undefined)?.dispose?.();
			// BG
			bgMatRef.current?.dispose?.();
			bgMeshRef.current?.geometry?.dispose?.();
			renderer.dispose();
			rendererRef.current = null;
			sceneRef.current = null;
		};
		// One-shot init — no deps so we don't recreate WebGL contexts.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	/* ── Resize ───────────────────────────────────────────────────────── */
	React.useEffect(() => {
		const renderer = rendererRef.current;
		const camera = cameraRef.current;
		if (!renderer || !camera) return;
		const w = Math.max(1, Math.floor(size.width));
		const h = Math.max(1, Math.floor(size.height));
		renderer.setSize(w, h, false);
		camera.aspect = w / h;
		camera.updateProjectionMatrix();
	}, [size.width, size.height]);

	/* ── Background colour uniforms (in-place mutation) ───────────────── */
	React.useEffect(() => {
		const mat = bgMatRef.current;
		if (!mat) return;
		(mat.uniforms.u_top.value as THREE.Color).set(bgTop);
		(mat.uniforms.u_bot.value as THREE.Color).set(bgBottom);
		mat.uniforms.u_transparent.value = transparentBackground ? 1.0 : 0.0;
		const bg = bgMeshRef.current;
		if (bg) bg.visible = !transparentBackground;
	}, [bgTop, bgBottom, transparentBackground]);

	/* ── Turntable tilt (mutated in place — no rebuild) ───────────────── */
	React.useEffect(() => {
		const tilt = tiltGroupRef.current;
		if (!tilt) return;
		// Forward tilt: rotate around X. Positive value tilts the top
		// (back of the turntable) AWAY from the camera, dropping the
		// front toward us — that's the "display stand" pose.
		tilt.rotation.x = -((turntableTilt || 0) * Math.PI) / 180;
	}, [turntableTilt]);

	/* ── Build / rebuild toy meshes when the toy set changes ──────────── */
	// We rebuild geometry only when shape changes (per slot); colour /
	// label / emoji mutate textures + material colour in place.
	React.useEffect(() => {
		if (!stageReady) return;
		const scene = sceneRef.current;
		const carousel = carouselGroupRef.current;
		const shadowTex = shadowTexRef.current;
		if (!scene || !carousel || !shadowTex) return;

		const wantedCount = Math.max(3, Math.min(8, Math.round(toyCount || 6)));

		// Ensure entries array has the right length. Each slot in `toys` is
		// stable by index — we mount/unmount the meshes attached to the
		// scene based on `wantedCount`.
		const entries = toyEntriesRef.current;

		// Helper — build a fresh entry for slot index `i` with the given
		// toy data. Builds geometry, material, face texture, shadow.
		const buildEntry = (i: number, slot: ToySlot): ToyEntry => {
			const geomBundle = buildToyGeometry(slot.shape);

			const bodyMat = new THREE.MeshPhysicalMaterial({
				color: hexColor(slot.color),
				roughness: 0.55,
				metalness: 0.0,
				clearcoat: 0.6,
				clearcoatRoughness: 0.22,
				// Emissive of the same hue at low intensity guarantees the
				// toy reads as its own colour even before lights kick in
				// — three r155+ uses physical units, so the legacy 1.x
				// directional intensities can render very dim without an
				// IBL/PMREM environment to lift mid-tones. The emissive
				// floor turns the toy from "barely lit pastel cylinder"
				// into "clearly visible plastic toy" without changing the
				// art direction.
				emissive: hexColor(slot.color),
				emissiveIntensity: 0.35,
			});
			const body = new THREE.Mesh(geomBundle.bodyGeom, bodyMat);
			body.visible = true;
			body.frustumCulled = true;

			// Face panel — a thin plane with a CanvasTexture decal.
			const ft = geomBundle.faceTransform;
			const faceGeom = new THREE.PlaneGeometry(ft.w, ft.h);
			const canvas = drawToyFace({ bgColor: slot.color, label: slot.label, emoji: slot.emoji });
			const faceTex = new THREE.CanvasTexture(canvas);
			faceTex.colorSpace = THREE.SRGBColorSpace;
			faceTex.anisotropy = 4;
			faceTex.minFilter = THREE.LinearMipMapLinearFilter;
			faceTex.magFilter = THREE.LinearFilter;
			faceTex.generateMipmaps = true;
			const faceMat = new THREE.MeshBasicMaterial({
				map: faceTex,
				transparent: false,
				// Toned down a touch so the face panel matches the lit body
				// approximately — MeshBasicMaterial is unlit so it can read
				// brighter than the surrounding shaded geometry.
				color: new THREE.Color(0.94, 0.94, 0.94),
				toneMapped: true,
			});
			const face = new THREE.Mesh(faceGeom, faceMat);
			face.position.set(ft.x, ft.y, ft.z);
			// PlaneGeometry's FRONT face is at +Z in its local frame, but the
			// face decal sits at the toy's local -Z (the "front" of the toy in
			// the toy's frame). Without flipping, the visible side of the plane
			// would point INWARD (toward the toy body), so the camera — which
			// is outside the toy — sees the back side, which is culled
			// (default `side: FrontSide`). Rotate 180° around Y so the
			// plane's front normal points outward along -Z (toward the camera
			// once the parent `facing` group rotates -Z to the outward
			// radial). Without this, every toy's face decal is invisible and
			// you see only the bare cylinder/capsule body — the symptom that
			// reads as "the toys look transparent / blank".
			face.rotation.y = Math.PI;
			face.renderOrder = 1; // draw in front of the body cap

			// Soft contact shadow — horizontal radial-gradient plane sitting
			// just above the turntable surface (y = 0.005 to avoid z-fight).
			const shadowSize = geomBundle.baseFootprint * 3.0;
			const shadowGeom = new THREE.PlaneGeometry(shadowSize, shadowSize);
			const shadowMat = new THREE.MeshBasicMaterial({
				map: shadowTex,
				transparent: true,
				depthWrite: false,
				opacity: 0.85,
				color: 0x1a0f12,
			});
			const shadow = new THREE.Mesh(shadowGeom, shadowMat);
			shadow.rotation.x = -Math.PI / 2;
			shadow.position.set(0, 0.006, 0);
			shadow.renderOrder = -1;

			// Groups: ring placement + outward-facing pivot + focus pivot.
			const group = new THREE.Group();
			const facing = new THREE.Group();
			const focusInner = new THREE.Group();
			focusInner.add(body);
			focusInner.add(face);
			facing.add(focusInner);
			group.add(facing);
			group.add(shadow); // shadow stays on the turntable, doesn't lift with toy

			return {
				group,
				facing,
				focusInner,
				body,
				face,
				shadow,
				shape: slot.shape,
				baseAngle: 0, // assigned in the layout pass
				bodyGeomKey: slot.shape,
				focusT: 0,
				bodyMaterial: bodyMat,
				faceMaterial: faceMat,
				faceTexture: faceTex,
				geomBundle,
				labelKey: `${slot.label}|${slot.emoji}|${slot.color}`,
			};
		};

		// Grow the array if needed.
		while (entries.length < wantedCount) {
			const idx = entries.length;
			const slot = toys[idx] ?? toys[0];
			const e = buildEntry(idx, slot);
			carousel.add(e.group);
			entries.push(e);
		}

		// Detach + dispose any entries beyond the wanted count.
		while (entries.length > wantedCount) {
			const e = entries.pop()!;
			carousel.remove(e.group);
			e.body.geometry?.dispose?.();
			e.face.geometry?.dispose?.();
			e.shadow.geometry?.dispose?.();
			e.bodyMaterial?.dispose?.();
			e.faceMaterial?.dispose?.();
			e.faceTexture?.dispose?.();
			(e.shadow.material as THREE.MeshBasicMaterial).dispose?.();
		}

		// Per-slot updates: geometry rebuild on shape change, otherwise
		// just mutate colour / face texture in place.
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const slot = toys[i] ?? toys[0];

			// Shape change → rebuild geometry + face anchor.
			if (e.bodyGeomKey !== slot.shape) {
				e.body.geometry.dispose();
				e.face.geometry.dispose();
				e.shadow.geometry.dispose();
				const bundle = buildToyGeometry(slot.shape);
				e.body.geometry = bundle.bodyGeom;
				const ft = bundle.faceTransform;
				e.face.geometry = new THREE.PlaneGeometry(ft.w, ft.h);
				e.face.position.set(ft.x, ft.y, ft.z);
				const shadowSize = bundle.baseFootprint * 3.0;
				e.shadow.geometry = new THREE.PlaneGeometry(shadowSize, shadowSize);
				e.shape = slot.shape;
				e.bodyGeomKey = slot.shape;
				e.geomBundle = bundle;
			}

			// Colour mutation (mat.color is shared with face bg — set both).
			e.bodyMaterial.color.set(slot.color);
			// Keep the emissive tint in sync so the toy reads even in dim
			// lighting (three r155+ uses physical units → legacy intensities
			// read much darker than they did before the switch).
			e.bodyMaterial.emissive.set(slot.color);

			// Redraw the face texture if label/emoji/colour changed.
			const key = `${slot.label}|${slot.emoji}|${slot.color}`;
			if (e.labelKey !== key) {
				const canvas = drawToyFace({ bgColor: slot.color, label: slot.label, emoji: slot.emoji });
				// Reuse the existing CanvasTexture by swapping its source image —
				// THREE doesn't expose a clean swap, so dispose + recreate is
				// simplest. Don't dispose more than once per change.
				e.faceTexture?.dispose();
				const tex = new THREE.CanvasTexture(canvas);
				tex.colorSpace = THREE.SRGBColorSpace;
				tex.anisotropy = 4;
				tex.minFilter = THREE.LinearMipMapLinearFilter;
				tex.magFilter = THREE.LinearFilter;
				tex.generateMipmaps = true;
				e.faceTexture = tex;
				e.faceMaterial.map = tex;
				e.faceMaterial.needsUpdate = true;
				e.labelKey = key;
			}
		}

		// Layout pass — place each entry around the ring at its base angle.
		const n = entries.length;
		for (let i = 0; i < n; i++) {
			const e = entries[i];
			const baseAngle = (i / n) * Math.PI * 2;
			e.baseAngle = baseAngle;
			// Position on the ring in the carousel's local frame (carousel
			// spins around Y). Toys at angle θ sit at:
			//   x = R · sin(θ)
			//   z = R · cos(θ)   (so θ=0 points TOWARDS +Z, i.e. AWAY from camera at base)
			// We want θ=0 to point TOWARDS camera initially — so use:
			//   x = R · sin(θ), z = -R · cos(θ) ? No: we want θ=0 toward camera
			//   so at θ=0: x=0, z = -R · 1 ... but camera is at +Z, so we want
			//   the toy CLOSER to the camera. Camera at z=+6, so z = R · cos(θ)
			//   places θ=0 toward camera. Use that.
			e.group.position.x = R_RING * Math.sin(baseAngle);
			e.group.position.z = R_RING * Math.cos(baseAngle);
			e.group.position.y = 0;
			// `facing` rotates the toy so its FRONT (-Z in local coords)
			// points OUTWARD from the carousel centre (away from origin).
			// The outward direction at angle θ is (sin θ, 0, cos θ); we want
			// the toy's local -Z to point along that. THREE's lookAt uses
			// +Z = forward, so rotate the facing group by π + baseAngle so
			// that local -Z aligns with the outward radial.
			e.facing.rotation.y = baseAngle; // -Z then points along (sin θ, 0, cos θ) negated → inward
			// Actually we want OUTWARD. baseAngle places -Z along negative
			// outward; flip by adding π.
			e.facing.rotation.y = baseAngle + Math.PI;
		}

		// Re-layer pass complete. Refresh raycaster target list lazily on next frame.
	}, [stageReady, toyCount, toys]);

	/* ── Confetti — rebuild when count changes ───────────────────────── */
	React.useEffect(() => {
		if (!stageReady) return;
		const scene = sceneRef.current;
		const tex = confettiTexRef.current;
		if (!scene || !tex) return;

		// Remove previous confetti object if any.
		if (confettiPointsRef.current) {
			scene.remove(confettiPointsRef.current);
			confettiPointsRef.current.geometry?.dispose?.();
			(confettiPointsRef.current.material as THREE.PointsMaterial).dispose?.();
			confettiPointsRef.current = null;
		}

		const N = Math.max(0, Math.min(120, Math.round(confettiCount || 0)));
		if (N <= 0) {
			confettiDataRef.current = null;
			return;
		}

		// Allocate per-particle state once.
		const positions = new Float32Array(N * 3);
		const bases = new Float32Array(N * 3);
		const phases = new Float32Array(N);
		const periods = new Float32Array(N);
		const amplitudes = new Float32Array(N * 3);

		// Spread the confetti across a wide volume around / above / behind
		// the carousel so it fills the frame.
		for (let i = 0; i < N; i++) {
			// Deterministic-feeling pseudo-random (we don't strictly need
			// SSR-stable here because confetti is a decorative client-side
			// effect, but using Math.random() inside an effect — not at
			// module scope — keeps SSR clean).
			const r = Math.random;
			const x = (r() * 2 - 1) * 5.5;
			const y = -0.6 + r() * 4.5;
			const z = -2.5 + r() * 5.5;
			bases[i * 3 + 0] = x;
			bases[i * 3 + 1] = y;
			bases[i * 3 + 2] = z;
			positions[i * 3 + 0] = x;
			positions[i * 3 + 1] = y;
			positions[i * 3 + 2] = z;
			phases[i] = r() * Math.PI * 2;
			periods[i] = 6 + r() * 10;
			amplitudes[i * 3 + 0] = 0.35 + r() * 0.6;
			amplitudes[i * 3 + 1] = 0.45 + r() * 0.85;
			amplitudes[i * 3 + 2] = 0.25 + r() * 0.5;
		}

		const geom = new THREE.BufferGeometry();
		geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

		const mat = new THREE.PointsMaterial({
			map: tex,
			size: 0.22,
			transparent: true,
			depthWrite: false,
			blending: THREE.AdditiveBlending,
			color: 0xffffff,
			sizeAttenuation: true,
		});

		const points = new THREE.Points(geom, mat);
		points.renderOrder = 5;
		scene.add(points);
		confettiPointsRef.current = points;
		confettiDataRef.current = { positions, bases, phases, periods, amplitudes, count: N };
	}, [stageReady, confettiCount]);

	/* ── Pointer events on the canvas (hover + click) ─────────────────── */
	React.useEffect(() => {
		if (!stageReady) return;
		const canvas = canvasRef.current;
		const raycaster = raycasterRef.current;
		const camera = cameraRef.current;
		if (!canvas || !raycaster || !camera) return;

		const ndc = new THREE.Vector2();

		// Pre-build the target list — refresh from a ref each test so we
		// don't allocate per-event arrays. (`targetsRef` is rebuilt only
		// when the toy entries actually change.)
		const targetsRef = { current: [] as THREE.Object3D[] };
		const rebuildTargets = () => {
			targetsRef.current = toyEntriesRef.current.map((e) => e.body);
		};
		rebuildTargets();

		// When toy set changes, the effect that builds entries above runs,
		// but it doesn't notify this handler — observe via a MutationObserver
		// substitute: refresh targets at every pointermove. That's cheap
		// (~8 element map) and keeps things correct without extra plumbing.
		const hitTest = (e: PointerEvent): number => {
			if (targetsRef.current.length !== toyEntriesRef.current.length) {
				rebuildTargets();
			}
			const rect = canvas.getBoundingClientRect();
			ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
			ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
			raycaster.setFromCamera(ndc, camera);
			const hits = raycaster.intersectObjects(targetsRef.current, false);
			if (hits.length === 0) return -1;
			return targetsRef.current.indexOf(hits[0].object);
		};

		const refreshCursor = () => {
			const idx = hoveredIndexRef.current;
			const clickable = idx >= 0
				? isToyClickable(clickPropsRef.current[idx])
				: false;
			canvas.style.cursor = idx >= 0 ? (clickable ? 'pointer' : 'default') : 'default';
		};

		const DRAG_PX = 6;
		let pressDown: { x: number; y: number; idx: number; pointerId: number } | null = null;

		const onMove = (e: PointerEvent) => {
			hoveredIndexRef.current = hitTest(e);
			refreshCursor();
		};
		const onLeave = () => {
			hoveredIndexRef.current = -1;
			canvas.style.cursor = 'default';
		};
		const onDown = (e: PointerEvent) => {
			const idx = hitTest(e);
			if (idx < 0) { pressDown = null; return; }
			pressDown = { x: e.clientX, y: e.clientY, idx, pointerId: e.pointerId };
		};
		const onUp = (e: PointerEvent) => {
			if (!pressDown || pressDown.pointerId !== e.pointerId) {
				pressDown = null;
				return;
			}
			const dx = e.clientX - pressDown.x;
			const dy = e.clientY - pressDown.y;
			const drag = Math.sqrt(dx * dx + dy * dy);
			const startIdx = pressDown.idx;
			pressDown = null;
			if (drag > DRAG_PX) return;
			const releaseIdx = hitTest(e);
			if (releaseIdx !== startIdx) return;
			makeClickHandler(clickPropsRef.current[startIdx])(e);
		};
		const onCancel = () => { pressDown = null; };

		canvas.addEventListener('pointermove', onMove, { passive: true });
		canvas.addEventListener('pointerleave', onLeave, { passive: true });
		canvas.addEventListener('pointerdown', onDown, { passive: true });
		canvas.addEventListener('pointerup', onUp, { passive: true });
		canvas.addEventListener('pointercancel', onCancel, { passive: true });

		return () => {
			canvas.removeEventListener('pointermove', onMove as any);
			canvas.removeEventListener('pointerleave', onLeave as any);
			canvas.removeEventListener('pointerdown', onDown as any);
			canvas.removeEventListener('pointerup', onUp as any);
			canvas.removeEventListener('pointercancel', onCancel as any);
		};
	}, [stageReady]);

	/* ── Animation loop ───────────────────────────────────────────────── */
	useHeroAnimationFrame(rootRef, ({ delta, elapsed }) => {
		const renderer = rendererRef.current;
		const scene = sceneRef.current;
		const camera = cameraRef.current;
		const carousel = carouselGroupRef.current;
		if (!renderer || !scene || !camera || !carousel) return;
		const dt = Math.min(0.05, Math.max(0.0001, delta || 0.016));

		const motion = !reducedMotion;
		const entries = toyEntriesRef.current;
		const hoveredIdx = hoveredIndexRef.current;

		// Update focus targets — hovered = 1, others = 0.
		// Spring decay: a ~150ms time constant feels snappy without snapping.
		const TC = 0.15;
		const k = 1 - Math.exp(-dt / TC);
		let anyFocused = 0;
		for (let i = 0; i < entries.length; i++) {
			const target = i === hoveredIdx ? 1 : 0;
			entries[i].focusT += (target - entries[i].focusT) * k;
			if (entries[i].focusT > 0.04) anyFocused = Math.max(anyFocused, entries[i].focusT);
		}

		// Auto-rotation — paused while any toy is focused. Smooth pause by
		// scaling the rotation speed by (1 - anyFocused).
		if (motion) {
			autoYawRef.current += (rotationSpeed || 0) * (1 - anyFocused) * dt;
		}
		carousel.rotation.y = autoYawRef.current;

		// Camera parallax — pointer drives camera sway around the look-at.
		const ix = (input && typeof input.x === 'number') ? input.x : 0.5;
		const iy = (input && typeof input.y === 'number') ? input.y : 0.5;
		const px = (ix * 2 - 1);
		const py = (iy * 2 - 1);
		const paraStrength = pointerParallax || 0;
		const camYawTarget = px * 0.18 * paraStrength;
		const camPitchTarget = -py * 0.10 * paraStrength;
		const camTC = 0.25;
		const camK = 1 - Math.exp(-dt / camTC);
		cameraYawRef.current += (camYawTarget - cameraYawRef.current) * camK;
		cameraPitchRef.current += (camPitchTarget - cameraPitchRef.current) * camK;

		const baseCamX = 0;
		const baseCamY = 1.45;
		const baseCamZ = 6.6;
		// Orbit camera around the look-at point. Yaw rotates around Y,
		// pitch tilts vertically.
		const lookY = 0.72;
		const radius = Math.hypot(baseCamX, baseCamZ);
		const yawA = cameraYawRef.current;
		const pitchA = cameraPitchRef.current;
		const cx = Math.sin(yawA) * radius;
		const cz = Math.cos(yawA) * radius;
		camera.position.set(cx, baseCamY + pitchA * 1.2, cz);
		camera.lookAt(0, lookY, 0);

		// Per-toy focus animation — scale, lift, lean toward camera.
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const f = e.focusT;
			const scale = 1 + (hoverScale - 1) * f;
			e.focusInner.scale.setScalar(scale);
			// Lift: focused toy rises ~0.25 world units.
			e.focusInner.position.y = 0.25 * f;
			// Lean: rotate the focusInner around X (negative = forward) so
			// the top of the toy tips slightly toward the camera. Small —
			// 8° max — to keep the toy upright.
			e.focusInner.rotation.x = -0.14 * f;
			// Shadow scale + opacity follows focus: bigger + fainter when
			// the toy lifts (consistent with real distance-from-surface).
			const shadowScale = 1 + 0.55 * f;
			e.shadow.scale.setScalar(shadowScale);
			(e.shadow.material as THREE.MeshBasicMaterial).opacity = Math.max(0.35, 0.85 - 0.4 * f);
			// Body breathing — tiny y-axis bob for non-focused toys to keep
			// the carousel "alive" even before user interaction.
			if (motion) {
				const breath = (1 - f) * 0.04 * Math.sin(elapsed * 1.2 + e.baseAngle * 1.7);
				e.body.position.y = breath;
				e.face.position.y = e.geomBundle.faceTransform.y + breath;
			} else {
				e.body.position.y = 0;
				e.face.position.y = e.geomBundle.faceTransform.y;
			}
		}

		// Turntable wobble — tiny vertical breathing to soften static-card feel.
		if (motion) {
			const tilt = tiltGroupRef.current;
			if (tilt) {
				tilt.position.y = 0.02 * Math.sin(elapsed * 0.7);
			}
		}

		// Confetti drift — each particle wanders on a slow lissajous around
		// its base position. CPU update; cheap for ≤ 120 particles.
		const cdata = confettiDataRef.current;
		const cpoints = confettiPointsRef.current;
		if (cdata && cpoints && motion) {
			const pos = cdata.positions;
			const bases = cdata.bases;
			const phases = cdata.phases;
			const periods = cdata.periods;
			const amps = cdata.amplitudes;
			for (let i = 0; i < cdata.count; i++) {
				const t = elapsed * 0.2;
				const ph = phases[i];
				const per = periods[i];
				const ax = amps[i * 3 + 0];
				const ay = amps[i * 3 + 1];
				const az = amps[i * 3 + 2];
				const ang = (t / per) * Math.PI * 2 + ph;
				pos[i * 3 + 0] = bases[i * 3 + 0] + Math.sin(ang * 0.9) * ax;
				pos[i * 3 + 1] = bases[i * 3 + 1] + Math.cos(ang * 0.7 + 1.3) * ay;
				pos[i * 3 + 2] = bases[i * 3 + 2] + Math.sin(ang * 1.1 + 2.1) * az;
			}
			cpoints.geometry.attributes.position.needsUpdate = true;
		}

		// Background time uniform — slow drift on the gradient grain.
		const bgMat = bgMatRef.current;
		if (bgMat) {
			bgMat.uniforms.u_time.value = elapsed;
		}

		renderer.render(scene, camera);
	});

	return (
		<canvas
			ref={canvasRef}
			className="crazygl-copt-canvas"
			aria-hidden="true"
		/>
	);
}

/* ─── Background shader ─────────────────────────────────────────────────
   Warm pastel radial gradient — top colour at the top of the canvas, bottom
   colour at the bottom, with a soft radial vignette darkening the corners
   and a very subtle multi-step hash grain (skill rule: NOT fract(sin)).
   Honours `u_transparent` — when set to 1.0, the shader writes
   alpha = 0 so the canvas composites onto the page background instead.

   Coordinate spaces:
     vUv     — fragment UV [0..1]², origin bottom-left (THREE default)
     uv      — top-left origin (uv.y = 1 - vUv.y)
   ───────────────────────────────────────────────────────────────────────── */
const BG_VERT = /* glsl */ `
	varying vec2 vUv;
	void main() {
		vUv = uv;
		gl_Position = vec4(position.xy, 0.0, 1.0);
	}
`;

const BG_FRAG = /* glsl */ `
	precision highp float;
	uniform vec3 u_top;
	uniform vec3 u_bot;
	uniform float u_time;
	uniform float u_transparent;
	varying vec2 vUv;

	// Multi-step non-linear hash (catalog rule — NEVER fract(sin)).
	float hash(vec2 fc, float seed) {
		vec2 p = fract((fc + vec2(seed * 7919.0, seed * 1283.0)) * vec2(123.34, 456.21));
		p += dot(p, p + 45.32);
		return fract(p.x * p.y);
	}

	void main() {
		if (u_transparent > 0.5) {
			gl_FragColor = vec4(0.0);
			return;
		}
		vec2 uv = vec2(vUv.x, 1.0 - vUv.y);

		// Vertical gradient with a soft 's-curve' so mid-blend is smooth.
		float t = clamp(uv.y, 0.0, 1.0);
		t = t * t * (3.0 - 2.0 * t);
		vec3 col = mix(u_top, u_bot, t);

		// Radial vignette — anchor brightest area centre-upper.
		vec2 c = uv - vec2(0.5, 0.42);
		float r = length(c);
		float vign = smoothstep(0.95, 0.30, r);
		col *= mix(0.85, 1.0, vign);

		// Soft warmth boost at the centre (light highlights the stage).
		float warmFalloff = exp(-r * r * 6.0);
		col += vec3(0.08, 0.05, 0.03) * warmFalloff;

		// Very subtle film grain — multi-step hash, fast-wrapping seed.
		float seed = fract(u_time * 71.41);
		float g = hash(gl_FragCoord.xy, seed) - 0.5;
		col += g * 0.012;

		gl_FragColor = vec4(col, 1.0);
	}
`;
