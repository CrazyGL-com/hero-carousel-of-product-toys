import * as React from 'react';
import CrazyGLWrapper, {
	useContent,
	useHeroReady,
	type HeroComponentProps,
} from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';

/* ─────────────────────────────────────────────────────────────────────────
   Carousel of Product Toys

   A slow turntable carousel where 3–8 chunky "toy" objects (cylinder /
   capsule / cone / rounded-box primitives, each with a canvas-rendered
   face label) orbit around the headline like collectibles on a display
   stand. Hovering a toy scales it up + lifts it + tilts it toward the
   camera while the others gently shrink; the auto-rotation pauses while
   any toy is hovered. Clicking a toy fires its `onToy{N}Click` prop —
   ONE prop name that accepts either a string URL (settable from the
   customizer) or a function (settable in code).

   Composition strategy
     - Three.js scene: a circular turntable plane (thin cylinder, tilted
       ~10° forward), 5–8 toy meshes standing on it, a soft contact
       shadow per toy via a radial-gradient PlaneGeometry beneath each.
     - Toy material: MeshPhysicalMaterial with high-ish roughness so it
       reads as matte plastic-toy, light clearcoat for the toy-store
       sheen, and the user's `toy{N}Color` as the base. A canvas-rendered
       face texture (emoji glyph + label) is applied to the front-facing
       cap of each shape.
     - Lighting: warm key from upper-front-left, cool fill from
       upper-back-right, slight rim from behind. Soft ambient.
     - Confetti: instanced small white-tinted sparkle particles slowly
       drifting across the scene on independent paths (CPU sim, single
       Points object with additive blending).
     - Background: warm pastel radial gradient — top + bottom colors
       blended through a vertical lerp + radial vignette. Drops away
       entirely when `transparentBackground` is on (skill rule:
       supportsTransparency).

   Physics statement
     This hero is decorative motion design, not a physical simulation.
     The materials are PBR (Cook-Torrance microfacet, Schlick Fresnel)
     via Three's MeshPhysicalMaterial — that's "physical-enough" for
     toy plastic. No fluids, no refraction, no metaballs.

   Click pattern — per the skill's "button → URL or callback" rule
     One prop per toy slot: `onToy1Click` … `onToy8Click`. Each accepts
     EITHER a function (called with the PointerEvent) OR a non-empty
     string (treated as a URL; navigated to via window.location.href).
     The customizer always wires a string; code can override with a
     function. `makeClickHandler` does the runtime type-dispatch.

   Coordinate spaces
     world  — three units. Turntable centred at origin, camera at
              (0, 1.6, 6.0) looking at (0, 0.9, 0). Toys placed on a
              circle radius=2.2 in the (X, Z) plane, then the whole
              turntable group is tilted by `turntableTilt`° around X.
     ndc    — three NDC for raycasting from pointer coords.
     u_input — wrapper pointer 0..1 (top-left origin); drives camera
              parallax in (±0.4 world units) around the look-at.
   ───────────────────────────────────────────────────────────────────────── */

const ThreeStage = React.lazy(() => import('./ThreeStage'));

type ToyShape = 'cylinder' | 'capsule' | 'cone' | 'box';

