import * as React from 'react';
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
    size: {
        width: number;
        height: number;
        dpr: number;
    };
    input: {
        x: number;
        y: number;
        active: boolean;
    };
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
export default function ThreeStage(props: StageProps): import("react/jsx-runtime").JSX.Element;
export {};
