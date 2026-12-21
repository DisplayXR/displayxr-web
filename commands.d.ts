// Type definitions for @displayxr/inline3d/commands — a plain-English command bar.
// EXPERIMENTAL — not covered by the 1.x semver promise. See docs/sdk-stability.md.
//
// A labelled text box, a Run button, a status line and labelled buttons, so a voice agent that
// operates the screen (OpenAI Skydive, OS voice control, a computer-use model) can move a 3D view
// and navigate a site by typing and clicking. Opt-in; imports nothing; no effect on the weave.

/** The orbit-pose surface every SDK viewer shares (SceneViewer, the PlayCanvas viewer). */
export interface CommandPoseTarget {
  nudgePose(delta?: { yaw?: number; pitch?: number; zoom?: number; roll?: number }): void;
  setPose?(pose?: { yaw?: number; pitch?: number; zoom?: number; roll?: number }): void;
  resetPose?(): void;
  getPose?(opts?: { target?: boolean }): { yaw: number; pitch: number; zoom?: number; roll?: number };
}

/** A page's own verb, tried before the built-ins. */
export interface CommandSpec {
  /**
   * What it answers to, matched against the normalised command (lower case, no "please", no
   * trailing punctuation): a RegExp, a word that the command equals or starts with, or a list.
   */
  match: RegExp | string | Array<RegExp | string>;
  /**
   * Do it. Return a short sentence for the status line ("flying to Paris"); throw to report a
   * failure; return `false` to pass the command on (to the next page command, then the built-ins).
   */
  run(text: string, match: RegExpMatchArray | string[]): string | void | false | Promise<string | void | false>;
  /** Show a button with this text. */
  label?: string;
  /** The command the button runs (default `example`, else `label`). */
  button?: string;
  /** Listed by "help", e.g. `'fly to <city>'`. */
  example?: string;
}

/** One entry of a site's page list, for "open <page>" / "next demo" / "home". */
export interface CommandPage {
  name: string;
  href: string;
  /** Extra words that name it ("globe planet world"). */
  words?: string;
}

export interface CommandBarOptions {
  /** The 3D view to move, or a function returning it (for a handle replaced at runtime). */
  target?: CommandPoseTarget | null | (() => CommandPoseTarget | null | undefined);
  /** The page's own commands, tried first. */
  commands?: CommandSpec[];
  /** The site's pages. Enables "open <page>", "next demo", "previous demo", "home". */
  pages?: CommandPage[];
  /** Where "home" goes (default: the first page). */
  home?: string;
  /** Browser navigation and scrolling ("back", "reload", "scroll down"). Default true. */
  navigation?: boolean;
  /** The built-in rotate / zoom / reset buttons and the prev / next demo buttons. Default true. */
  buttons?: boolean;
  /** Corner (default 'bottom-left'). */
  position?: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  /** Pixels, or any CSS length. Page CSS can use --dxr-commands-x / -y / -z instead. */
  offset?: { x?: number | string; y?: number | string };
  /** Stacking order (default 900, below modal layers). */
  zIndex?: number;
  /** Start collapsed to a "Commands" button. */
  collapsed?: boolean;
  /** The key that focuses the box (default '/'); false for none. */
  shortcut?: string | false;
  /** The box's label, placeholder, first status line, and the region's accessible name. */
  title?: string;
  placeholder?: string;
  hint?: string;
  label?: string;
  /** Called after each command with its result. */
  onCommand?: (command: string, result: CommandResult) => void;
  /** Replaces `location.assign` for page navigation (tests, single-page apps). */
  navigate?: (href: string) => void;
}

export interface CommandResult {
  ok: boolean;
  /** What happened, or why not: the same text the status line shows. */
  message: string;
}

export interface CommandBarHandle {
  /** The bar's root element; null outside a document or after remove(). */
  readonly element: HTMLElement | null;
  /** Run one command, or several joined with "then" / ";". Resolves with the last result. */
  run(text: string): Promise<CommandResult>;
  focus(): void;
  remove(): void;
}

/** A parsed built-in command (see parseCommand). Angles in degrees, SDK viewer convention. */
export type ParsedCommand =
  | { kind: 'rotate'; yaw: number; pitch: number; roll: number }
  | { kind: 'zoom'; factor: number }
  | { kind: 'view'; name: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' }
  | { kind: 'spin'; on: boolean; speed?: number }
  | { kind: 'reset' }
  | { kind: 'nav'; action: 'back' | 'forward' | 'reload' | 'home' | 'next' | 'previous' | 'open'; page?: string }
  | { kind: 'scroll'; to: 'up' | 'down' | 'top' | 'bottom' }
  | { kind: 'fullscreen' }
  | { kind: 'help' }
  | { kind: 'hide' };

/** Put the command bar on the page. Inert (no element) outside a document. */
export function installCommandBar(opts?: CommandBarOptions): CommandBarHandle;
/** Parse one command into a built-in action, or null. Pure. */
export function parseCommand(text: string): ParsedCommand | null;
/** Lower-case and strip politeness / trailing punctuation. */
export function normalizeCommand(text: string): string;
/** Split "a then b; c" into its commands. */
export function splitCommands(text: string): string[];
/** How well a query names a page (0 = not at all). */
export function matchPage(query: string, page: CommandPage): number;
/** The yaw / pitch that shows each side of the subject. */
export const COMMAND_VIEWS: Readonly<Record<'front' | 'back' | 'left' | 'right' | 'top' | 'bottom', Readonly<{ yaw: number; pitch: number }>>>;