function CarouselOfProductToysHero(props: HeroComponentProps) {
	const {
		size,
		input,
		reducedMotion,
		rootRef,

		// Carousel
		toyCount = 6,
		rotationSpeed = 0.05,
		hoverScale = 1.25,
		turntableTilt = 10,
		pointerParallax = 0.4,

		// Per-toy data
		toy1Label = 'Inbox',  toy1Color = '#ff7ea6', toy1Emoji = '💌', toy1Shape = 'cylinder' as ToyShape,
		toy2Label = 'Tasks',  toy2Color = '#7cc7ff', toy2Emoji = '✅', toy2Shape = 'capsule' as ToyShape,
		toy3Label = 'Notes',  toy3Color = '#ffd166', toy3Emoji = '📝', toy3Shape = 'box' as ToyShape,
		toy4Label = 'Calls',  toy4Color = '#b6e388', toy4Emoji = '📞', toy4Shape = 'cone' as ToyShape,
		toy5Label = 'Docs',   toy5Color = '#c5a4ff', toy5Emoji = '📚', toy5Shape = 'cylinder' as ToyShape,
		toy6Label = 'Charts', toy6Color = '#ff9b6a', toy6Emoji = '📊', toy6Shape = 'box' as ToyShape,
		toy7Label = 'Pay',    toy7Color = '#5be4c4', toy7Emoji = '💳', toy7Shape = 'capsule' as ToyShape,
		toy8Label = 'Mail',   toy8Color = '#ffb3d9', toy8Emoji = '✉️', toy8Shape = 'cylinder' as ToyShape,

		// Per-toy click handlers — ONE prop, two value types.
		onToy1Click,
		onToy2Click,
		onToy3Click,
		onToy4Click,
		onToy5Click,
		onToy6Click,
		onToy7Click,
		onToy8Click,

		// Confetti
		confettiCount = 40,

		// Background
		bgTop = '#ffe7c2',
		bgBottom = '#ffc1d6',
		transparentBackground = false,
	} = props as any;

	const content = useContent(props);
	useHeroReady(props);
	const [mounted, setMounted] = React.useState(false);
	React.useEffect(() => setMounted(true), []);

	// Aggregate per-toy slots into a single stable array reference (rebuilt
	// only when the slot data actually changes). The stage consumes this.
	const toys = React.useMemo(() => ([
		{ label: toy1Label, color: toy1Color, emoji: toy1Emoji, shape: toy1Shape as ToyShape, onClick: onToy1Click },
		{ label: toy2Label, color: toy2Color, emoji: toy2Emoji, shape: toy2Shape as ToyShape, onClick: onToy2Click },
		{ label: toy3Label, color: toy3Color, emoji: toy3Emoji, shape: toy3Shape as ToyShape, onClick: onToy3Click },
		{ label: toy4Label, color: toy4Color, emoji: toy4Emoji, shape: toy4Shape as ToyShape, onClick: onToy4Click },
		{ label: toy5Label, color: toy5Color, emoji: toy5Emoji, shape: toy5Shape as ToyShape, onClick: onToy5Click },
		{ label: toy6Label, color: toy6Color, emoji: toy6Emoji, shape: toy6Shape as ToyShape, onClick: onToy6Click },
		{ label: toy7Label, color: toy7Color, emoji: toy7Emoji, shape: toy7Shape as ToyShape, onClick: onToy7Click },
		{ label: toy8Label, color: toy8Color, emoji: toy8Emoji, shape: toy8Shape as ToyShape, onClick: onToy8Click },
	]), [
		toy1Label, toy1Color, toy1Emoji, toy1Shape, onToy1Click,
		toy2Label, toy2Color, toy2Emoji, toy2Shape, onToy2Click,
		toy3Label, toy3Color, toy3Emoji, toy3Shape, onToy3Click,
		toy4Label, toy4Color, toy4Emoji, toy4Shape, onToy4Click,
		toy5Label, toy5Color, toy5Emoji, toy5Shape, onToy5Click,
		toy6Label, toy6Color, toy6Emoji, toy6Shape, onToy6Click,
		toy7Label, toy7Color, toy7Emoji, toy7Shape, onToy7Click,
		toy8Label, toy8Color, toy8Emoji, toy8Shape, onToy8Click,
	]);

	return (
		<>
			<crazygl-stage
				style={
					{
						position: 'absolute',
						inset: 0,
						zIndex: 0,
						overflow: 'hidden',
						background: transparentBackground ? 'transparent' : undefined,
					} as React.CSSProperties
				}
			>
				{mounted ? (
					<React.Suspense fallback={null}>
						<ThreeStage
							rootRef={rootRef}
							size={size}
							input={input}
							reducedMotion={reducedMotion}
							toyCount={toyCount}
							rotationSpeed={rotationSpeed}
							hoverScale={hoverScale}
							turntableTilt={turntableTilt}
							pointerParallax={pointerParallax}
							toys={toys}
							confettiCount={confettiCount}
							bgTop={bgTop}
							bgBottom={bgBottom}
							transparentBackground={transparentBackground}
						/>
					</React.Suspense>
				) : null}
			</crazygl-stage>
			<crazygl-content
				style={
					{
						position: 'absolute',
						inset: 0,
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						zIndex: 1,
						pointerEvents: 'none',
						textAlign: 'center',
					} as React.CSSProperties
				}
			>
				<div className="crazygl-copt-content">{content.node}</div>
			</crazygl-content>
		</>
	);
}

export { metadata };
export default function CarouselOfProductToys(props: any) {
	return <CrazyGLWrapper hero={CarouselOfProductToysHero} metadata={metadata as any} {...props} />;
}
