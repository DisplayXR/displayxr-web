// Types for @displayxr/inline3d/depth-control: the visitor's 3D depth, with or without UI.
// EXPERIMENTAL (docs/sdk-stability.md): names and options may change in any release.

import type { Inline3D, Inline3DUnsupported } from './index.js';

/** The localStorage key used when `storageKey` is not given. */
export const DEPTH_STORAGE_KEY: 'dxr-3d-depth';
/** 1: the depth as authored. */
export const DEPTH_DEFAULT: 1;

export interface DepthSettingOptions {
  /** localStorage key, per origin. Default `'dxr-3d-depth'`. */
  storageKey?: string;
  /** Remember the value for the next visit and follow other tabs (default true). */
  remember?: boolean;
}

export interface DepthSettingChange {
  type: 'change';
  /** 1 = as authored. */
  value: number;
  /** Whether a change is visible now: a rendered scene is on the page, in 3D. */
  available: boolean;
  isDefault: boolean;
}

/** One value for every rendered scene on the wall, on top of the depth the page authored. */
export interface DepthSetting {
  readonly value: number;
  readonly isDefault: boolean;
  readonly available: boolean;
  /** 1 = as authored, below 1 shallower, 0 flat. Any finite number >= 0; anything else throws. */
  set(value: number): void;
  /** Back to 1, and forget the remembered value. */
  reset(): void;
  /** Fires when the value or `available` changes. Returns an unsubscribe function. */
  on(type: 'change', cb: (e: DepthSettingChange) => void): () => void;
  /** Stop listening to the wall and to other tabs. The depth in force and the remembered value stay. */
  dispose(): void;
}

/**
 * The visitor's 3D depth without UI. The first call for a wall applies the remembered value; later
 * calls return the same object. Works on an unsupported wall (nothing changes on screen).
 */
export function depthSetting(wall: Inline3D | Inline3DUnsupported, opts?: DepthSettingOptions): DepthSetting;

export interface DepthControlOptions extends DepthSettingOptions {
  /**
   * Where the button goes. Default: `document.body`, fixed to a corner of the window. An element
   * (for example the positioned box around one canvas, or the element you take full screen) gets it
   * in that element's corner; the element needs `position: relative` or similar.
   */
  container?: HTMLElement;
  /** Default `'bottom-right'`. */
  position?: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  /** Distance from the corner: a number is px, a string any CSS length. Default 12 px. */
  offset?: { x?: number | string; y?: number | string };
  /** Default 900. */
  zIndex?: number;
  className?: string;
  /** The slider's range and step. Default 0.1 to 1 in steps of 0.1. */
  min?: number;
  max?: number;
  step?: number;
  /** The texts, for another language. */
  labels?: { button?: string; depth?: string; reset?: string };
}

export interface DepthControlHandle {
  readonly setting: DepthSetting;
  /** The control's root element; null without a document. */
  readonly element: HTMLElement | null;
  readonly shown: boolean;
  open(): void;
  close(): void;
  /** Take the button away. The depth in force and the remembered value stay. */
  remove(): void;
}

/**
 * A "..." button with "3D depth" and "Restore 3D defaults", there only while a rendered scene is on
 * the page in 3D. A second call for the same wall and container returns the first one's handle.
 * Restyle with `--dxr-depth-bg`, `-fg`, `-border`, `-accent`, `-x`, `-y`, `-z`; every element has a
 * `data-part` (`root`, `button`, `panel`, `row`, `label`, `value`, `slider`, `reset`).
 */
export function addDepthControl(wall: Inline3D | Inline3DUnsupported, opts?: DepthControlOptions): DepthControlHandle;
