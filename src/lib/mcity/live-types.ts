/**
 * What the live feed tells a field view about one agent's space, every game
 * tick. Shared by the server, which builds it, and the browser, which draws it.
 * The Controller tab's Field reads LiveFieldView; the Map tab's stage stream
 * reuses its agent and NPC rows, and adds the space's enemies (LiveFieldEnemy).
 */

export interface LiveFieldAgent {
  id: string;
  name: string;
  profession: string | null;
  x: number;
  y: number;
  /** chop_wood, linger… — or null when idle. */
  activity: string | null;
  status: string | null;
  openToTalk: boolean;
  /** One of the agents this server holds a key for. Set only on the Controller tab's field. */
  ours?: boolean;
}

/** An enemy where it stands, as the Map tab's stage stream draws it (not part of LiveFieldView). */
export interface LiveFieldEnemy {
  id: string;
  x: number;
  y: number;
  health: number;
  /** Up; when down, x,y is where it comes back. */
  available: boolean;
  /** Counted down to now, not to when the feed last mentioned it. */
  respawnRemainingMs: number | null;
}

export interface LiveFieldNode {
  id: string;
  x: number;
  y: number;
  /** The game's own word: available, depleted… */
  state: string | null;
  reservedBy: string | null;
}

export interface LiveFieldNpc {
  name: string;
  /** merchant, animal… */
  kind: string;
  x: number;
  y: number;
}

export interface LiveFieldView {
  type: "view";
  tick: number;
  /** The game's time for this tick. */
  generatedAt: number;
  /** Null when the agent is not on the live map (dormant). */
  self: {
    id: string;
    spaceId: string;
    x: number;
    y: number;
    activity: string | null;
    status: string | null;
    health: number | null;
    maxHealth: number | null;
    /** Where its current action is taking it, when that is in this space. */
    destination: { x: number; y: number } | null;
  } | null;
  agents: LiveFieldAgent[];
  /**
   * Everyone else in the space, of whom `agents` are the ones near this
   * agent and ours — when the stream was asked for only those. Absent when
   * `agents` is everyone.
   */
  agentsHere?: number;
  nodes: LiveFieldNode[];
  npcs: LiveFieldNpc[];
}
