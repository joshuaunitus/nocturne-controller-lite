import "server-only";

import { readFile } from "node:fs/promises";

import {
  McityError,
  getAreas,
  getContext,
  getInventory,
  getMapAgents,
  getMerchants,
  getNavigationOptions,
  getNeeds,
  getProgression,
  getResources,
  getSourceNodes,
  getStaticWorld,
  getTransitRoutes,
  type WorldGeometry,
} from "./client";
import { toolOffers, type ToolOffer } from "./item-info";
import { bestSeller, merchantTieRank, nearTo } from "./merchant-choice";
import {
  MAX_BATCHES_PER_ORDER,
  craftFirst,
  craftFor,
  craftJobNow,
  craftQueueActive,
  dropCraftQueue,
} from "./craft-queue";
import { healCanWait, pickHeal } from "@/lib/heal-pick";
import { eatable, gameFoodIds, noteMeal, noteRefusedMeal } from "./meals";
import { saleCrystal } from "./sale-fee";
import {
  arm,
  checkLease,
  controlLost,
  controlState,
  heldForMs,
  inControl,
  leaseLapsed,
  noteWaiting,
  release,
  releaseLeftoverLeases,
  setAutomated,
  stopWaiting,
  submitAction,
  submitOnce,
  tradeRefusal,
  worthWaiting,
  type ActionOutcome,
} from "./control";
import { agentLists } from "./persist";
import { resolveAgentName } from "./agent-names";
import { heldAction, safetyHold, type SafetyHold } from "./safety-stop";
import { shared } from "./shared";
import { letGo, ownerOf } from "./ownership";
import { easiestSpace, onFoot } from "./landing";
import { nextPull, sourceFor, steerPull, steerRoom, type NextPull, type OfferWalk } from "./pull-steer";
import { districtOf } from "./places";
import { msUntilSetOff, trainHolding } from "./train";
import { benchOf, travelBeatsWalking, walkOverIsShorter } from "./travel";
import { QUIETEST, zoneToGo } from "./work-zones";
import type { ActiveAction, InventoryResponse, NeedsResponse, Position, ProgressionResponse } from "./types";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * The automation engine: a loop per armed agent, running in this process.
 *
 * It lives here rather than in a separate worker because whoever holds the
 * control lease has to be the thing that acts, and the lease lives in this
 * process alongside its heartbeat. Splitting them would mean moving every
 * action path behind an IPC boundary for no benefit at one instance.
 *
 * Only rules that *remove their own trigger* belong here. Eating clears the
 * hunger that caused it; a gathering loop never clears anything and would run
 * until stopped, which is a different shape needing its own stop conditions.
 */

const TICK_MS = 30_000;
/**
 * Gathering has no loop of its own in the game: `gather` is one pull, and a
 * farming pull is a second and a half. At the ordinary half-minute look, on
 * the ordinary four-a-minute ceiling, a Farm switch managed four pulls and
 * then stood idle for most of two minutes — about sixty xp a minute from
 * something the game would run ten times faster. So while a gathering switch
 * is on, the loop looks this often and sends the next pull whenever the agent
 * has finished the last.
 */
const GATHER_TICK_MS = 3_000;
/**
 * The three-second look alone left an agent standing after nearly every pull.
 * A pull is two to three seconds and starts half a second after it is sent, so
 * the look three seconds on found it a moment from done, and the one after
 * sent the next: an agent watched on the game's ticks on 2026-11-10 stood
 * idle 3 to 3.5 s after a pull, and in 38% of all samples, for 8 pulls a
 * minute.
 *
 * The game says when a pull ends: `endsAtMs`, once the agent is at the node
 * and working. Not before — a walk has no end and a wait at a taken node only
 * its twenty-second limit — and not from the catalogue either: the same crop
 * at the same bed took 2.5 s one pull and 3 the next. So a pull sent is asked
 * after once, with the smallest read there is, and the next look is set for
 * the moment it ends. The loop's own looks stand aside while one is set, so a
 * pull costs one look and one small read, where it cost one or two looks.
 */
/** After a pull is sent, when to ask how it is going: the game has started it by then. */
const PULL_PEEK_MS = 700;
/** Asked again this often while the agent walks to the node or waits at it. */
const PULL_PEEK_AGAIN_MS = 1_000;
/** And for no longer than this: the game's own wait at a taken node is twenty seconds. */
const PULL_PEEK_FOR_MS = 30_000;
/**
 * The end is on the game's clock, and this one runs some way ahead of it —
 * 0.7 s one week, 2 s another. Every pull sent shows how far at least: the
 * game cannot have started it before it was sent, so its start by the game's
 * clock, taken from when it was sent by this one, is never more than the gap,
 * and over a few pulls comes within a tenth of a second of it. The best of the
 * last PULL_CLOCK_KEPT is the floor a look is never set under.
 *
 * Above that floor the lead is learned, from PULL_LEAD_MS to start with and
 * never more than PULL_LEAD_MOST_MS: a look that finds its pull still going
 * was early, so the next is later by the first step; one that finds it done
 * leans the next earlier by the second. About one look in ten comes early,
 * and is made again a moment on.
 */
const PULL_CLOCK_KEPT = 20;
/**
 * A start this far past the floor is no new pull: an old read, still showing
 * the one before. Unless they all are — this clock was set forward — and
 * after this many in a row the floor is taken afresh.
 */
const PULL_CLOCK_JUMP_MS = 1_000;
const PULL_CLOCK_JUMPS = 8;
const PULL_LEAD_MS = 200;
const PULL_LEAD_MOST_MS = 600;
const PULL_LEAD_LATER_MS = 100;
const PULL_LEAD_EARLIER_MS = 10;
const PULL_LOOK_AGAIN_MS = 250;
/** A pull looked at early is looked at again this many times, then left to the loop. */
const PULL_EARLY_MOST = 3;
/** A pull's end further off than this is no pull's end — the longest is five seconds. */
const PULL_LOOK_WITHIN_MS = 15_000;
/**
 * Pulls are drawn from a purse of their own, so a busy gathering switch never
 * spends the budget that eating, selling and crafting the load off live on.
 * As with the heal's, this bounds a runaway loop; it is not a pace. Thirty
 * became one once the looks kept time with the pulls: a one-second pull and
 * the second it takes to see it done and send the next is thirty a minute.
 */
const GATHER_ACTIONS_PER_MINUTE = 40;
/** A ceiling, not a target. Nothing here should ever approach it. */
const MAX_ACTIONS_PER_MINUTE = 4;
/**
 * Heals are drawn from a purse of their own too, with room to spare, so a
 * heal is never held back because eating, selling or the job spent the
 * minute's four. A bound on a runaway loop, not a pace.
 */
const HEAL_ACTIONS_PER_MINUTE = 150;
/**
 * One shared timeline across every rule, not 25 slots each — a busy switch
 * like sell or a gathering one used to crowd a quiet one like eat out of its
 * own history within minutes. Raised now that the log reads as one merged
 * list instead of a panel per rule.
 */
const LOG_LIMIT = 200;

/** One switch. Every rule is shaped the same so the UI can treat them alike. */
export interface RuleConfig {
  enabled: boolean;
  /** Absent on rules that have nothing to tune, like keeping work running. */
  threshold?: number;
  /**
   * What a rule is aimed at: for a gathering switch the sources it may work,
   * joined by commas — an allow list, the nearest free node with any of them
   * next; empty or absent means any, whichever has the most room — for Keep tool
   * the tools kept.
   */
  target?: string;
  /** How many to keep in stock, for the keep-food and keep-salves switches: restock up to this. */
  amount?: number;
  /**
   * Crystal the keep-salves and keep-a-tool switches leave alone: they buy only with what is carried over it
   * (CRYSTAL_KEPT when absent). Saved on both, from the one line on the Setup tab.
   */
  floor?: number;
  /**
   * Where a job switch works: "" or absent for wherever the agent is (the
   * game's nearest free node), "quietest" for the zone with the most free
   * nodes, or a space id — the Copper Bison Miners Cave — for that zone.
   * See work-zones.ts.
   */
  zone?: string;
  /**
   * For Keep tool: other agents of ours asked for a kept tool before this one makes or buys it, in order, ids joined
   * by commas — a spare sent across, or one made at their bench (see askHelpers). Empty or absent: none.
   */
  from?: string;
}

export interface AutomationConfig {
  /** Eat once hunger reaches the threshold. */
  eat: RuleConfig;
  /**
   * Keep the profession job running.
   *
   * The coordinator already loops work itself, so this does not drive cycles —
   * it restarts the job when it has stopped, which is convergent in the same
   * way eating is: the action clears the condition that asked for it.
   */
  work: RuleConfig;
  /**
   * Sell the load off when it starts slowing the agent down.
   *
   * Convergent like the others: the weight is what triggered it and selling is
   * what removes it. Threshold is the work-speed percentage below which to act,
   * so 100 means "the moment carrying starts costing anything".
   */
  sell: RuleConfig;
  /**
   * Craft the load off: turn the heaviest carried item into something lighter.
   *
   * Cheaper than selling — no walking, no merchant — but only convergent if the
   * output really is lighter, and item weights are not published. So the rule
   * measures the load before and after, and stops if nothing moved.
   */
  craft: RuleConfig;
  /** Keep fishing, on any free node of any fishing source. */
  fish: RuleConfig;
  /** Keep scavenging, on any free node of any scavenging source. */
  scavenge: RuleConfig;
  /** Keep farming, on any free node of any farming source. */
  farm: RuleConfig;
  /** Keep tapping energy, on any free tap of any energy source. */
  energy: RuleConfig;
  /** Keep training agility, on any free obstacle of any agility source. */
  agility: RuleConfig;
  /** Keep infiltrating, on any free cache of any infiltration source. */
  infiltration: RuleConfig;
  /**
   * Keep chopping, on the wood sources it is aimed at — or any. Unlike the
   * work switch, which is the lumberjack's job and picks its own source each
   * cycle, this holds to the one asked for, and any agent can chop: a
   * profession only decides what work does (the game's progression guide).
   */
  chop: RuleConfig;
  /** Keep mining, on the ore sources it is aimed at — or any. The miner's job, held to a source. */
  mine: RuleConfig;
  /**
   * Keep hacking, on the hacking sources it is aimed at — or any. Any agent can work a crypto terminal, not
   * only a hacker (a lumberjack had it open on 2026-11-30); the coins it yields are sold by the Sell switch.
   */
  hack: RuleConfig;
  /** Use a carried healing item below this share of full health. */
  heal: RuleConfig;
  /**
   * Keep a tool: when one breaks, make another and go back to what the agent
   * was doing. Its target is the tools kept, as item ids joined by commas.
   */
  tools: RuleConfig;
  /**
   * Keep food: below the threshold of edible units carried, go fishing until
   * `amount` are carried, then back to what the agent was doing. Fished,
   * never bought — every agent can fish, and the Canal Eddy gives fish at
   * level one. Selling and crafting the load off leave that much food alone.
   */
  food: RuleConfig;
  /**
   * Keep salves: below the threshold of healing items carried, make up to
   * `amount` — crafted when the agent can, bought from the cheapest seller
   * when it cannot.
   */
  salves: RuleConfig;
}

/** The tools a keep-a-tool switch is set to keep. */
export const keptTools = (c: AutomationConfig): string[] =>
  c.tools.enabled ? (c.tools.target ?? "").split(",").map((t) => t.trim()).filter(Boolean) : [];

/** The agents Keep tool asks first for a kept tool, in order (RuleConfig.from). */
export const toolHelpers = (c: AutomationConfig): string[] =>
  (c.tools.from ?? "").split(",").map((t) => t.trim()).filter(Boolean);

/**
 * Gather skills with a keep-going switch.
 *
 * A switch is per *skill*, never per node: fishing has 136 free nodes spread
 * across four sources and which one the agent stands at is not a decision worth
 * making. The rule picks whichever source has the most room, so two agents on
 * the same switch tend not to queue behind each other.
 */
export const GATHER_RULES = [
  { rule: "fish", skill: "fishing", label: "Fish" },
  { rule: "scavenge", skill: "scavenging", label: "Scavenge" },
  { rule: "farm", skill: "farming", label: "Farm" },
  { rule: "energy", skill: "energy", label: "Energy" },
  { rule: "agility", skill: "agility", label: "Agility" },
  { rule: "infiltration", skill: "infiltration", label: "Infiltration" },
  { rule: "chop", skill: "woodcutting", label: "Chop" },
  { rule: "mine", skill: "mining", label: "Mine" },
  { rule: "hack", skill: "hacking", label: "Hack" },
] as const satisfies readonly { rule: keyof AutomationConfig; skill: string; label: string }[];

/**
 * Switches that occupy the agent. Only one may be on at a time — there is one
 * pair of hands, and two standing orders to "keep doing this" would each undo
 * the other every thirty seconds.
 */
export const OCCUPATIONS: (keyof AutomationConfig)[] = ["work", ...GATHER_RULES.map((g) => g.rule)];

/** A gather switch's sources: one id, several joined by commas, or none for any. */
export const gatherTargets = (target: string | undefined): string[] =>
  (target ?? "").split(",").map((t) => t.trim()).filter(Boolean);

/** The source each gather switch is on, and how many pulls of its turn are spent. */
const lastGathered = shared("automation-last-gathered", () => new Map<string, { sourceId: string; pulls: number }>());

/**
 * Switches that act where the agent stands. Every other one can walk it off:
 * work and the gathers to their nodes, a craft to a workbench, a sale to the
 * merchant, a kept tool to either, food to the water.
 */
export const STAY_PUT: (keyof AutomationConfig)[] = ["eat", "heal"];

/**
 * Switches that keep running while a plan — a placement — holds the agent.
 * Eating takes a moment where the agent stands and never walks it anywhere,
 * so it carries on; until it did, an agent held past a meal went hungry.
 * Every other switch, healing among them, waits for the plan to let go.
 */
export const PLAN_SAFE: (keyof AutomationConfig)[] = ["eat"];

export interface AutomationEvent {
  atMs: number;
  /** Which switch this came from, or "system" for the engine itself. */
  rule: string;
  kind: "acted" | "stopped" | "note";
  text: string;
  /** How many times in a row this note was given; absent means once. */
  repeats?: number;
}

/**
 * The hunger the Eat switch eats at until told otherwise. Hunger costs nothing
 * up to 69; from 70 a pull takes half as long again, and from 90 twice as long
 * (37,000 pulls timed on the live feed, 2026-12-04).
 */
const EAT_AT = 65;

const DEFAULT_CONFIG: AutomationConfig = {
  eat: { enabled: false, threshold: EAT_AT },
  work: { enabled: false },
  sell: { enabled: false, threshold: 100 },
  craft: { enabled: false, threshold: 100 },
  fish: { enabled: false },
  scavenge: { enabled: false },
  farm: { enabled: false },
  energy: { enabled: false },
  agility: { enabled: false },
  infiltration: { enabled: false },
  chop: { enabled: false },
  mine: { enabled: false },
  hack: { enabled: false },
  heal: { enabled: false, threshold: 60 },
  tools: { enabled: false, target: "" },
  food: { enabled: false, threshold: 5, amount: 50 },
  salves: { enabled: false, threshold: 1, amount: 5 },
};

/** The agent needs a lease while any switch is on, and none once they are all off. */
export const anyEnabled = (c: AutomationConfig): boolean =>
  Object.values(c).some((r) => r.enabled);

/* ---------- Rule storage ---------- */

const FILE = dataPath("automation.json");
// Shared across module instances — see shared.ts for why a plain `let` went stale.
const store = shared("automation", () => ({
  configs: null as Record<string, AutomationConfig> | null,
}));

async function readAll(): Promise<Record<string, AutomationConfig>> {
  if (store.configs) return store.configs;
  try {
    store.configs = JSON.parse(await readFile(FILE, "utf8")) as Record<string, AutomationConfig>;
  } catch {
    store.configs = {};
  }
  return store.configs;
}

async function writeAll(next: Record<string, AutomationConfig>): Promise<void> {
  store.configs = next;
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
}

export async function getAutomation(agentId: string): Promise<AutomationConfig> {
  const stored = (await readAll())[agentId] as
    | AutomationConfig
    | { enabled?: boolean; eatAbove?: number }
    | undefined;
  if (!stored) return structuredClone(DEFAULT_CONFIG);

  // Tolerate the single-switch shape this file used before rules were split.
  if ("eatAbove" in stored || "enabled" in stored) {
    return {
      ...structuredClone(DEFAULT_CONFIG),
      eat: {
        enabled: Boolean(stored.enabled),
        threshold: stored.eatAbove ?? DEFAULT_CONFIG.eat.threshold,
      },
    };
  }
  // Only the switches there are: one saved under a name no longer kept is
  // left behind here, and so out of the file at the next save.
  const config = structuredClone(DEFAULT_CONFIG);
  for (const rule of Object.keys(config) as (keyof AutomationConfig)[]) {
    const saved = (stored as Partial<AutomationConfig>)[rule];
    if (saved) config[rule] = saved;
  }
  return config;
}

/* ---------- Audit trail ----------
 * Automation you cannot inspect afterwards is automation you will not trust,
 * so every decision that mattered is recorded, including the refusals — and
 * kept on disk, so a restart does not wipe what the switches did overnight.
 */

const log = agentLists<AutomationEvent>("automation", LOG_LIMIT, () =>
  // What this server held in memory before the log was kept on disk.
  shared("automation-log", () => new Map<string, AutomationEvent[]>()),
);

function record(
  agentId: string,
  rule: string,
  kind: AutomationEvent["kind"],
  text: string,
  /**
   * Fold an action into the rule's last line when it says the same thing.
   * For gathering, where one pull after another is one activity, not thirty
   * events a minute.
   */
  { fold = false }: { fold?: boolean } = {},
): void {
  const entries = [...log.get(agentId)];

  // A rule saying the same thing again — "rate ceiling reached", "holding the
  // last action back" — is one fact still being true, not a new event. Said
  // on every look of a quick loop, it pushed every other rule's history out
  // of a 200-entry log and buried the one line that would have explained why
  // healing had stopped. So it is folded into the rule's last word, counted
  // and moved to the top. Only notes: an action repeated is a real thing
  // happening again and keeps its own line.
  if (kind === "note" || fold) {
    const i = entries.findIndex((e) => e.rule === rule);
    const last = i >= 0 ? entries[i] : undefined;
    if (last && last.kind === kind && last.text === text) {
      entries.splice(i, 1);
      entries.unshift({ ...last, atMs: Date.now(), repeats: (last.repeats ?? 1) + 1 });
      log.set(agentId, entries);
      return;
    }
  }

  entries.unshift({ atMs: Date.now(), rule, kind, text });
  log.set(agentId, entries);
}

export function getAutomationLog(agentId: string): AutomationEvent[] {
  return log.get(agentId);
}

/* ---------- Rate ceiling ---------- */

const actionTimes = shared("automation-action-times", () => new Map<string, number[]>());

/**
 * @param purse Which timeline to count against. Everything shares "main"
 *   except gathering pulls, which would otherwise fill it in seconds, and
 *   heals, which must never wait on it.
 */
function withinRateLimit(
  agentId: string,
  ceiling = MAX_ACTIONS_PER_MINUTE,
  purse: "main" | "gather" | "heal" = "main",
): boolean {
  const key = purse === "main" ? agentId : `${agentId}:${purse}`;
  const cutoff = Date.now() - 60_000;
  const recent = (actionTimes.get(key) ?? []).filter((t) => t > cutoff);
  actionTimes.set(key, recent);
  return recent.length < ceiling;
}

function noteAction(agentId: string, purse: "main" | "gather" | "heal" = "main"): void {
  const key = purse === "main" ? agentId : `${agentId}:${purse}`;
  actionTimes.set(key, [...(actionTimes.get(key) ?? []), Date.now()]);
}

/** The node each agent last gathered from, so it stays put until it runs dry. */

/* ---------- The loop ---------- */

// Shared so a module reload finds the loops already running instead of starting
// a second set beside them — each reload used to add another loop per agent.
const loops = shared("automation-loops", () => new Map<string, ReturnType<typeof setInterval>>());
/** The interval each running loop was started at, so a change of pace is noticed. */
const loopRates = shared("automation-loop-rates", () => new Map<string, number>());

/**
 * When each agent first lost touch with the city in the current outage.
 *
 * An outage used to be fatal: five failed reads and every switch went off,
 * which on a quick loop is a Wi-Fi drop of a few seconds. Nothing acts while
 * the reads fail — a pass with no reading returns before any rule runs — so
 * there is no harm in simply looking again, and the switches stay as the
 * operator left them. The log gets one line going in and one coming out, not
 * one per tick.
 */
const outage = shared("automation-outage", () => new Map<string, number>());

function outageBegins(agentId: string, why: string): void {
  if (outage.has(agentId)) return;
  outage.set(agentId, Date.now());
  record(
    agentId,
    "system",
    "note",
    `Lost touch with the city (${why.replace(/\.$/, "")}). The switches stay on; it keeps trying.`,
  );
}

function outageEnds(agentId: string): void {
  const since = outage.get(agentId);
  if (since === undefined) return;
  outage.delete(agentId);
  record(
    agentId,
    "system",
    "note",
    `Back in touch with the city after ${took(Date.now() - since)}.`,
  );
}

/** A wait in words: seconds, or minutes once there are a few of them. */
const took = (ms: number) => (ms < 120_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)} min`);

/**
 * Turn every switch off for one agent and say why.
 *
 * The switches go off before anything else. A page poll re-takes control of an
 * agent whose switches are on but whose loop is gone — that is how a restart
 * resumes — so stopping the loop first would open a moment in which this very
 * halt looked like a crash to be recovered from.
 */
async function halt(agentId: string, why: string): Promise<void> {
  const config = await getAutomation(agentId);
  // What was on is what All On puts back. Left out until 2026-12-15, it put back whatever the last pause had held,
  // days old for some. Not under a plan, which keeps the real ones itself.
  const on = (Object.keys(config) as (keyof AutomationConfig)[]).filter((rule) => config[rule].enabled);
  if (on.length && !ownerOf(agentId)) await rememberPaused(agentId, on).catch(() => null);
  const off = Object.fromEntries(
    Object.entries(config).map(([k, r]) => [k, { ...r, enabled: false }]),
  ) as AutomationConfig;
  await writeAll({ ...(await readAll()), [agentId]: off });

  record(agentId, "system", "stopped", why);
  stopLoop(agentId);
  setAutomated(agentId, false);
  await release(agentId, `automation stopped: ${why}`).catch(() => null);
}

/**
 * Hand an agent back on purpose. The switches go off with it, at once, so that
 * nothing mistakes a deliberate release for a lease lost in a restart and takes
 * the agent straight back.
 */
export async function standDown(agentId: string): Promise<void> {
  if (anyEnabled(await getAutomation(agentId))) {
    await halt(agentId, "Control was handed back, so automation stopped.");
  } else {
    await release(agentId, "handed back by hand");
  }
}

/**
 * The Release button, on the agent's page and on the Agents page: its craft
 * queue is dropped (craft-queue.ts, `dropCraftQueue`) and it is handed back.
 * The queue first, so that no order of its takes the agent back after. How many
 * crafts were dropped.
 */
export async function releaseByHand(agentId: string): Promise<number> {
  const dropped = await dropCraftQueue(agentId);
  await standDown(agentId);
  return dropped;
}

/** Agents whose log says the safety stop holds them. */
const heldSaid = shared("automation-safety-said", () => new Set<string>());

/** The safety stop in the log: a line as it holds the switches, and one as they carry on. */
function noteHold(agentId: string, hold: SafetyHold | null): void {
  if (hold && !heldSaid.has(agentId)) {
    heldSaid.add(agentId);
    record(agentId, "system", "note", `${hold.text} The switches stay on and wait${hold.feeds ? "; eating and healing carry on" : ""}.`);
  } else if (!hold && heldSaid.delete(agentId)) {
    record(agentId, "system", "note", "The safety stop is over: the switches carry on.");
  }
}

/** Agents with a pass still in flight. */
const inFlight = shared("automation-in-flight", () => new Set<string>());
/** The pass in flight, so a press of Play can wait for it rather than skip. */
const passes = shared("automation-passes", () => new Map<string, Promise<void>>());

/**
 * One pass at a time per agent.
 *
 * A pass can outlive its interval: confirming a trade waits up to a minute
 * while the agent walks to the merchant, and the timer fires every thirty
 * seconds regardless. The second pass then reads the same unchanged state —
 * still overloaded, because the sale has not landed — and sells again.
 */
async function tick(agentId: string, quick?: { watch: PullWatch; read?: NeedsResponse | null }): Promise<void> {
  if (inFlight.has(agentId)) return;
  inFlight.add(agentId);
  // A look at a pull's end may send the next straight away (quickPull); else, or when it cannot, the full pass.
  const pass = quick
    ? quickPull(agentId, quick.watch, quick.read)
        .catch(() => false)
        .then((done) => (done ? undefined : runPass(agentId)))
    : runPass(agentId);
  passes.set(agentId, pass.catch(() => undefined));
  try {
    await pass;
  } finally {
    inFlight.delete(agentId);
    passes.delete(agentId);
  }
}

/**
 * Eat when hunger has reached the switch's threshold. True when it acted.
 * Shared by the full pass and the one a plan-held agent gets.
 */
async function eatIfHungry(
  agentId: string,
  config: AutomationConfig,
  needs: Awaited<ReturnType<typeof getNeeds>>,
  progression: Awaited<ReturnType<typeof getProgression>>,
  inventory: Awaited<ReturnType<typeof getInventory>>,
): Promise<boolean> {
  noteMeal(needs.lastAte?.itemId);
  const hunger = needs.hunger.value;
  if (hunger < (config.eat.threshold ?? EAT_AT)) return false;
  // Only what the game will eat: a bag of mushrooms is no meal (see meals.ts),
  // and a meal asked for on them was refused pass after pass.
  const carried = progression.capabilities.consumableItemIds.filter((id) => (inventory.inventory[id] ?? 0) > 0);
  const edible = carried.filter(eatable);
  if (edible.length === 0) {
    record(
      agentId,
      "eat",
      "note",
      carried.length
        ? `Hunger ${hunger}, and the game will not eat what is carried (${carried.join(", ")}).`
        : `Hunger ${hunger} but nothing edible is carried.`,
    );
    return false;
  }
  if (!withinRateLimit(agentId)) {
    record(agentId, "eat", "note", "Rate ceiling reached; skipping this pass.");
    return false;
  }
  noteAction(agentId);
  try {
    const outcome = await submitAction(agentId, { kind: "eat" });
    // Refused is not eaten. Counted as a meal, the refusals took every pass —
    // the food switch, standing aside for a switch that had acted, never went
    // fishing — and the agent starved with a bag it could not eat.
    if (outcome.status === "failed") {
      if (/edible|food/i.test(outcome.detail)) noteRefusedMeal(edible);
      record(agentId, "eat", "note", `Hunger ${hunger}, but the game would not let it eat: ${outcome.detail}.`);
      return false;
    }
    record(
      agentId,
      "eat",
      "acted",
      outcome.status === "confirmed"
        ? `Hunger hit ${hunger}. ${outcome.detail}`
        : `Hunger hit ${hunger} — ate, unconfirmed. ${outcome.detail}`,
    );
  } catch (err) {
    record(agentId, "eat", "note", `Eating failed: ${err instanceof Error ? err.message : "unknown"}`);
  }
  return true;
}

/**
 * The pass an agent gets while a plan holds it: eating only. The plan holds
 * control; a pass that cannot read the agent just waits for the next.
 */
async function eatWhileHeld(agentId: string, config: AutomationConfig): Promise<void> {
  const needs = await getNeeds(agentId).catch(() => null);
  if (!needs || needs.hunger.value < (config.eat.threshold ?? EAT_AT)) return;
  const [progression, inventory] = await Promise.all([
    getProgression(agentId).catch(() => null),
    getInventory(agentId).catch(() => null),
  ]);
  // A live event's lock holds a held agent too: the game takes no meal then.
  if (progression?.agent.activeModule?.locksCommonActions) return;
  if (progression && inventory) await eatIfHungry(agentId, config, needs, progression, inventory);
}

/** A load-off craft sent and not yet judged: what it was for, and the load before it. */
const craftSent = shared(
  "automation-craft-sent",
  () => new Map<string, { heaviest: string; excessBefore: number; countBefore: number; name: string }>(),
);

/** A merchant that refused a sale, or whose sale was not confirmed: `agentId|merchantName|itemId` → until when the Sell switch leaves it alone. */
const sellRefused = shared("automation-sell-refused", () => new Map<string, number>());
const SELL_REFUSED_HOLD_MS = 10 * 60_000;

/** When each agent last healed, so the next read has time to show it. */
const lastHealAt = shared("automation-last-heal", () => new Map<string, number>());
const HEAL_SETTLE_MS = 2_000;

/* ---------- Keeping time with a pull ---------- */

/** What is set for an agent's pull: the small read or the look to come, and what the loop waits for. */
interface PullWatch {
  /** Null once it has gone off. */
  timer: ReturnType<typeof setTimeout> | null;
  /** The loop's own looks stand aside until then: the one set here comes first. */
  quietUntil: number;
  /** The pull a look is set for — its start, as the game stamps it — and when that look is. */
  pull: number | null;
  lookAt: number;
  /** Looks that came for this pull and found it still going. */
  early: number;
}
const pullWatch = shared("automation-pull-watch", () => new Map<string, PullWatch>());
/**
 * This clock against the game's, as the pulls have shown it — see
 * PULL_CLOCK_KEPT — and the lead learned on top: from the game's end of a pull
 * to the look for it, by this clock. Null until a pull has been seen. One for
 * every agent: it is this server's clock and its reads.
 */
const pullClock = shared("automation-pull-clock", () => ({ ahead: [] as number[], lead: null as number | null, jumps: 0 }));

/** Move the lead, kept between the floor the clock gives and the most it may be over it. */
function setPullLead(lead: number): void {
  const floor = Math.max(...pullClock.ahead);
  pullClock.lead = Math.min(Math.max(lead, floor), floor + PULL_LEAD_MOST_MS);
}

/**
 * A pull ordered at `orderedAt`, by this clock, started at `startedAtMs` by
 * the game's. False when it cannot be that pull — it started too long before
 * it was ordered — and the read is an old one.
 */
function notePullStart(orderedAt: number, startedAtMs: number): boolean {
  const ahead = orderedAt - startedAtMs;
  if (pullClock.ahead.length && ahead > Math.max(...pullClock.ahead) + PULL_CLOCK_JUMP_MS) {
    if (++pullClock.jumps < PULL_CLOCK_JUMPS) return false;
    pullClock.ahead = [];
    pullClock.lead = null;
  }
  pullClock.jumps = 0;
  pullClock.ahead.push(ahead);
  if (pullClock.ahead.length > PULL_CLOCK_KEPT) pullClock.ahead.shift();
  setPullLead(pullClock.lead ?? Math.max(...pullClock.ahead) + PULL_LEAD_MS);
  return true;
}

/** The node each agent last pulled at, and when it was seen there. */
const lastNode = shared("automation-last-node", () => new Map<string, { nodeId: string; atMs: number }>());
/** Older than this, the node has regrown or the agent has moved on: the game picks. */
const LAST_NODE_FRESH_MS = 60_000;
// How far to walk to a free node rather than wait at a spent one: FREE_NODE_WITHIN in pull-steer.ts (see nextHere).

function dropPullWatch(agentId: string): void {
  const was = pullWatch.get(agentId);
  if (was?.timer) clearTimeout(was.timer);
  pullWatch.delete(agentId);
}

/** A pull at the node and under way — the only time the game says when it ends. */
const pullUnderWay = (action: ActiveAction | null) =>
  action?.kind === "gather" && action.phase === "active" && action.startedAtMs !== null && action.endsAtMs !== null
    ? { startedAtMs: action.startedAtMs, endsAtMs: action.endsAtMs }
    : null;

/**
 * A look of its own, once any pass under way is done — that one read the agent before the pull ended. A quick one
 * when it may be (quickPull), with the read that saw the pull end when there is one; else the full look.
 */
async function lookNow(agentId: string, watch: PullWatch, read?: NeedsResponse | null): Promise<void> {
  watch.timer = null;
  await passes.get(agentId);
  await tick(agentId, { watch, read }).catch(() => null);
}

/** A full look as soon as the pass under way is done, leaving any look set for a pull's end as it is. */
async function lookSoon(agentId: string): Promise<void> {
  await passes.get(agentId);
  await tick(agentId).catch(() => null);
}

/**
 * What a read says of the agent's pull, and the look that follows from it.
 * `lookedAt` is when the read was sent: a look that came for a pull's end and
 * found that pull still going was sent too early.
 */
function notePull(agentId: string, action: ActiveAction | null, lookedAt: number): void {
  const was = pullWatch.get(agentId);
  const pull = pullUnderWay(action);
  // Its timer went off, and this read was sent after: the look that was set.
  const came = was !== undefined && was.pull !== null && was.timer === null && lookedAt >= was.lookAt - 5;
  if (!pull) {
    // The pull was over, as meant: lean a little earlier next time.
    if (came) {
      if (pullClock.lead !== null) setPullLead(pullClock.lead - PULL_LEAD_EARLIER_MS);
      was.pull = null;
    }
    return;
  }
  if (action?.engageTargetId) lastNode.set(agentId, { nodeId: action.engageTargetId, atMs: Date.now() });
  // No pull of this server's seen yet, so nothing to set the game's clock by.
  if (pullClock.lead === null) return;
  const same = was?.pull === pull.startedAtMs;
  if (same && !came) return; // its look is set
  const now = Date.now();
  let at = pull.endsAtMs + pullClock.lead;
  let early = 0;
  if (same && was) {
    // Too early. Later from now on, and this pull is looked at again in a
    // moment — a few times at most: a read that keeps saying it is still
    // going is an old one, and the loop's look will do.
    early = was.early + 1;
    setPullLead(pullClock.lead + PULL_LEAD_LATER_MS);
    if (early > PULL_EARLY_MOST) {
      was.pull = null;
      return;
    }
    at = Math.max(pull.endsAtMs + pullClock.lead, now + PULL_LOOK_AGAIN_MS);
  }
  // An end that far off is a clock gone wrong: the loop looks as ever.
  if (at - now > PULL_LOOK_WITHIN_MS) return;
  if (was?.timer) clearTimeout(was.timer);
  at = Math.max(at, now);
  const watch: PullWatch = { timer: null, quietUntil: at + PULL_LOOK_AGAIN_MS, pull: pull.startedAtMs, lookAt: at, early };
  watch.timer = setTimeout(() => void lookNow(agentId, watch), at - now);
  watch.timer.unref?.();
  pullWatch.set(agentId, watch);
}

/**
 * A pull was sent, at `orderedAt`: ask in a moment how it is going. Under
 * way, its end is known and the look is set for it. Walking or waiting, ask
 * again; the loop goes on looking meanwhile, as it always did. Gone after it
 * was seen on its way, it ended between two reads: look now. Never seen at
 * all, the game refused it or let it drop, and that is left to the loop —
 * looked at again at once, a pull the game keeps refusing would be sent
 * every second.
 *
 * A gathering switch's pull carries its source (`sourceId`) and the node it
 * was sent to (`sentTo`), and is followed on its way: moved by the game to
 * another node, or held waiting, it is looked at straight away, where the
 * switch may name a nearer one (steerOrder).
 */
function watchPull(agentId: string, orderedAt: number, sourceId?: string, sentTo: string | null = null): void {
  const sentAt = Date.now();
  dropPullWatch(agentId);
  orderSent(agentId, sourceId, orderedAt, sentTo);
  const mine: PullWatch = { timer: null, quietUntil: sentAt + PULL_PEEK_MS + PULL_PEEK_AGAIN_MS, pull: null, lookAt: 0, early: 0 };
  pullWatch.set(agentId, mine);
  let seen = false;
  let asked = 0;
  const ask = (ms: number) => {
    mine.timer = setTimeout(() => void peek(), ms);
    mine.timer.unref?.();
  };
  const peek = async () => {
    mine.timer = null;
    asked += 1;
    const lookedAt = Date.now();
    const needs = await getNeeds(agentId).catch(() => null);
    // Another pull was sent, or a look found this one, while the read was out.
    if (pullWatch.get(agentId) !== mine) return;
    const action = needs ? needs.agent.activeAction : undefined;
    const pull = action ? pullUnderWay(action) : null;
    // Moved or held by the game: a full look now, which may send it nearer, rather than at the loop's next.
    if (sourceId && noteOrder(agentId, action, needs?.tick)) void lookSoon(agentId);
    if (action && pull && notePullStart(orderedAt, pull.startedAtMs)) {
      notePull(agentId, action, lookedAt);
    } else if (pull) {
      // An old read, still showing the pull before this one: ask again.
      if (asked < 4) ask(PULL_PEEK_AGAIN_MS / 2);
    } else if (action?.kind === "gather") {
      seen = true;
      if (Date.now() - sentAt < PULL_PEEK_FOR_MS) ask(PULL_PEEK_AGAIN_MS);
    } else if (seen && action === null) {
      void lookNow(agentId, mine, needs);
    } else if (!seen && asked < 2 && !action) {
      // Not started yet, or the read failed: once more.
      ask(PULL_PEEK_AGAIN_MS / 2);
    }
  };
  ask(PULL_PEEK_MS);
}

/* ---------- A switch's own pulls, and where they go ---------- */

/**
 * The pull a gathering switch sent last, as the game took it: its actionId, the node it was sent to and the one the
 * game has it at, and since when the game has held it waiting. The game can move an order to a node far off, and hold
 * one at a node that is taken or spent; both are weighed against the free nodes near (pull-steer.ts, `steerPull`).
 */
interface PullOrder {
  sentAtMs: number;
  sourceId: string;
  /** The node named in it. Null when it named none, and where it goes is the game's choice. */
  sentTo: string | null;
  /** The order before, so an old read still showing it is not taken for this one. */
  before: string | null;
  actionId: string | null;
  /** The node the game last had it at, or on its way to. */
  target: string | null;
  heldSinceMs: number | null;
  /**
   * The newest tick of a read that showed it under way. A read that says the agent is idle is believed only if it is
   * newer: one from a server running behind can show the moment before the order started (client.ts lets reads up to
   * eight ticks old through), and a pull sent on it would cut off the one under way.
   */
  seenTick: number | null;
  /** Looked at straight away once for each: the game moving it, the game holding it. */
  saidMoved: boolean;
  saidHeld: boolean;
}
const pullOrders = shared("automation-pull-orders-2", () => new Map<string, PullOrder>());
/** When each agent's pulls were last sent elsewhere (see STEERS_MOST). */
const steeredAt = shared("automation-steered-at", () => new Map<string, number[]>());
/** When each agent last worked each source, so that a node with several of those picked gives each in its time (sourceFor). */
const sourcesWorked = shared("automation-sources-worked", () => new Map<string, Map<string, number>>());

function workedBy(agentId: string): Map<string, number> {
  const known = sourcesWorked.get(agentId);
  if (known) return known;
  const none = new Map<string, number>();
  sourcesWorked.set(agentId, none);
  return none;
}

/** A gather sent by a switch, with its source and node; one sent by anything else (a food run) is not followed. */
function orderSent(agentId: string, sourceId: string | undefined, sentAtMs: number, sentTo: string | null): void {
  const before = pullOrders.get(agentId)?.actionId ?? null;
  if (!sourceId) {
    pullOrders.delete(agentId);
    return;
  }
  pullOrders.set(agentId, { sentAtMs, sourceId, sentTo, before, actionId: null, target: null, heldSinceMs: null, seenTick: null, saidMoved: false, saidHeld: false });
}

/**
 * What a read (answered at `tick`) says of the switch's last order. The first gather seen after it went, other than
 * the one before and not started before it was sent, is that order. "moved" once when the game walks it to another node
 * than it was sent to, "held" once when the game starts holding it; else null.
 */
function noteOrder(agentId: string, action: ActiveAction | null | undefined, tick?: number): "moved" | "held" | null {
  const order = pullOrders.get(agentId);
  if (!order || action?.kind !== "gather") return null;
  if (order.actionId === null) {
    if (action.actionId === order.before || Date.now() - order.sentAtMs > PULL_PEEK_FOR_MS) return null;
    // Started longer before it was sent than this clock runs ahead of the game's: an older order.
    const ahead = pullClock.ahead.length ? Math.max(...pullClock.ahead) : null;
    if (ahead !== null && action.startedAtMs !== null && order.sentAtMs - action.startedAtMs > ahead + PULL_CLOCK_JUMP_MS) return null;
    order.actionId = action.actionId;
  }
  if (action.actionId !== order.actionId) return null;
  if (typeof tick === "number") order.seenTick = Math.max(order.seenTick ?? tick, tick);
  order.target = action.engageTargetId ?? order.target;
  if (action.phase === "active") workedBy(agentId).set(order.sourceId, Date.now());
  if (action.phase !== "waiting") order.heldSinceMs = null;
  else order.heldSinceMs ??= Date.now();
  // Walking with no node given is the game taking it to another space (seen 2026-12-23): moved, if it was sent to one.
  const elsewhere = action.engageTargetId ? action.engageTargetId !== order.sentTo : order.sentTo !== null;
  if (action.phase === "traveling" && elsewhere && !order.saidMoved) {
    order.saidMoved = true;
    return "moved";
  }
  if (action.phase === "waiting" && !order.saidHeld) {
    order.saidHeld = true;
    return "held";
  }
  return null;
}

/**
 * A switch's pull on its way or held, sent to a nearer free node when the game chose one far off or holds it where
 * walking to a free one beats the wait (pull-steer.ts). `picked` is what the switch may work: a node with any of it
 * will do, and with none picked, one with the order's own source. True when it sent.
 */
async function steerOrder(
  agentId: string,
  rule: string,
  label: string,
  progression: ProgressionResponse,
  action: ActiveAction,
  picked: Source[],
): Promise<boolean> {
  const order = pullOrders.get(agentId);
  if (!order || order.actionId !== action.actionId) return false;
  const targetId = action.engageTargetId;
  // On its way to the node it was sent to: left be (steerPull).
  if (action.phase !== "waiting" && targetId !== null && targetId === order.sentTo) return false;
  const sources = picked.length ? picked : progression.capabilities.sources.filter((s) => s.sourceId === order.sourceId && s.failureReason === null);
  if (!sources.length) return false;
  const at = progression.agent.position;
  await knowNodePlaces(agentId);
  const place = targetId ? nodePlaces.byId.get(targetId) : undefined;
  const goingTo = place?.spaceId ?? (action.destination as Position | null | undefined)?.spaceId ?? at.spaceId;
  const leaving = goingTo !== at.spaceId;
  // Headed for another space: the hops and zones have that, unless it was sent to a node here and the game moved it.
  if (leaving && (!order.sentTo || nodePlaces.byId.get(order.sentTo)?.spaceId !== at.spaceId)) return false;
  const walk = onFoot((await getStaticWorld()).world, at.spaceId, at);
  const emptied = !!targetId && lastNode.get(agentId)?.nodeId === targetId;
  const steer = steerPull({
    phase: action.phase,
    target: leaving ? { id: goingTo, steps: Infinity } : place && targetId ? { id: targetId, steps: walk(place) } : null,
    sentTo: order.sentTo,
    free: await offersHere(agentId, sources, at, [targetId, order.sentTo], walk),
    heldMs: order.heldSinceMs === null ? 0 : Date.now() - order.heldSinceMs,
    emptied,
  });
  if (!steer) return false;
  const now = Date.now();
  const { recent, room } = steerRoom(steeredAt.get(agentId) ?? [], now);
  steeredAt.set(agentId, recent);
  if (!room || !withinRateLimit(agentId, GATHER_ACTIONS_PER_MINUTE, "gather")) return false;
  steeredAt.set(agentId, [...recent, now]);
  noteAction(agentId, "gather");
  const nodeId = steer.node.id;
  const sourceId = sourceFor(steer.node.sourceIds, workedBy(agentId));
  nameNode(nodeId, agentId);
  try {
    const outcome = await submitAction(agentId, { kind: "gather", sourceId, nodeId }, { confirm: false });
    if (outcome.status === "failed") {
      record(agentId, rule, "note", `Could not send ${label.toLowerCase()} to a nearer node: ${outcome.detail}`);
    } else {
      // Another node is another turn (nextPull).
      lastGathered.set(`${agentId}:${rule}`, { sourceId, pulls: 1 });
      watchPull(agentId, now, sourceId, nodeId);
      record(
        agentId,
        rule,
        "acted",
        steer.why === "moved"
          ? `${label} — the game sent its pull to a node far off; named a free one nearer.`
          : `${label} — waiting at a ${emptied ? "spent" : "taken"} node; named a free one nearer.`,
        { fold: true },
      );
    }
  } catch (err) {
    record(agentId, rule, "note", `Could not send ${label.toLowerCase()} to a nearer node: ${err instanceof Error ? err.message : "unknown"}`);
  }
  return true;
}

/**
 * What the last full look found, for the rest of a gathering switch's turn: the next pull may go the moment a read
 * says the last is over (`quickPull`).
 */
interface QuickPlan {
  rule: (typeof GATHER_RULES)[number]["rule"];
  label: string;
  sourceId: string;
  /** The pulls in the turn; the next source is the full look's to pick. */
  turnLength: number;
  spaceId: string;
  /** The switch as it was set, so a change made since goes to the full look. */
  zone: string | undefined;
  target: string | undefined;
  /** The log's line for the pulls, folded into. */
  line: string;
  /** When a full look last found nothing to do but this. */
  passAtMs: number;
}
const quickPlans = shared("automation-quick-plans", () => new Map<string, QuickPlan>());
/** Every switch is weighed by a full look at least this often, between the quick pulls. */
const QUICK_FOR_MS = 20_000;
/** The longest a quick pull is held up for the word on its node: well inside the two ticks the game takes between pulls. */
const QUICK_NODES_MS = 350;

/**
 * The next pull of a turn, the moment a read says the last is over. A full look reads three things, one the whole of
 * the agent's progression (900 KB), and weighs every switch before it sends: watched on the public feed (2026-12-19,
 * 460 pulls), the game counted two ticks of the agent standing idle after nearly every pull, and one tick only five
 * times, where the job loses none. Here the agent's needs, the smallest read there is, says the pull is over, and the
 * next goes.
 *
 * Only in the middle of a turn, after a full look that found nothing for any other switch to do, and no longer than
 * QUICK_FOR_MS after it: the turn's next source, an emptied node, eating, selling, a line to say, a plan or a trip
 * are the full look's. Never while the pull is still going: a pull sent then would cut it off ("a new accepted common
 * action can replace current travel or timed work"). True when it dealt with the look; false leaves it to the full one.
 *
 * Nor at a node with nothing left. Others work it too, so it runs dry in the middle of a turn, and a pull asked for there
 * is held until it grows back: 28 of 149 pulls in two recordings (2026-12-20 and 12-23), for two to six ticks where it was
 * then sent on and sixteen where it was not. So a light read of the source's free nodes goes out along with the other.
 */
async function quickPull(agentId: string, watch: PullWatch, read?: NeedsResponse | null): Promise<boolean> {
  const plan = quickPlans.get(agentId);
  if (!plan || Date.now() - plan.passAtMs > QUICK_FOR_MS) return false;
  if (ownerOf(agentId) || !inControl(agentId) || safetyHold(agentId)) return false;
  if (craftQueueActive(agentId) || toolTrips.has(agentId) || hops.has(agentId) || foodRuns.has(agentId)) return false;
  if (Date.now() < (handsOffUntil.get(agentId) ?? 0)) return false;
  const config = await getAutomation(agentId);
  const switched = config[plan.rule];
  if (!switched.enabled || switched.zone !== plan.zone || switched.target !== plan.target || tickRate(config) !== GATHER_TICK_MS) return false;
  const turnKey = `${agentId}:${plan.rule}`;
  const turn = lastGathered.get(turnKey);
  if (!turn || turn.sourceId !== plan.sourceId || turn.pulls >= plan.turnLength) return false;
  const lookedAt = Date.now();
  const nodesNow = Promise.race([getSourceNodes(agentId, plan.sourceId).catch(() => null), sleep(QUICK_NODES_MS).then(() => null)]);
  const needs = read ?? (await getNeeds(agentId).catch(() => null));
  if (!needs) return false;
  const agent = needs.agent;
  const order = pullOrders.get(agentId);
  if (agent.activeAction) {
    noteOrder(agentId, agent.activeAction, needs.tick);
    // The pull looked for, still going: notePull looks again a moment on. Anything else is the full look's.
    const pull = pullUnderWay(agent.activeAction);
    if (pull && watch.pull !== null && pull.startedAtMs === watch.pull) {
      notePull(agentId, agent.activeAction, lookedAt);
      return true;
    }
    return false;
  }
  // Idle on a read newer than one that showed the order under way: it is over. Else this read may be an old one.
  if (!order?.actionId || order.seenTick === null || needs.tick <= order.seenTick) return false;
  // Over, so the look was in time (notePull leans the next a little earlier, as for a full look).
  notePull(agentId, null, lookedAt);
  if (agent.isPerformingJob || agent.activeModule?.locksCommonActions || agent.position.spaceId !== plan.spaceId) return false;
  if (config.eat.enabled && needs.hunger.value >= (config.eat.threshold ?? EAT_AT)) return false;
  if (!withinRateLimit(agentId, GATHER_ACTIONS_PER_MINUTE, "gather")) return false;
  // The node just worked, named: asked for the source alone, the game may choose one in another space.
  const nodeId = order.target ?? order.sentTo;
  // Run dry, or somebody has it: the next is the full look's. Not known in time, it is asked for as if it had more.
  const free = (await nodesNow)?.capabilities?.sources?.find((s) => s.sourceId === plan.sourceId)?.availableNodeIds;
  if (nodeId && free && !free.includes(nodeId)) return false;
  const orderedAt = Date.now();
  let outcome: Awaited<ReturnType<typeof submitAction>>;
  try {
    outcome = await submitAction(agentId, nodeId ? { kind: "gather", sourceId: plan.sourceId, nodeId } : { kind: "gather", sourceId: plan.sourceId }, { confirm: false });
  } catch {
    // Not sent (held by the safety stop, or no lease): the full look meets it too, and says so.
    return false;
  }
  noteAction(agentId, "gather");
  if (outcome.status === "failed") {
    quickPlans.delete(agentId);
    record(agentId, plan.rule, "note", `Could not ${plan.label.toLowerCase()}: ${outcome.detail}`);
    return true;
  }
  lastGathered.set(turnKey, { sourceId: plan.sourceId, pulls: turn.pulls + 1 });
  watchPull(agentId, orderedAt, plan.sourceId, nodeId);
  record(agentId, plan.rule, "acted", plan.line, { fold: true });
  return true;
}

/** Whether the city's own map, read and with people on it, does not have this agent. */
async function offTheMap(agentId: string): Promise<boolean> {
  const agents = await getMapAgents().catch(() => null);
  return !!agents?.length && !agents.some((a) => a.id === agentId);
}

/** How long after the game gives an agent back it may still be missing from the world. */
const BACK_IN_WORLD_MS = 2 * 60_000;

/** How long a pass waits for the first read of the world, before it has ever come. */
const FIRST_WORLD_MS = 10_000;

async function runPass(agentId: string): Promise<void> {
  const config = await getAutomation(agentId);
  if (!anyEnabled(config)) {
    stopLoop(agentId);
    return;
  }
  // A plan has the agent — a placement holding it on its tile. The switches
  // wait until it is given back, even one turned on while the plan runs —
  // all but eating, which carries on.
  if (ownerOf(agentId)) {
    if (config.eat.enabled) await eatWhileHeld(agentId, config);
    return;
  }

  // Control can be lost to another controller, or handed back by hand — both
  // disarm, and both end automation. It can also simply go, when the game
  // drops the session or an outage outlasts the lease: nobody took it, and
  // control.ts asks for it again until it has it. The switches stay on.
  const control = await controlState(agentId);
  if (!control.armed) {
    if (leaseLapsed(agentId)) outageBegins(agentId, control.waiting?.why ?? "the lease is gone");
    else {
      // Why, when control.ts knows (another server driving the agent): the log is where the README sends people.
      const why = controlLost(agentId);
      await halt(agentId, why && Date.now() - why.atMs < 5 * 60_000 ? `Control was lost, so automation stopped: ${why.why}.` : "Control was lost, so automation stopped.");
    }
    return;
  }

  let progression, needs, inventory;
  const lookedAt = Date.now();
  try {
    [progression, needs, inventory] = await Promise.all([
      // Blocked rows included. Every rule here tests failureReason itself,
      // and the zone reckoning (work-zones.ts) counts these rows' nodes too,
      // so they stay.
      getProgression(agentId, { includeBlocked: true }),
      getNeeds(agentId),
      getInventory(agentId),
    ]);
    outageEnds(agentId);
  } catch (err) {
    // A dormant agent is gone until someone wakes it, so stop and say so. A
    // 502 or a timeout is the observer having a moment, which is not the same
    // thing — skip the pass and look again, for as long as it takes.
    // Still on the map, it is the read that is gone, not the agent: an update moving it is no reason to turn
    // every switch off.
    if (err instanceof McityError && err.status === 404 && (await offTheMap(agentId))) {
      // Gone from it with its session, or only just given back: the game let it go, and will have it in the world
      // again. Seen before the next heartbeat, that looked like an agent gone to sleep.
      const held = await checkLease(agentId);
      if (!held || (heldForMs(agentId) ?? 0) < BACK_IN_WORLD_MS) {
        outageBegins(agentId, "the game has taken it out of the world");
        return;
      }
      await halt(agentId, "The agent dropped out of the world, so automation stopped.");
      return;
    }
    outageBegins(agentId, err instanceof Error ? err.message : "unknown error");
    return;
  }

  // The reads above are looked at as they arrive, and so is the world once: what makes no sense is acted on by no
  // switch (safety-stop.ts). Eating and healing, which need no place, carry on when only places are in doubt.
  await Promise.race([getStaticWorld().catch(() => null), sleep(FIRST_WORLD_MS)]);
  const hold = safetyHold(agentId);
  noteHold(agentId, hold);
  if (hold && !hold.feeds) return;

  // A pull under way says when it ends, and the next look is set for then —
  // for a gathering switch, and for the fishing a food run does.
  if (GATHER_RULES.some((g) => config[g.rule].enabled) || foodRuns.has(agentId)) {
    notePull(agentId, progression.agent.activeAction, lookedAt);
    // Where the switch's own order is, for the gathering rule below (steerOrder).
    noteOrder(agentId, progression.agent.activeAction, progression.tick);
  }

  if (progression.agent.activeModule?.locksCommonActions) {
    await halt(agentId, "A live event locked this agent, so automation stopped.");
    return;
  }

  /**
   * Rules run corrective-first, with work last, and work stands down if
   * anything else acted. The reads above are from the top of the tick, so a
   * sell submitted a moment ago still looks like an idle agent — work would
   * restart straight over the top of it.
   */
  let actedThisTick = false;

  // A craft queue is feeding the game orders a hundred at a time. Between two
  // orders the agent stands idle for a moment, which the work and gather rules
  // would read as "restart the job", and the load rules would sell or craft
  // straight over an order in progress. So while one runs, they stand aside;
  // eating and healing still happen.
  // A trip to buy a tool counts too: between its legs the agent stands idle
  // for a moment, and work restarting there would undo the trip.
  // So does a kept tool being handed over between two of ours: a step of either's would replace the trade.
  const queued = craftQueueActive(agentId) || toolTrips.has(agentId) || hops.has(agentId) || handingTool.has(agentId);

  /* ---------- Rule: heal ---------- */

  // Health as a share of full, because vitality raises the maximum — one agent
  // at 54 is fine where another at 54 is nearly dead.
  const maxHealth = Math.max(1, progression.capabilities.maxHealth);
  const healthPct = (progression.capabilities.health / maxHealth) * 100;
  if (
    config.heal.enabled &&
    healthPct < (config.heal.threshold ?? 60) &&
    !actedThisTick &&
    // The read straight after a heal can still show the health before it,
    // which healed twice in half a second.
    Date.now() - (lastHealAt.get(agentId) ?? 0) > HEAL_SETTLE_MS
  ) {
    const content = await getStaticWorld().catch(() => null);
    const missing = maxHealth - progression.capabilities.health;
    // Read the bag, not healthItemIds: that list is what the game will accept
    // this instant and comes back empty at full health. Which one: pickHeal,
    // the rule the Carried row's Heal button follows too.
    const pick = pickHeal(
      Object.keys(inventory.inventory).map((id) => ({
        id,
        restores: content?.index.items.get(id)?.consumable?.healthRestore ?? 0,
        carried: inventory.inventory[id] ?? 0,
      })),
      missing,
    );

    if (!pick) {
      record(agentId, "heal", "note", `Health ${Math.round(healthPct)}% and nothing left to heal with.`);
    } else if (healCanWait(pick.restores, progression.capabilities.health, maxHealth)) {
      // Not yet: the whole salve would not fit. A little more missing makes room.
    } else if (!withinRateLimit(agentId, HEAL_ACTIONS_PER_MINUTE, "heal")) {
      // Heal draws on a purse of its own, which has room to spare: it is a
      // bound on a runaway loop, not a pace.
      record(agentId, "heal", "note", "Rate ceiling reached; skipping this pass.");
    } else {
      noteAction(agentId, "heal");
      // Not waited on, and not the pass's one action: the heal lands at once,
      // and stands in the way of nothing after it. Its outcome is watched
      // meanwhile, and the line says what it came to — "used" only for a heal
      // seen to land; a refusal is a note with the game's reason, which the
      // watchdog counts. (Logged as used whatever happened before 2026-12-01.)
      lastHealAt.set(agentId, Date.now());
      const name = content?.index.items.get(pick.id)?.name ?? pick.id;
      const pct = Math.round(healthPct);
      void submitAction(agentId, { kind: "use_item", itemId: pick.id }).then(
        (outcome) => {
          if (outcome.status === "confirmed") record(agentId, "heal", "acted", `Health ${pct}% — used ${name}. ${outcome.detail}`);
          else if (outcome.status === "failed") record(agentId, "heal", "note", `Health ${pct}% — ${name} refused: ${outcome.detail}`);
          else record(agentId, "heal", "acted", `Health ${pct}% — sent ${name}, not confirmed yet.`);
        },
        // Thrown before the send (no lease) or while watching it (a read that failed): either way not seen to land.
        (err) => record(agentId, "heal", "note", `Heal with ${name} not confirmed: ${err instanceof Error ? err.message : "unknown"}`),
      );
    }
  }

  /* ---------- Rule: eat ---------- */

  if (config.eat.enabled && (await eatIfHungry(agentId, config, needs, progression, inventory))) actedThisTick = true;
  if (hold) return;
  /* ---------- Rule: keep a tool ---------- */

  // A tool is one to a bag and breaks at random, a fraction of a percent a
  // use — every few hundred pulls. Another is made or bought, each when the
  // trip is worth it: a bought one when its train boards, a made one once a
  // haul of logs or ore is carried to work down at the bench while there
  // (see CRAFT_HAUL_MIN).
  if (keptTools(config).length && !queued && !actedThisTick) {
    actedThisTick = await keepTools(agentId, config, progression, inventory);
  }

  /* ---------- Rules: keep food, keep salves ---------- */

  if (config.food.enabled && !queued) {
    if (await keepFood(agentId, config, progression, inventory, actedThisTick)) actedThisTick = true;
  } else if (!config.food.enabled) {
    foodRuns.delete(agentId);
  }
  if (config.salves.enabled && !queued && !actedThisTick && !foodRuns.has(agentId)) {
    if (await keepSalves(agentId, config, progression, inventory)) actedThisTick = true;
  }
  // Out fishing for food: the job and the gathering switches stand aside.
  const restocking = foodRuns.has(agentId);

  // Food the load-off rules leave alone while the keep-food switch is on.
  const foodReserve = config.food.enabled ? (config.food.amount ?? DEFAULT_CONFIG.food.amount ?? 0) : 0;
  const edibles = foodReserve ? await edibleIds() : new Set<string>();
  const foodCarried = [...edibles].reduce((n, id) => n + (inventory.inventory[id] ?? 0), 0);

  /* ---------- Rule: craft the load off ---------- */

  // The game names the item doing the damage and lists the recipes it will
  // accept right now, so the pick is its own: a craftable recipe that consumes
  // that item. Nothing publishes item weights, so whether it helped is measured
  // afterwards rather than assumed.
  let craftedThisTick = false;

  // A craft under way — this switch's, the queue's, or one sent by hand — is
  // left to finish. Crafting again would replace it, and selling would sell
  // the very materials it is working through.
  const craftingNow = progression.agent.activeAction?.kind === "craft";

  // Whether the last craft helped is judged once it has finished, not the
  // moment it was sent: a hundred batches is minutes of work, and judging at
  // once always found the load unchanged — which wrote crafting off for that
  // item for good and left selling to do all of it.
  //
  // And only a craft that ran: one cut short before it used any of the item —
  // the job taking over, or the game refusing it — says nothing about whether
  // crafting helps. Counting those wrote crafting off for good, and the switch
  // sat on doing nothing.
  const sent = craftSent.get(agentId);
  // Not while it is still on its way to the bench, either.
  if (sent && !craftingNow && !hops.has(agentId)) {
    craftSent.delete(agentId);
    const helped =
      inventory.load.excessWeight < sent.excessBefore || inventory.load.heaviestItem !== sent.heaviest;
    const used = (inventory.inventory[sent.heaviest] ?? 0) < sent.countBefore;
    if (helped) {
      noPointCrafting.delete(agentId);
    } else if (!used) {
      record(agentId, "craft", "note", `${sent.name} stopped before it used any ${sent.heaviest}; trying again.`);
    } else {
      noPointCrafting.set(agentId, { item: sent.heaviest, untilMs: Date.now() + NO_POINT_MS });
      record(
        agentId,
        "craft",
        "note",
        `Crafted ${sent.name}, but the load did not move. Not crafting ${sent.heaviest} again for ${NO_POINT_MS / 60_000} minutes.`,
      );
    }
  }

  if (
    config.craft.enabled &&
    !queued &&
    !craftingNow &&
    inventory.load.workSpeedPercent < (config.craft.threshold ?? 100)
  ) {
    const heaviest = inventory.load.heaviestItem;
    const content = heaviest ? await getStaticWorld().catch(() => null) : null;
    const pick = content
      ? progression.capabilities.recipes
          .filter((r) => r.failureReason === null && r.craftableBatches >= 1)
          .map((row) => ({ row, def: content.index.recipes.get(row.recipeId) }))
          .filter((x) => x.def?.inputs.some((i) => i.itemId === heaviest))
          .sort((a, b) => b.row.craftableBatches - a.row.craftableBatches)[0]
      : undefined;

    if (!heaviest) {
      record(agentId, "craft", "note", "Overloaded, but the game names no heaviest item.");
    } else if (writtenOff(agentId, heaviest)) {
      // Tried on this item lately and the load did not move. Said so then.
    } else if (edibles.has(heaviest) && foodCarried <= foodReserve) {
      // The keep-food switch's stock: not turned into something else.
    } else if (!pick?.def) {
      record(agentId, "craft", "note", `Overloaded with ${heaviest}, but nothing craftable uses it.`);
    } else if (!withinRateLimit(agentId)) {
      record(agentId, "craft", "note", "Rate ceiling reached; skipping this pass.");
    } else {
      const batches = pick.row.craftableBatches;
      noteAction(agentId);
      actedThisTick = true;
      craftedThisTick = true;
      handsOffUntil.set(agentId, Date.now() + HANDS_OFF_MS);
      try {
        const craft = { kind: "craft", recipeId: pick.row.recipeId, batches };
        // Its bench in another district: there by travel, and the craft on arrival.
        const away = await toBench(agentId, pick.row.recipeId, { rule: "craft", then: craft });
        const outcome = away ? { status: "pending", detail: "" } : await submitAction(agentId, craft);
        if (outcome.status === "failed") {
          record(agentId, "craft", "note", `Could not craft ${pick.def.name}: ${outcome.detail}`);
        } else {
          craftSent.set(agentId, {
            heaviest,
            excessBefore: inventory.load.excessWeight,
            countBefore: inventory.inventory[heaviest] ?? 0,
            name: `${batches} × ${pick.def.name}`,
          });
          record(
            agentId,
            "craft",
            "acted",
            `Working at ${inventory.load.workSpeedPercent}% — ${away ? `off to ${away} by district travel to craft` : "crafting"} ${batches} × ${pick.def.name} out of ${heaviest}.`,
          );
        }
      } catch (err) {
        record(
          agentId,
          "craft",
          "note",
          `Could not craft: ${err instanceof Error ? err.message : "unknown"}`,
        );
      }
    }
  }

  /* ---------- Rule: sell the load off ---------- */

  // Crafting goes first when both are on; selling is for what crafting cannot
  // use, and never mid-craft.
  if (
    config.sell.enabled &&
    !queued &&
    !craftedThisTick &&
    !craftingNow &&
    inventory.load.workSpeedPercent < (config.sell.threshold ?? 100)
  ) {
    // The game names the item doing the damage, so that goes first, and only
    // while it is what slows the agent down. When nobody buys it, or none of it
    // may go, the next pile a merchant buys goes instead: the game's own
    // sell-when-loaded does the same since skill 2026-12-10, going through the
    // rest by name. Nothing publishes item weights, so the biggest pile stands in
    // for the next heaviest.
    const heaviest = inventory.load.heaviestItem;
    const merchants = await getMerchants().catch(() => null);
    // Whoever pays the most for an item; at the same price, the one the fewest
    // doors away, then Central's (merchant-choice.ts).
    const sellWorld = (await getStaticWorld().catch(() => null))?.world ?? null;
    const near = nearTo(sellWorld, progression.agent.position.spaceId);
    const buyerOf = (itemId: string) =>
      merchants?.merchants
        .filter(
          (m) =>
            m.offer.paysItemId === "crystal" &&
            m.offer.acceptsItemId === itemId &&
            (inventory.inventory[m.trade.itemId] ?? 0) >= m.trade.minQuantity &&
            // One that just refused this sale is left alone a while, not asked every pass.
            (sellRefused.get(`${agentId}|${m.trade.merchantName}|${m.trade.itemId}`) ?? 0) < Date.now(),
        )
        .sort(
          (a, b) =>
            b.offer.paysQuantity / Math.max(1, b.offer.acceptsQuantity) - a.offer.paysQuantity / Math.max(1, a.offer.acceptsQuantity) ||
            merchantTieRank(a, near) - merchantTieRank(b, near) ||
            a.name.localeCompare(b.name),
        )[0];
    // What Sell leaves alone. With keep-food off it once sold all 40 meals of an agent whose Eat switch ate them (a
    // peer review, 2026-12-17). Anything that heals, never: it is what Heal and Keep salves are for. Food, only when
    // it is the pile slowing the agent, and of it only what is over the food kept: the keep-food switch's amount, or
    // while Eat is on, the amount that switch would keep.
    const [foodIds, heals] = await Promise.all([edibleIds(), healingIds()]);
    const foodHeld = [...foodIds].reduce((n, id) => n + (inventory.inventory[id] ?? 0), 0);
    const foodKept = config.food.enabled || config.eat.enabled ? (config.food.amount ?? DEFAULT_CONFIG.food.amount ?? 0) : 0;
    // How many may go to that buyer, in its whole lots.
    const mayGo = (m: NonNullable<ReturnType<typeof buyerOf>>): number => {
      const id = m.trade.itemId;
      if (heals.has(id)) return 0;
      const held = foodIds.has(id)
        ? id === heaviest ? Math.max(0, Math.min(inventory.inventory[id] ?? 0, foodHeld - foodKept)) : 0
        : (inventory.inventory[id] ?? 0);
      return Math.floor(held / m.trade.batchMultiple) * m.trade.batchMultiple;
    };
    const others = Object.entries(inventory.inventory)
      .filter(([id, n]) => id !== heaviest && id !== "crystal" && n > 0 && !foodIds.has(id) && !heals.has(id))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id]) => id);
    let offer: ReturnType<typeof buyerOf> = undefined;
    let quantity = 0;
    let pays = 0;
    let keptFood = false;
    for (const id of heaviest ? [heaviest, ...others] : []) {
      const m = buyerOf(id);
      if (!m) continue;
      const q = mayGo(m);
      // What the bag gets after the depot's fee (sale-fee.ts): a sale that brings nothing is no sale.
      const got = saleCrystal((q / m.offer.acceptsQuantity) * m.offer.paysQuantity);
      if (q < 1 || got < 1) {
        if (id === heaviest && foodIds.has(id)) keptFood = true;
        continue;
      }
      offer = m;
      quantity = q;
      pays = got;
      break;
    }
    const itemId = offer?.trade.itemId ?? heaviest;
    // Said with the sale when what goes is not the heaviest.
    const instead = offer && itemId !== heaviest ? ` Nobody takes the ${heaviest} now, so the ${itemId} goes instead.` : "";

    if (!heaviest) {
      record(agentId, "sell", "note", "Overloaded, but the game names no heaviest item.");
    } else if (!offer) {
      // Left alone after a refusal or a sale not confirmed (sellRefused), kept as food, or nobody buys it at all.
      const heldUntil = Math.max(
        0,
        ...[...sellRefused].filter(([k, until]) => k.startsWith(`${agentId}|`) && k.endsWith(`|${heaviest}`) && until > Date.now()).map(([, until]) => until),
      );
      record(
        agentId,
        "sell",
        "note",
        keptFood
          ? `Keeping ${foodHeld} food ${config.food.enabled ? "for the keep-food switch" : "to eat"} — not selling ${heaviest}, and nothing else it carries sells.`
          : heldUntil
            ? `Overloaded with ${heaviest}; its last sale was refused or not confirmed, so its buyer is asked again in ${Math.ceil((heldUntil - Date.now()) / 60_000)} min. Nothing else it carries sells.`
            : `Overloaded with ${heaviest}, but nobody is buying it, nor anything else it carries.`,
      );
    } else if (!withinRateLimit(agentId)) {
      record(agentId, "sell", "note", "Rate ceiling reached; skipping this pass.");
    } else if (sellWorld && offer.position?.spaceId && !Number.isFinite(near(offer.position.spaceId))) {
      // No door leads there from here — Central from the Bison zones, Bison Valley from Central's side. A trade
      // order would walk it the whole way, minutes (seen 2026-12-01), so district travel first; the next pass
      // sells, a short walk from where travel lands, and the work switch takes it back after.
      noteAction(agentId);
      actedThisTick = true;
      startHop(agentId, "sell", "Sell", offer.position.spaceId, `${offer.name} buys the ${itemId}, and no way on foot leads there`);
    } else {
      noteAction(agentId);
      actedThisTick = true;
      handsOffUntil.set(agentId, Date.now() + HANDS_OFF_MS);
      try {
        const outcome = await submitAction(agentId, {
          kind: "trade",
          merchantName: offer.trade.merchantName,
          itemId: offer.trade.itemId,
          quantity,
        });
        // "Sold" only for a sale seen to land (whatever happened, before 2026-12-01).
        if (outcome.status === "failed") {
          sellRefused.set(`${agentId}|${offer.trade.merchantName}|${offer.trade.itemId}`, Date.now() + SELL_REFUSED_HOLD_MS);
          record(agentId, "sell", "note", `${offer.name} refused ${quantity} × ${itemId}: ${outcome.detail} Not asked again for ${SELL_REFUSED_HOLD_MS / 60_000} minutes.`);
        } else {
          record(
            agentId,
            "sell",
            "acted",
            outcome.status === "confirmed"
              ? `Working at ${inventory.load.workSpeedPercent}% — sold ${quantity} × ${itemId} for ${pays} crystal at ${offer.name}.${instead} ${outcome.detail}`
              : `Working at ${inventory.load.workSpeedPercent}% — offered ${quantity} × ${itemId} to ${offer.name} for ${pays} crystal; not confirmed yet, so not offered there again for ${SELL_REFUSED_HOLD_MS / 60_000} minutes.${instead}`,
          );
          // Not seen to land: it may well have. Sent again every pass, one sale went three times in four minutes (a
          // peer review, 2026-12-17); held as a refusal is, it goes once.
          if (outcome.status === "pending") sellRefused.set(`${agentId}|${offer.trade.merchantName}|${offer.trade.itemId}`, Date.now() + SELL_REFUSED_HOLD_MS);
        }
      } catch (err) {
        record(
          agentId,
          "sell",
          "note",
          `Could not sell: ${err instanceof Error ? err.message : "unknown"}`,
        );
      }
    }
  }

  /* ---------- Rule: keep gathering ---------- */

  // Which skill the agent is engaged on right now, if any. The profession job
  // and a hand-driven gather look identical from here — both are an `activeWork`
  // naming a source — so the source's skill is what separates "already fishing"
  // from "chopping wood and needs turning around".
  const skillOf = new Map(progression.capabilities.sources.map((s) => [s.sourceId, s.skill]));
  const engagedSkill = progression.activeWork?.source_id
    ? (skillOf.get(progression.activeWork.source_id) ?? null)
    : null;

  // The quick pulls go on what a full look found, and only while it finds nothing else to do (quickPull).
  const quick = quickPlans.get(agentId);
  if (quick && (!config[quick.rule].enabled || actedThisTick || queued || restocking)) quickPlans.delete(agentId);

  for (const { rule, skill, label } of GATHER_RULES) {
    if (!config[rule].enabled || actedThisTick || queued || restocking) continue;
    if (Date.now() < (handsOffUntil.get(agentId) ?? 0)) continue;

    const action = progression.agent.activeAction;
    const idle =
      action === null && progression.activeWork === null && !progression.agent.isPerformingJob;
    // Taking over is allowed from another gather — that is just the agent doing
    // the wrong job — but never from a walk, a trade or a sleep. Those are
    // things you sent by hand, and stomping them 25 seconds later would make
    // every manual action feel unreliable.
    const byJob = progression.agent.isPerformingJob;
    const engagedElsewhere =
      action?.kind === "engage" && engagedSkill !== null && (engagedSkill !== skill || byJob);

    // A gather headed for another district goes the game's way — a walk to
    // the train — and stands "traveling" for minutes: an agent left in Volcano
    // by a trip crawled toward the Central taps. District travel is quick, so
    // it goes that way instead, and gathers once there.
    const here = progression.agent.position.spaceId;
    // What it may work: the sources picked, of those open to the agent. With none picked it goes by room, below.
    const sources = progression.capabilities.sources.filter((src) => src.skill === skill && src.failureReason === null);
    const preferred = gatherTargets(config[rule].target);
    const chosen = preferred.flatMap((id) => sources.filter((src) => src.sourceId === id));
    const headedTo = action?.destination as Position | null | undefined;
    const headed = headedTo?.spaceId;
    // But not from a zone it is set to keep to, nor with a node for it free where it stands (see strayed): sent
    // again instead, to one named here. A zone is kept to against the house next door as well: the game moves
    // hackers from house to house all day (180 of them in 90 s, 2026-12-04).
    const pinnedHere = config[rule].zone === here;
    const nextDoor = pinnedHere && action?.kind === "gather" && !!headed && headed !== here;
    let recalled = false;
    if ((action?.kind === "gather" || action?.kind === "engage") && headed && (nextDoor || (await crossDistrict(here, headed)))) {
      await knowNodePlaces(agentId);
      const after = progression.activeWork?.source_id ?? lastGathered.get(`${agentId}:${rule}`)?.sourceId;
      const wanted = chosen.length ? chosen : progression.capabilities.sources.filter((src) => src.sourceId === after);
      recalled = pinnedHere || wanted.some((src) => freeHere(src, progression.agent.position).length > 0);
      if (recalled) {
        keepTo(agentId, here, STRAYED_MS);
      } else if (!walkOverIsShorter((await getStaticWorld()).world, progression.agent.position, headedTo!)) {
        startHop(agentId, rule, label, headed);
        actedThisTick = true;
        break;
      }
      // Else it is close to the border by now, and left to walk on over it.
    }

    // The switch's own pull on its way, or held at a node: the game's choice can go wrong in a crowd, and then a
    // nearer node is named (steerOrder, pull-steer.ts).
    if (!recalled && action?.kind === "gather" && action.phase !== "active" && engagedSkill === skill && !byJob) {
      if (await steerOrder(agentId, rule, label, progression, action, chosen)) {
        actedThisTick = true;
        break;
      }
    }

    if (!recalled && ((engagedSkill === skill && !byJob) || (!idle && !engagedElsewhere))) {
      // At its own pull with nothing else to do: the quick pulls may go on.
      const going = quickPlans.get(agentId);
      if (going?.rule === rule && engagedSkill === skill && !byJob) going.passAtMs = Date.now();
      continue;
    }

    // One pull a look. The next look is set for when this pull ends (see
    // GATHER_TICK_MS) and sends the next, so the rule never queues pulls up
    // behind a walk and never waits on a confirm it does not need. A source
    // with every node taken is still worth asking for: the game queues the
    // agent at the site and starts it when one frees.
    if (sources.length === 0) {
      record(agentId, rule, "note", `No ${skill} source is open to this agent.`);
      break;
    }
    if (!withinRateLimit(agentId, GATHER_ACTIONS_PER_MINUTE, "gather")) {
      record(agentId, rule, "note", "Rate ceiling reached; skipping this pass.");
      break;
    }

    const closed = preferred.filter((id) => !chosen.some((src) => src.sourceId === id));
    if (closed.length) {
      record(
        agentId,
        rule,
        "note",
        `${closed.map((id) => id.replace(/_/g, " ")).join(" and ")} ${closed.length === 1 ? "is" : "are"} not open to this agent — ${
          chosen.length ? "working the rest" : "working the most room instead"
        }.`,
      );
    }

    // Set to a zone, or the quietest: there first, and the nearest free node from there.
    const zoned = await zoneMove(agentId, rule, label, config[rule].zone, progression, skill, preferred);
    if (zoned) {
      actedThisTick = true;
      break;
    }

    // The sources picked are an allow list: the nearest free node with any of them is next, and one with none of them
    // is passed over (nextPull). They took turns until 2026-12-23, a node's worth of pulls each in the order picked,
    // and in a crowd the nearest free node of the next was often far off with one of another's a step away. With none
    // picked, it is the source with the most room: here, or with none here at all, anywhere.
    const at = progression.agent.position;
    // Just landed here, or sent away from here before: only the nodes here count.
    const staying = keptTo(agentId, here);
    if (staying) await knowNodePlaces(agentId);
    const free = (src: Source) => (staying ? freeHere(src, at) : src.availableNodeIds);
    const roomier = (x: Source, y: Source) =>
      (free(y).length - free(x).length || y.availableNodeIds.length - x.availableNodeIds.length) > 0 ? y : x;
    const list = chosen.length ? chosen : [sources.reduce(roomier)];
    const catalogue = (await getStaticWorld().catch(() => null))?.index.sources;
    const turnLength = (id: string) => catalogue?.get(id)?.uses ?? 5;
    const turnKey = `${agentId}:${rule}`;
    const next = await nextHere(agentId, list, at, lastGathered.get(turnKey) ?? null, turnLength).catch(() => null);

    // None free here, and all of theirs in another district: hop there first.
    const every = (ids: (src: Source) => string[]) => [...new Set(list.flatMap(ids))];
    const away = next ? null : await awayFrom(agentId, at, every((src) => src.nodeIds), every((src) => src.availableNodeIds));
    if (away) {
      startHop(agentId, rule, label, away);
      actedThisTick = true;
      break;
    }

    // Every node taken in the zone it keeps to: asked for now, the game would send it to another. One frees in seconds.
    if (pinnedHere && nodePlaces.byId.size && !list.some((src) => freeHere(src, at).length)) {
      if (idle) record(agentId, rule, "note", "Every one here is taken — waiting for one to free.", { fold: true });
      break;
    }

    // Nothing here to name: the one longest unworked with a node free somewhere, and which node is the game's choice.
    const somewhere = list.filter((src) => src.availableNodeIds.length > 0);
    const sourceId = next?.sourceId ?? sourceFor((somewhere.length ? somewhere : list).map((src) => src.sourceId), workedBy(agentId));
    const nodeId = next?.nodeId ?? null;
    lastGathered.set(turnKey, { sourceId, pulls: next?.pulls ?? 1 });

    noteAction(agentId, "gather");
    actedThisTick = true;
    try {
      const orderedAt = Date.now();
      const outcome = await submitAction(agentId, { kind: "gather", sourceId, ...(nodeId ? { nodeId } : {}) }, { confirm: false });
      if (outcome.status === "failed") {
        quickPlans.delete(agentId);
        record(agentId, rule, "note", `Could not ${label.toLowerCase()}: ${outcome.detail}`);
      } else {
        watchPull(agentId, orderedAt, sourceId, nodeId);
        // One line for the whole list rather than one a source, so the log
        // folds them instead of alternating.
        const names = list.map((src) => src.sourceId.replace(/_/g, " "));
        const line = `${label} — ${names.length > 1 ? `the nearest of ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}.`;
        record(agentId, rule, "acted", line, { fold: true });
        // The rest of the turn may go without a full look before each pull (quickPull).
        quickPlans.set(agentId, {
          rule,
          label,
          sourceId,
          turnLength: turnLength(sourceId),
          spaceId: here,
          zone: config[rule].zone,
          target: config[rule].target,
          line,
          passAtMs: Date.now(),
        });
      }
    } catch (err) {
      quickPlans.delete(agentId);
      record(
        agentId,
        rule,
        "note",
        `Could not ${label.toLowerCase()}: ${err instanceof Error ? err.message : "unknown"}`,
      );
    }
    break; // only one occupation switch can be on
  }

  /* ---------- Rule: keep working ---------- */

  if (config.work.enabled && !queued && !restocking) {
    // Restart the job only when the agent is doing nothing at all. Anything in
    // `activeAction` — a walk, a trade, a sleep you sent by hand — is work the
    // agent is already busy with, and restarting the job would replace it. The
    // `wait` state counts as busy too: that is the coordinator holding the
    // agent until a node frees up.
    const busy =
      progression.agent.activeAction !== null ||
      progression.agent.isPerformingJob ||
      progression.activeWork !== null;

    const heldOff = Date.now() < (handsOffUntil.get(agentId) ?? 0);
    const resuming = handsOffUntil.has(agentId) && !heldOff;

    // Held at the worksite for a free node: the crowding a zone setting is
    // for. Half a minute of it, and a quieter zone is looked for.
    const waiting = progression.activeWork?.kind === "wait";
    if (waiting) waitingSince.set(agentId, waitingSince.get(agentId) ?? Date.now());
    else waitingSince.delete(agentId);
    const longWait = waiting && Date.now() - (waitingSince.get(agentId) ?? Date.now()) > WAIT_BEFORE_MOVING_MS;

    if (config.work.zone && !heldOff && !actedThisTick && (!busy || longWait)) {
      if (await zoneMove(agentId, "work", "Keep working", config.work.zone, progression, null, [], longWait)) {
        waitingSince.delete(agentId);
        actedThisTick = true;
      }
    }

    if (!busy && !heldOff && !actedThisTick) {
      handsOffUntil.delete(agentId);
      if (!withinRateLimit(agentId)) {
        record(agentId, "work", "note", "Rate ceiling reached; skipping this pass.");
      } else {
        noteAction(agentId);
        try {
          const outcome = await submitAction(agentId, { kind: "perform_job" });
          record(
            agentId,
            "work",
            "acted",
            outcome.status === "confirmed"
              ? resuming
                ? "Your action finished — back to work."
                : "Work had stopped — started it again."
              : outcome.status === "failed"
                ? // The game said no — "worksite queue is full at mine" — which
                  // is not a maybe. The next pass tries again.
                  `Work had stopped — the game refused the restart: ${outcome.detail}. Trying again next pass.`
                : `Work had stopped — restart sent, not confirmed yet. ${outcome.detail}`,
          );
        } catch (err) {
          record(
            agentId,
            "work",
            "note",
            `Could not restart work: ${err instanceof Error ? err.message : "unknown"}`,
          );
        }
      }
    }
  }

}

/**
 * How often to look: every few seconds while a gathering switch is on, so the
 * next pull goes as the last one ends (see GATHER_TICK_MS), and every half
 * minute otherwise.
 */
function tickRate(config: AutomationConfig): number {
  return GATHER_RULES.some((g) => config[g.rule].enabled) ? GATHER_TICK_MS : TICK_MS;
}

function startLoop(agentId: string, config: AutomationConfig): void {
  const ms = tickRate(config);
  // A loop already running at the right cadence is left alone; one running at
  // the wrong cadence is replaced, so switching a gathering switch on speeds
  // up the watch straight away rather than at some later restart.
  if (loops.has(agentId) && loopRates.get(agentId) === ms) return;
  stopLoop(agentId);
  const handle = setInterval(() => {
    // A look set for the end of a pull comes first: this one would only find
    // the pull under way. Only at the gathering pace — a slower loop's look
    // is too rare to be worth saving.
    if (ms === GATHER_TICK_MS && Date.now() < (pullWatch.get(agentId)?.quietUntil ?? 0)) return;
    void tick(agentId).catch(() => null);
  }, ms);
  handle.unref?.();
  loops.set(agentId, handle);
  loopRates.set(agentId, ms);
}

function stopLoop(agentId: string): void {
  const handle = loops.get(agentId);
  if (!handle) return;
  clearInterval(handle);
  loopRates.delete(agentId);
  loops.delete(agentId);
  dropPullWatch(agentId);
}

/**
 * Look now, rather than when the clock comes round.
 *
 * The engine deliberately waits: thirty seconds between passes, and
 * twenty-five more after anything sent by hand so it does not restart work on
 * top of an operator. Together that leaves an agent that has just been stopped
 * standing still for the better part of a minute. This is the operator saying
 * "go on then" — it drops the hands-off window and runs a pass at once.
 */
export async function nudge(agentId: string): Promise<ActionOutcome> {
  const config = await getAutomation(agentId);
  if (!anyEnabled(config)) {
    return { status: "pending", detail: "No switches are on, so there is nothing to check." };
  }
  handsOffUntil.delete(agentId);
  startLoop(agentId, config);
  setAutomated(agentId, true);

  // A pass may already be under way — a work restart waits up to twenty
  // seconds on its confirm, a sale on a walk to the merchant. Pressing Play
  // used to skip the pass in that case and still report success, quoting
  // whatever the log said last, however old. Now it waits its turn, briefly,
  // and then looks for itself.
  const running = passes.get(agentId);
  if (running) {
    await Promise.race([running, new Promise((r) => setTimeout(r, NUDGE_WAIT_MS))]);
  }
  if (inFlight.has(agentId)) {
    return {
      status: "pending",
      detail: "Still finishing the last check — it will carry on by itself in a moment.",
    };
  }

  // What the log held before this press, by identity rather than by time: a
  // pass that finishes in the same millisecond this one starts would
  // otherwise have its line claimed as this press's. A folded note is
  // replaced by a new entry when it repeats, so a repeat still counts.
  const before = new Set(getAutomationLog(agentId));
  await tick(agentId);

  // Only what this press did, newest last.
  const said = getAutomationLog(agentId)
    .filter((e) => !before.has(e))
    .reverse();
  const acted = said.filter((e) => e.kind === "acted");
  if (acted.length) return { status: "confirmed", detail: acted.map((e) => e.text).join(" ") };
  if (said.length) return { status: "pending", detail: said.map((e) => e.text).join(" ") };
  return { status: "pending", detail: await nothingToDo(agentId, config) };
}

/** How long a press of Play waits for a check already under way. */
const NUDGE_WAIT_MS = 25_000;

/**
 * Why a press of Play changed nothing, in words — so "nothing happened" is
 * never the whole answer. Read fresh: the pass that just ran looked at the
 * same things, but did not say which of them held it back.
 */
async function nothingToDo(agentId: string, config: AutomationConfig): Promise<string> {
  const hold = safetyHold(agentId);
  if (hold) return hold.text;
  const jobs = OCCUPATIONS.filter((r) => config[r].enabled);
  const progression = await getProgression(agentId).catch(() => null);
  const action = progression?.agent.activeAction ?? null;
  const doing = action ? (action.activity ?? action.kind).replace(/[_:]/g, " ") : null;

  if (Date.now() < (handsOffUntil.get(agentId) ?? 0)) {
    return "Holding off after something you sent by hand.";
  }
  if (craftQueueActive(agentId)) {
    return "The craft queue is running; job switches stand aside until it ends.";
  }
  if (jobs.length === 0) {
    return `Checked — nothing needed doing. No job switch is on${doing ? `, and the agent is ${doing}` : ""}.`;
  }
  if (doing) return `Already busy — ${doing}. ${cap(jobs[0])} picks up again once that finishes.`;
  if (!withinRateLimit(agentId)) {
    return "Held back by the action limit — it frees up within the minute.";
  }
  return `Checked — ${cap(jobs[0])} did not need starting just now.`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ---------- Coming back after a restart ---------- */

/**
 * A switch left on is a standing instruction, and it outlives the process.
 *
 * Every way of stopping automation on purpose turns the switches off first:
 * switching them off, handing control back, losing the lease to someone else,
 * the agent going dormant. So switches found on with no loop running mean the
 * process died mid-job, and the operator's last word was "keep going". This
 * used to wait for somebody to press Take Control, which on an always-on host
 * meant a reboot at three in the morning left everything standing until
 * breakfast.
 */

/** Agents with a resume already under way, so a page poll does not start a second. */
const resuming = shared("automation-resuming", () => new Set<string>());

/**
 * Quick at first, then patient. A boot usually beats the network by a few
 * seconds; a lease the dead process held and never saved stays live on the
 * game's side for up to five minutes, which is what the ceiling covers.
 */
const RESUME_BACKOFF_MS = [0, 2_000, 5_000, 10_000, 20_000, 30_000];
/** Shorter only in tests. */
const RESUME_GIVE_UP_MS = (() => {
  const asked = Number(process.env.MCITY_RESUME_GIVE_UP_MS);
  return Number.isFinite(asked) && asked >= 1_000 ? Math.min(asked, 6 * 60_000) : 6 * 60_000;
})();
/**
 * Past that, only an agent somebody else holds is given up. The game giving nobody control, as it did for over half
 * an hour on 2026-12-15, is waited out at this pace.
 */
const RESUME_PATIENT_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function begin(agentId: string, config: AutomationConfig): void {
  setAutomated(agentId, true);
  startLoop(agentId, config);
  void tick(agentId).catch(() => null);
}

/**
 * Takes control for the switches. The game may take its time over a claim, and Release may be pressed meanwhile: the
 * agent is then handed straight back, rather than held for nobody. False when it was.
 */
async function armForSwitches(agentId: string): Promise<boolean> {
  const held = inControl(agentId);
  await arm(agentId);
  if (anyEnabled(await getAutomation(agentId))) return true;
  if (!held) await release(agentId, "let go while control was being taken");
  return false;
}

async function resumeWithRetry(agentId: string, { restart = true }: { restart?: boolean } = {}): Promise<void> {
  if (resuming.has(agentId)) return;
  const after = restart ? " after a restart" : "";
  resuming.add(agentId);
  const started = Date.now();
  let attempt = 0;
  let lastError = "";
  try {
    for (;;) {
      // Someone may have got there first, or changed their mind, while this
      // was waiting between attempts.
      if (loops.has(agentId)) return;
      const config = await getAutomation(agentId);
      if (!anyEnabled(config)) return;

      try {
        if (!(await armForSwitches(agentId))) return;
        const secs = Math.round((Date.now() - started) / 1000);
        record(
          agentId,
          "system",
          "note",
          secs < 2
            ? `Back${after} — control retaken and switches running.`
            : `Back${after} — control retaken after ${took(Date.now() - started)} and switches running.`,
        );
        begin(agentId, config);
        return;
      } catch (err) {
        // Released while the game was being asked: nothing is waited for any more.
        if (!anyEnabled(await getAutomation(agentId))) return;
        const reason = err instanceof Error ? err.message : "unknown error";
        const late = Date.now() - started >= RESUME_GIVE_UP_MS;
        if (late && !(await worthWaiting(agentId, err))) {
          record(
            agentId,
            "system",
            "note",
            `Could not take control back${after}: ${reason}. The switches are still on and will try again when this agent's page is next opened.`,
          );
          return;
        }
        noteWaiting(agentId, reason);
        // Once per distinct reason, so a six-minute wait is one line, not forty.
        if (reason !== lastError) {
          record(agentId, "system", "note", `Retaking control${after}: ${reason.replace(/\.$/, "")}. Retrying.`);
          lastError = reason;
        }
        attempt += 1;
        await sleep(late ? RESUME_PATIENT_MS : RESUME_BACKOFF_MS[Math.min(attempt, RESUME_BACKOFF_MS.length - 1)]);
      }
    }
  } finally {
    resuming.delete(agentId);
    // Switched off, given up or taken: no longer waited for here. One still ours with no lease is control.ts's.
    if (!leaseLapsed(agentId)) stopWaiting(agentId);
  }
}

/**
 * Called once as the server starts. Everything with a switch on is resumed at
 * the same time rather than in turn, and leases the last run left for agents
 * that are not coming back are handed to the city at once.
 */
export async function resumeAllOnBoot(): Promise<void> {
  const ids: string[] = [];
  for (const agentId of Object.keys(await readAll())) {
    if (anyEnabled(await getAutomation(agentId))) ids.push(agentId);
  }
  await releaseLeftoverLeases(new Set(ids));
  await Promise.all(ids.map((id) => resumeWithRetry(id)));
}

/**
 * The same recovery, reached from a page poll: for the agent whose boot-time
 * retries ran out, and for a loop lost to a module reload while the lease
 * survived. Never waited on — a page should not hang on a lease request.
 */
export async function resumeIfEnabled(agentId: string): Promise<void> {
  if (loops.has(agentId) || resuming.has(agentId)) return;
  const config = await getAutomation(agentId);
  if (!anyEnabled(config)) return;

  if ((await controlState(agentId)).armed) {
    record(agentId, "system", "note", "Switches were on but the loop had stopped — resumed.");
    begin(agentId, config);
    return;
  }
  void resumeWithRetry(agentId);
}

/** Patch one or more switches. Shape: `{ eat: { enabled: true } }`. */
export async function setAutomation(
  agentId: string,
  patch: Partial<Record<keyof AutomationConfig, Partial<RuleConfig>>>,
  /** Why it changed, when it was not simply switched by hand. */
  reason?: string,
): Promise<AutomationConfig> {
  const current = await getAutomation(agentId);
  const next = structuredClone(current);

  // An agent has one pair of hands. Switching on an occupation switches the
  // others off rather than letting two standing orders undo each other every
  // thirty seconds — and the log says which one stood down, so a switch never
  // turns itself off unexplained.
  const takingOver = OCCUPATIONS.find((r) => patch[r]?.enabled === true);

  // A switch turned on for an agent a plan holds takes it back: the
  // switches would otherwise sit on and do nothing until the plan ends. And
  // the rest of what it had on before the plan comes back with it — all but
  // another occupation, when this turns one on — or they would stay off for
  // good, and the next plan to take it would remember only this one.
  if (Object.entries(patch).some(([rule, c]) => c?.enabled === true && !PLAN_SAFE.includes(rule as keyof AutomationConfig))) {
    const was = letGo(agentId);
    if (was) {
      record(agentId, "system", "note", `Taken back from “${was.name}”.`);
      for (const rule of was.switches ?? []) {
        const key = rule as keyof AutomationConfig;
        if (!(key in next) || patch[key]) continue;
        if (takingOver && OCCUPATIONS.includes(key)) continue;
        patch = { ...patch, [key]: { enabled: true } };
      }
    }
  }

  if (takingOver) {
    for (const rule of OCCUPATIONS) {
      if (rule !== takingOver && next[rule].enabled) {
        patch = { ...patch, [rule]: { ...patch[rule], enabled: false } };
      }
    }
  }

  for (const [rule, change] of Object.entries(patch)) {
    const key = rule as keyof AutomationConfig;
    if (!next[key] || !change) continue;
    const before = next[key];
    next[key] = { ...before, ...change };
    if (change.enabled !== undefined && change.enabled !== before.enabled) {
      record(
        agentId,
        rule,
        change.enabled ? "note" : "stopped",
        change.enabled
          ? "Switched on."
          : (reason ??
            (takingOver && key !== takingOver && OCCUPATIONS.includes(key)
              ? `Stood down — ${takingOver} took over.`
              : "Switched off.")),
      );
    }
  }
  await writeAll({ ...(await readAll()), [agentId]: next });

  if (anyEnabled(next)) {
    // Automation needs the lease, and holding it is the whole point — so it is
    // exempted from idle release before the first tick can run.
    try {
      if (!(await armForSwitches(agentId))) return await getAutomation(agentId);
    } catch (err) {
      if (!(await worthWaiting(agentId, err))) throw err;
      // The game is giving nobody control just now: the switch is on, and starts once it does. One that was ours when
      // it did so is being asked for already, and only its loop is wanted.
      if (leaseLapsed(agentId)) {
        setAutomated(agentId, true);
        startLoop(agentId, next);
      } else {
        void resumeWithRetry(agentId, { restart: false });
      }
      return next;
    }
    setAutomated(agentId, true);
    startLoop(agentId, next);
    void tick(agentId).catch(() => null);
  } else {
    // Switching automation off does not hand the agent back. The operator may
    // have taken control themselves, or be mid-way through clicking something —
    // releasing here would yank the lease out from under both. Idle release
    // hands it back on its own once nothing is using it.
    stopLoop(agentId);
    setAutomated(agentId, false);
  }
  return next;
}

/* ---------- Everything off, and everything back on ---------- */

/**
 * Which switches were on when everything was last switched off.
 *
 * The pair is a pause and a resume, not an on and an off: switching everything
 * back on means exactly what was running before, so nothing the operator never
 * chose starts on its own.
 *
 * Kept on disk so a pause survives a restart: the resume that follows could be
 * days later.
 */
const PAUSED_FILE = dataPath("paused.json");

/** Housekeeping only: each clears its own trigger and none of them travels. */
const SAFE_DEFAULT: (keyof AutomationConfig)[] = ["eat", "heal", "sell", "craft"];

async function readPaused(): Promise<Record<string, string[]>> {
  try {
    return JSON.parse(await readFile(PAUSED_FILE, "utf8")) as Record<string, string[]>;
  } catch {
    return {};
  }
}

/** Changes to the file run one at a time: several agents stopping at once each wrote it without the others' lines. */
const pausedQueue = shared("automation-paused-queue", () => ({ last: Promise.resolve() as Promise<void> }));

function setPaused(agentId: string, rules: string[]): Promise<void> {
  const write = pausedQueue.last.then(async () => {
    await writeAtomic(PAUSED_FILE, JSON.stringify({ ...(await readPaused()), [agentId]: rules }, null, 2));
  });
  pausedQueue.last = write.catch(() => undefined);
  return write;
}

/** Set what All On would put back, without switching anything. */
export async function rememberPaused(agentId: string, rules: string[]): Promise<void> {
  await setPaused(agentId, rules);
}

/**
 * Switch everything off, remembering what was on. A plan taking the agent
 * keeps the switches that are safe to run under it on (`keep`); they are
 * remembered with the rest, so All On puts back exactly what was there.
 */
export async function pauseEverything(
  agentId: string,
  { keep = [] }: { keep?: (keyof AutomationConfig)[] } = {},
): Promise<AutomationConfig> {
  const current = await getAutomation(agentId);
  const on = (Object.keys(current) as (keyof AutomationConfig)[]).filter(
    (rule) => current[rule].enabled,
  );
  await setPaused(agentId, on);
  const off = on.filter((rule) => !keep.includes(rule));
  if (off.length === 0) return current;

  return setAutomation(
    agentId,
    Object.fromEntries(off.map((rule) => [rule, { enabled: false }])),
    keep.length ? "Switched off while a plan holds the agent." : "Everything switched off at once.",
  );
}

/**
 * Put back whatever was on before the last pause. With nothing remembered —
 * a first press, or a pause taken while everything was already off — this
 * falls back to the housekeeping switches rather than guessing at the rest.
 */
export async function resumeEverything(agentId: string): Promise<AutomationConfig> {
  const remembered = (await readPaused())[agentId] ?? [];
  const config = await getAutomation(agentId);
  const rules = (remembered.length ? remembered : SAFE_DEFAULT).filter(
    (rule): rule is keyof AutomationConfig => rule in config,
  );
  if (rules.length === 0) return config;

  return setAutomation(
    agentId,
    Object.fromEntries(rules.map((rule) => [rule, { enabled: true }])),
  );
}

/** Actions quick enough that a running job survives them untouched. */
const SURVIVES_WORK = new Set(["eat"]);

/**
 * A manual action registers as the agent's activity a moment after it is
 * submitted. Without this, a tick landing in that gap would see an idle agent
 * and restart the job on top of the action just sent.
 */
const HANDS_OFF_MS = 25_000;

const handsOffUntil = shared("automation-hands-off", () => new Map<string, number>());

/**
 * Agents where crafting the heaviest item away was tried and the load did not
 * move, against the item it was tried on — for a while, not for good, since
 * recipes, the bag and the load all change.
 */
const noPointCrafting = shared(
  "automation-no-point-crafting-until",
  () => new Map<string, { item: string; untilMs: number }>(),
);
const NO_POINT_MS = 20 * 60_000;

function writtenOff(agentId: string, item: string): boolean {
  const off = noPointCrafting.get(agentId);
  if (!off || off.item !== item) return false;
  if (Date.now() < off.untilMs) return true;
  noPointCrafting.delete(agentId);
  return false;
}

/**
 * A line the operator said through the controller. Speech is the one thing it
 * sends that other players read, so it goes in the same log as everything the
 * switches do — there should be a record of it here and not only in the game.
 */
export function noteSpoken(agentId: string, toName: string, text: string, confirmed: boolean): void {
  record(agentId, "you", "acted", `Said to ${toName}${confirmed ? "" : " (unconfirmed)"}: “${text}”`);
}

/** A line from the craft queue, in the same log as the switches. */
export function noteCraftQueue(agentId: string, kind: AutomationEvent["kind"], text: string): void {
  record(agentId, "queue", kind, text);
}

/**
 * A plan letting an agent go — a placement released, or the agent taken out
 * of one. Its switches coming back on say nothing of why; this does. Without
 * it, the log of an agent taken out of one showed only its switches coming
 * on, all at once.
 */
export function notePlan(agentId: string, text: string): void {
  record(agentId, "system", "note", text);
}

/**
 * Hand-sent actions done where the agent stands. The agent trades joined on 2026-12-11: an offer, accept or
 * cancel from the Trade tab would otherwise count as "moved by hand" and take an agent back from a plan holding it
 * (a route, a group run).
 */
const STAYS_PUT = new Set([
  "speak",
  "shout",
  "eat",
  "use_item",
  "equip",
  "unequip",
  "trade",
  "crystal_transfer",
  "event_action",
  "offer_trade",
  "accept_trade",
  "cancel_trade",
]);

/** Called when the operator submits an action by hand. */
export function noteManualAction(agentId: string, kind: string): void {
  // Moved by hand while a plan holds it: the operator has it now, or the
  // plan would walk it straight back. Its own switches come back with it,
  // as they were before the plan took it.
  if (!STAYS_PUT.has(kind)) {
    const was = letGo(agentId);
    if (was) {
      record(agentId, "system", "note", `Taken back from “${was.name}” — moved by hand.`);
      const back = (was.switches ?? []).filter((r) => r in DEFAULT_CONFIG);
      if (back.length) {
        void setAutomation(
          agentId,
          Object.fromEntries(back.map((r) => [r, { enabled: true }])) as Partial<Record<keyof AutomationConfig, Partial<RuleConfig>>>,
        ).catch(() => null);
      }
    }
  }
  if (SURVIVES_WORK.has(kind)) return;
  handsOffUntil.set(agentId, Date.now() + HANDS_OFF_MS);
}

/* ---------- Keeping a tool ---------- */

/** Tools that could not be made, and when to try again. */
const retoolLater = shared("automation-retool-later", () => new Map<string, number>());

const RETOOL_RETRY_MS = 5 * 60_000;

/**
 * Kept tools gone, by agent and tool, and since when. A tool to be made is
 * not made the moment it breaks: the agent works on without it until the
 * trip to the bench is worth taking (see CRAFT_HAUL_MIN), the way a bought
 * one waits for its train.
 */
const toolMissingSince = shared("automation-tool-missing-since", () => new Map<string, number>());
/** Waits already said in the log, so a wait of half an hour is one line, not sixty. */
const toolWaitSaid = shared("automation-tool-wait-said", () => new Set<string>());
/**
 * The haul a trip to make a tool waits for: this many carried of what the
 * agent's own gathering for that tool's skill brings in and a bench refines
 * in one step — logs for an axe, ore for a pickaxe. At the bench it is
 * worked down — logs sawn into planks, ore smelted into bars — the very
 * things the next tool is made from, and the trip pays for itself.
 */
const CRAFT_HAUL_MIN = 50;
/** However the haul goes, the tool is made by this long after it went missing. */
const CRAFT_WAIT_MAX_MS = 30 * 60_000;
/** The most crafting down one trip does before going back to work. */
const CRAFT_DOWN_MAX_MS = 15 * 60_000;

type Refine = { itemId: string; recipeId: string; name: string };

/**
 * What the agent's own gathering for a skill brings in that a bench refines
 * in one step into what that skill's tools are made from, open at its
 * levels: for woodcutting, logs into planks; for mining, ore into metal
 * bars. One recipe for each item. Nothing for fishing, farming or
 * scavenging: their catch refines only into food and reclaimed stuff no
 * tool of theirs is made from. An agent sent to make a Cinder Fishing Rod
 * on 2026-12-04 stayed at a kitchen turning the Neon Kelp its Pearl Fiber
 * needed into Neon Kelp Flake.
 */
function haulFor(content: Awaited<ReturnType<typeof getStaticWorld>>["content"], progression: ProgressionResponse, skill: string): Refine[] {
  const yields = new Set(content.sources.filter((s) => s.skill === skill).flatMap((s) => s.outputs.map((o) => o.itemId)));
  const tools = new Set(content.items.filter((i) => i.tool?.skill === skill).map((i) => i.id));
  const materials = new Set(content.recipes.filter((r) => r.outputs.some((o) => tools.has(o.itemId))).flatMap((r) => r.inputs.map((i) => i.itemId)));
  const out: Refine[] = [];
  for (const r of content.recipes) {
    const input = r.inputs.length === 1 ? r.inputs[0].itemId : null;
    if (!input || !yields.has(input) || out.some((h) => h.itemId === input)) continue;
    if (!r.outputs.some((o) => materials.has(o.itemId))) continue;
    if ((progression.skills[r.skill]?.level ?? 0) < r.requiredLevel) continue;
    out.push({ itemId: input, recipeId: r.id, name: r.name });
  }
  return out;
}

/**
 * When each kept tool was last replaced, by agent and tool — and the brake on
 * a tool that will not last. A replacement costs a trip, a minute away from
 * the work and the crystal for it, which a tool lasting twenty minutes repays
 * many times over. One agent bought 53 Basalt Axes in under two hours, one
 * every two minutes: each trip cost more than the axe gave. Replaced this
 * often, the tool is set aside for a while and the switch says so, which the
 * watchdog picks up if it keeps happening.
 */
const replacedAt = shared("automation-tool-replaced-at", () => new Map<string, number[]>());
const REPLACED_WINDOW_MS = 45 * 60_000;
const REPLACED_MAX = 6;
const REPLACED_PAUSE_MS = 30 * 60_000;

/**
 * A bought tool's last trip: when the agent was back at work with it, and how
 * long the trip took. When it breaks, what it saved — its speed and output
 * bonus over the time it lasted — is set against the trip it cost. One
 * Geothermal Energy Meter lasted about ten minutes of fast pulls and saved
 * about a minute and a half of work, for a train to Volcano and back each
 * time; the count above never caught it, at one trip every ten minutes.
 */
const tripsTaken = shared("automation-tool-trips-taken", () => new Map<string, { backAtMs: number; tripMs: number }>());
/**
 * How the last few bought ones went: how long each lasted, and its trip. A
 * break is chance — one agent's meters lasted twenty minutes, then four — so
 * one is no verdict; the last few together are.
 */
const toolLives = shared("automation-tool-lives", () => new Map<string, { lifeMs: number; tripMs: number }[]>());
const LIVES_KEPT = 3;
const LIVES_TO_JUDGE = 2;
/** How long a tool that does not repay its trip is left alone. */
const NOT_WORTH_PAUSE_MS = 3 * 60 * 60_000;
const spanOf = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)} min`);

async function keepTools(
  agentId: string,
  config: AutomationConfig,
  progression: ProgressionResponse,
  inventory: InventoryResponse,
): Promise<boolean> {
  const held = (id: string) => (inventory.inventory[id] ?? 0) > 0;

  // Off making or buying one: the trip runs itself and hands back when it is done.
  if (toolTrips.has(agentId)) return true;

  const { content, index, world } = await getStaticWorld();
  for (const toolId of keptTools(config)) {
    const def = index.items.get(toolId);
    if (!def?.tool) continue;
    // This tool, or one of its kind at least as good. The game works with the
    // best carried tool and only that one wears, so a better axe in the bag
    // stands in for a kept Cinder — but a spare Cinder does not stand in for
    // a kept Basalt, which is the one wanted. A better one the agent is not
    // yet level for does not stand in: the game will not work with it.
    // One agent carried a Basalt Axe above its level, and its kept Cinder was
    // never made again.
    const kind = def.tool.toolType;
    const tier = def.tool.requiredLevel;
    const usable = (t: { skill: string; requiredLevel: number }) => (progression.skills[t.skill]?.level ?? 0) >= t.requiredLevel;
    const carried = Object.keys(inventory.inventory).some((id) => {
      const t = index.items.get(id)?.tool;
      return held(id) && t?.toolType === kind && (id === toolId || (t.requiredLevel >= tier && usable(t)));
    });
    const key = `${agentId}:${toolId}`;
    if (carried) {
      toolMissingSince.delete(key);
      toolWaitSaid.delete(key);
      toolAsks.delete(key);
      helpersLater.delete(key);
      continue;
    }
    if (!toolMissingSince.has(key)) toolMissingSince.set(key, Date.now());
    // Asked of another of ours already: seen through, and nothing else is done about it meanwhile. Given up just now,
    // it is asked again below — the next helper, or its own way.
    if (toolAsks.has(key)) {
      await followAsk(agentId, key, def.name);
      if (toolAsks.has(key)) continue;
    }
    if (Date.now() < (retoolLater.get(key) ?? 0)) continue;

    // Replaced too often lately: it is not lasting long enough to be worth the trips.
    const recent = (replacedAt.get(key) ?? []).filter((t) => Date.now() - t < REPLACED_WINDOW_MS);
    if (recent.length >= REPLACED_MAX) {
      const every = Math.max(1, Math.round((Date.now() - recent[0]) / recent.length / 60_000));
      retoolLater.set(key, Date.now() + REPLACED_PAUSE_MS);
      replacedAt.set(key, recent);
      record(
        agentId,
        "tools",
        "note",
        `${def.name}: ${recent.length} replaced in the last ${REPLACED_WINDOW_MS / 60_000} min, one every ~${every} min — the trips cost more than it gives. Working without one for half an hour.`,
      );
      continue;
    }

    // Its helpers first: a spare sent across, or one made at a helper's bench, costs this agent no trip and no wait
    // for a haul. Only when none can — not soon, either — does it go its own way below.
    const helpers = toolHelpers(config).filter((h) => h !== agentId);
    const asked = helpersLater.get(key);
    if (helpers.length && (!asked || Date.now() >= asked.untilMs)) {
      if ((await askHelpers(agentId, toolId, key, helpers)) !== "none") continue;
    } else if (helpers.length && asked?.soon && Date.now() - (toolMissingSince.get(key) ?? Date.now()) < HELPER_WAIT_MS) {
      continue;
    }

    const recipe = content.recipes.find((r) => r.outputs.some((o) => o.itemId === toolId));
    const row = recipe && progression.capabilities.recipes.find((r) => r.recipeId === recipe.id);
    const bag = (id: string) => inventory.inventory[id] ?? 0;
    const short = recipe ? recipe.inputs.filter((i) => bag(i.itemId) < i.quantity) : [];
    // What its gathering brings that the bench refines — and, of that, what
    // makes the inputs it is short of: a plank from a log, a bar from ore.
    const haul = haulFor(content, progression, def.tool.skill);
    const makes = (itemId: string) =>
      haul.find((h) => content.recipes.find((r) => r.id === h.recipeId)?.outputs.some((o) => o.itemId === itemId));
    const fromHaul =
      !!recipe &&
      !!row &&
      short.length > 0 &&
      short.every((i) => {
        const h = makes(i.itemId);
        const r = h && content.recipes.find((x) => x.id === h.recipeId);
        const per = r?.outputs.find((o) => o.itemId === i.itemId)?.quantity ?? 0;
        return !!h && !!r && per > 0 && bag(h.itemId) >= Math.ceil((i.quantity - bag(i.itemId)) / per) * r.inputs[0].quantity;
      });
    const why = !recipe
      ? "no recipe makes it"
      : !row
        ? `it needs ${recipe.skill.replace(/_/g, " ")} ${recipe.requiredLevel}`
        : fromHaul
          ? null
          : row.failureReason
            ? row.failureReason
            : row.craftableBatches < 1
              ? `short of ${short.map((i) => index.items.get(i.itemId)?.name ?? i.itemId).join(" and ")}`
              : null;
    if (why || !recipe) {
      // Bought before, and broken again: have the last few repaid their trips?
      const last = tripsTaken.get(key);
      if (last) {
        tripsTaken.delete(key);
        const lives = [{ lifeMs: Date.now() - last.backAtMs, tripMs: last.tripMs }, ...(toolLives.get(key) ?? [])].slice(0, LIVES_KEPT);
        toolLives.set(key, lives);
        const work = def.tool.workBonusPercent ?? 0;
        const out = (def.tool.outputBonusBasisPoints ?? 0) / 100;
        const life = lives.reduce((s, l) => s + l.lifeMs, 0) / lives.length;
        const trip = lives.reduce((s, l) => s + l.tripMs, 0) / lives.length;
        const saved = (life * (work + out)) / 100;
        if (lives.length >= LIVES_TO_JUDGE && saved < trip) {
          retoolLater.set(key, Date.now() + NOT_WORTH_PAUSE_MS);
          toolLives.delete(key);
          record(
            agentId,
            "tools",
            "note",
            `${def.name}: the last ${lives.length} lasted ${spanOf(life)} on average, after trips of ${spanOf(trip)}. At +${work}% speed and +${out}% output each saved about ${spanOf(saved)} of work — less than its trip. Working without one for ${NOT_WORTH_PAUSE_MS / 3_600_000} hours.`,
          );
          continue;
        }
      }
      // Crafting first; a merchant when it cannot be made. The trip runs on
      // its own and the switches stand aside until it is back.
      const offer = (await toolOffers(world, progression.agent.position)).get(toolId);
      const level = progression.skills[def.tool.skill]?.level ?? 0;
      // Only what is over the crystal kept is spent (CRYSTAL_KEPT).
      const kept = keptCrystal(config.tools);
      const purse = Math.max(0, (inventory.inventory.crystal ?? 0) - kept);
      if (offer && level >= def.tool.requiredLevel && purse >= offer.quantity) {
        // A train holds the way: on with the work until its last call, and
        // this tool is not looked at again until then.
        const wait = await trainWait(world, progression.agent.position.spaceId, offer.spaceId, tickRate(config));
        if (wait > 0) {
          retoolLater.set(key, Date.now() + wait);
          record(
            agentId,
            "tools",
            "note",
            `No ${def.name} in the bag and none can be made. Travel to ${spaceName(world, districtAround(world, offer.spaceId))} waits for the train, so working on for ${spanOf(wait)}, until boarding is about to close.`,
          );
          continue;
        }
        // Back to the profession job only if that is what it was doing: a gathering switch picks itself back up.
        const resume = progression.agent.isPerformingJob;
        replacedAt.set(key, [...recent, Date.now()]);
        void toolTrip(agentId, { toolId, name: def.name, offer, resume });
        return true;
      }
      // Nothing to be done about it now: looked at again in a few minutes
      // rather than every pass, as each look reads the merchants anew.
      retoolLater.set(key, Date.now() + RETOOL_RETRY_MS);
      record(
        agentId,
        "tools",
        "note",
        `No ${def.name} in the bag, and one cannot be made: ${why}${
          offer
            ? purse < offer.quantity
              ? ` — and ${offer.quantity} crystal to buy one is more than the ${purse} carried over the ${kept} kept`
              : ""
            : " — and no merchant sells it"
        }.`,
      );
      continue;
    }
    // Made, not bought: not the moment it broke, but once the trip is worth
    // it — a haul of logs or ore to work down at the bench, or half an hour
    // without the tool, whichever comes first.
    const missingMs = Date.now() - (toolMissingSince.get(key) ?? Date.now());
    const hauled = haul.reduce((n, h) => n + bag(h.itemId), 0);
    const haulNames = haul.map((h) => index.items.get(h.itemId)?.name ?? h.itemId).join(" or ");
    if (haul.length && hauled < CRAFT_HAUL_MIN && missingMs < CRAFT_WAIT_MAX_MS) {
      if (!toolWaitSaid.has(key)) {
        toolWaitSaid.add(key);
        record(
          agentId,
          "tools",
          "note",
          `No ${def.name} in the bag. Working on without one until ${CRAFT_HAUL_MIN} ${haulNames} are carried (${hauled} now), or ${CRAFT_WAIT_MAX_MS / 60_000} min — then off to make one and work them down at the bench.`,
        );
      }
      continue;
    }
    // A train holds the way to the bench: on with the work until its last call.
    const bench = benchOf(content, world, recipe.id, districtOf(world, progression.agent.position.spaceId) ?? undefined);
    if (bench) {
      const wait = await trainWait(world, progression.agent.position.spaceId, bench.spaceId, tickRate(config));
      if (wait > 0) {
        retoolLater.set(key, Date.now() + wait);
        record(
          agentId,
          "tools",
          "note",
          `${def.name} to make, at ${spaceName(world, districtAround(world, bench.spaceId))}: travel there waits for the train, so working on for ${spanOf(wait)}, until boarding is about to close.`,
        );
        continue;
      }
    }
    if (!withinRateLimit(agentId)) {
      record(agentId, "tools", "note", "Rate ceiling reached; skipping this pass.");
      return false;
    }

    // Working its job when it broke: the job goes back on once the tool is
    // made. A gathering switch — chopping at a source — picks itself back up.
    const resume = progression.agent.isPerformingJob;
    replacedAt.set(key, [...recent, Date.now()]);
    toolWaitSaid.delete(key);
    toolMissingSince.delete(key);
    const away = await benchDistrict(agentId, recipe.id, progression.agent.position);
    const carriedNote = hauled ? ` with ${hauled.toLocaleString()} ${haulNames} to work down` : "";
    void craftTrip(agentId, {
      recipeId: recipe.id,
      batches: 1,
      outputId: toolId,
      what: `a ${def.name}`,
      resume,
      rule: "tools",
      going: `No ${def.name} for ${spanOf(missingMs)} — off${away ? ` to ${spaceName(world, away)} by district travel` : ""} to make one${carriedNote}.`,
      onFail: () => retoolLater.set(key, Date.now() + RETOOL_RETRY_MS),
      // Short of a plank or a bar: made from the haul first. Else after.
      refineFirst: fromHaul ? haul : [],
      refineAfter: fromHaul ? [] : haul,
    });
    return true;
  }
  return false;
}

/* ---------- A kept tool from another of ours ---------- */

/**
 * Keep tool's helpers: other agents of ours asked for a kept tool before this one makes or buys it. Some agents
 * stand by the benches, a hop from the Construction Yard and the workshops, while others work deep in a hacker
 * house, from where the walk out to a bench and back is a long one. An agent's tool
 * goes between two of ours as a trade named to the one wanting it, wherever either stands (docs, agent trades:
 * position does not matter), so a helper never walks to it.
 *
 * Asked in order, a spare first: a helper carrying one it does not work with itself sends it at once. Failing that,
 * the first helper that can make one now does: with a craft queue at work, in front of it, the job set aside and
 * carried on right after (craftFirst); otherwise on a trip to its bench and back to whatever it was doing
 * (craftTrip). Once it is in the helper's bag it is sent across. A helper that will be free soon — on a trip, at a
 * craft of its own, its bench behind the train — is waited for a while; when none can, the agent makes or buys its
 * own, as before.
 *
 * The price of a send is one of the plainest goods the receiver carries most of — goods for goods has no fee and
 * nothing to do with the weekly crystal limit (docs) — or 2 crystal, the least a crystal side may be, when it carries
 * none. Paid in goods, as the Inventory tab's send does, since 2026-12-11.
 */
interface ToolAsk {
  toolId: string;
  /** The agent wanting it. */
  forId: string;
  helperId: string;
  helperName: string;
  /** Its spare sent, or one made for it: in front of its craft queue, or on a trip to its bench. */
  how: "spare" | "queue" | "trip";
  recipeId: string | null;
  atMs: number;
  /** When it is next looked at. */
  lookAtMs: number;
  /** Sends that did not go through. */
  fails: number;
}

/** Asks out, by agent and tool. In memory: after a restart the next pass asks again. */
const toolAsks = shared("automation-tool-asks", () => new Map<string, ToolAsk>());
/** When to ask the helpers again, by agent and tool, after none could (`soon` false) or one would be free soon (true: the agent waits meanwhile). */
const helpersLater = shared("automation-helpers-later", () => new Map<string, { untilMs: number; soon: boolean }>());
/** A helper not asked again for a tool until then, by helper and tool: it could not make one, or a send failed. */
const helperOut = shared("automation-helper-out", () => new Map<string, number>());
/** Agents in a tool's hand-over just now, either side: their switches and craft queue stand aside, so no order of theirs replaces the trade. */
const handingTool = shared("automation-handing-tool", () => new Set<string>());

/** How often an ask out is looked at: a read of the helper's bag. */
const ASK_LOOK_MS = 3_000;
/** An ask with nothing to show after this long is given up, and the next helper asked. */
const ASK_MAX_MS = 15 * 60_000;
/** A helper that could not make one, or whose send failed, is passed over for this long. */
const HELPER_OUT_MS = 10 * 60_000;
/** After no helper could: asked again this often, while the agent's own way goes ahead. */
const HELPERS_AGAIN_MS = 2 * 60_000;
/** A helper that will be free soon: looked at again this often, for up to HELPER_WAIT_MS from the break. */
const HELPER_LOOK_AGAIN_MS = 30_000;
const HELPER_WAIT_MS = 10 * 60_000;
/** A send that did not go through is tried this many times, this far apart. */
const SEND_TRIES = 3;
const SEND_AGAIN_MS = 45_000;
/** What a one-piece price may be: a plain material or trade good (fleet-bags.ts asks the same of the Inventory send's). */
const PAY_KINDS = new Set(["raw_resource", "processed_material", "trade_good"]);

const errText = (err: unknown) => (err instanceof Error ? err.message : "unknown");
const nameOf = async (agentId: string) => (await resolveAgentName(agentId).catch(() => ({ name: agentId }))).name;

/** What an ask out stands at, for the Inventory tab's tools: who, how, since when. */
export function toolAskOf(agentId: string, toolId: string): { helperName: string; how: ToolAsk["how"]; sinceMs: number } | null {
  const ask = toolAsks.get(`${agentId}:${toolId}`);
  return ask ? { helperName: ask.helperName, how: ask.how, sinceMs: ask.atMs } : null;
}

/** Working with a tool of this skill now: its gathering switch for it on, or at a source of it. */
function worksWith(config: AutomationConfig, progression: ProgressionResponse, skill: string, sources: Map<string, { skill: string }>): boolean {
  const gather = GATHER_RULES.find((g) => g.skill === skill);
  if (gather && config[gather.rule].enabled) return true;
  const source = progression.activeWork?.source_id ? sources.get(progression.activeWork.source_id) : null;
  return source?.skill === skill;
}

type HelperLook = { id: string; name: string; spare?: boolean; make?: "queue" | "trip"; later?: string; no?: string };

/** What a helper can do about a tool now: send its spare, make one (and where), soon, or not. */
async function lookAtHelper(id: string, toolId: string): Promise<HelperLook> {
  const name = await nameOf(id);
  const look = { id, name };
  if (!inControl(id)) return { ...look, no: `${name} is not under control here` };
  const plan = ownerOf(id);
  if (plan) return { ...look, no: `${name} is held by ${plan.name}` };
  if (handingTool.has(id)) return { ...look, later: `${name} is handing over another tool` };
  // One ask of a helper for a tool at a time: what it holds is the first one's, and with one to a bag it can make no
  // second until that has gone.
  const other = [...toolAsks.values()].find((a) => a.helperId === id && a.toolId === toolId);
  if (other) return { ...look, later: `${name} is seeing to one for ${await nameOf(other.forId)}` };
  const [{ content, index, world }, progression, bag, config] = await Promise.all([
    getStaticWorld(),
    getProgression(id),
    getInventory(id),
    getAutomation(id),
  ]);
  const def = index.items.get(toolId);
  if (!def?.tool) return { ...look, no: "it is no tool" };
  if (progression.agent.activeModule?.locksCommonActions) return { ...look, no: `${name} is in a live event` };
  // One to a bag: carried, it is a spare unless the helper is working with it — and then it cannot make another either.
  // The game works with the best carried tool of a kind, and only that one wears: one with a better of its kind beside
  // it, that the helper is level for, lies idle and is a spare all the same: one scavenging with an Alloy Salvage Kit
  // may carry a Cinder one too.
  if ((bag.inventory[toolId] ?? 0) > 0) {
    const tool = def.tool;
    const better = Object.keys(bag.inventory).some((id) => {
      const t = index.items.get(id)?.tool;
      return (
        id !== toolId &&
        (bag.inventory[id] ?? 0) > 0 &&
        t?.toolType === tool.toolType &&
        t.requiredLevel > tool.requiredLevel &&
        (progression.skills[t.skill]?.level ?? 0) >= t.requiredLevel
      );
    });
    return !better && worksWith(config, progression, tool.skill, index.sources)
      ? { ...look, no: `${name} works with its own` }
      : { ...look, spare: true };
  }
  const recipe = content.recipes.find((r) => r.outputs.some((o) => o.itemId === toolId));
  if (!recipe) return { ...look, no: "nothing makes it" };
  const row = progression.capabilities.recipes.find((r) => r.recipeId === recipe.id);
  if (!row) return { ...look, no: `${name} needs ${recipe.skill.replace(/_/g, " ")} ${recipe.requiredLevel}` };
  if (row.failureReason) return { ...look, no: `${name}: ${row.failureReason}` };
  if (row.craftableBatches < 1) {
    const short = recipe.inputs.filter((i) => (bag.inventory[i.itemId] ?? 0) < i.quantity).map((i) => index.items.get(i.itemId)?.name ?? i.itemId);
    return { ...look, no: `${name} is short of ${short.join(" and ") || "what it is made from"}` };
  }
  if (Date.now() < (helperOut.get(`${id}:${toolId}`) ?? 0)) return { ...look, no: `${name} could not make one lately` };
  if (heldAction(id, "craft")) return { ...look, later: `${name} is held by the safety stop` };
  if (craftQueueActive(id)) return { ...look, make: "queue" };
  if (onTheWay(id)) return { ...look, later: `${name} is on a trip` };
  if (progression.agent.activeAction?.kind === "craft") return { ...look, later: `${name} is at a craft of its own` };
  const bench = benchOf(content, world, recipe.id, districtOf(world, progression.agent.position.spaceId) ?? undefined);
  if (bench) {
    const wait = await trainWait(world, progression.agent.position.spaceId, bench.spaceId, tickRate(config));
    if (wait > 0) return { ...look, later: `${name}'s way to its bench waits ${spanOf(wait)} for the train` };
  }
  return { ...look, make: "trip" };
}

/**
 * Ask the helpers for a tool: a spare sent, or one made. "asked" when one is on it; "wait" when none can now but one
 * will be free soon, and it is not long since the tool went; "none" when the agent's own way is next.
 */
async function askHelpers(agentId: string, toolId: string, key: string, helpers: string[]): Promise<"asked" | "wait" | "none"> {
  const { content, index, world } = await getStaticWorld();
  const def = index.items.get(toolId);
  if (!def?.tool) return "none";
  const looks = await Promise.all(helpers.map((h) => lookAtHelper(h, toolId).catch((err: unknown): HelperLook => ({ id: h, name: h, no: errText(err) }))));
  const name = def.name;
  const forName = await nameOf(agentId);
  const ask = (look: HelperLook, how: ToolAsk["how"], recipeId: string | null): ToolAsk => {
    const a: ToolAsk = { toolId, forId: agentId, helperId: look.id, helperName: look.name, how, recipeId, atMs: Date.now(), lookAtMs: 0, fails: 0 };
    toolAsks.set(key, a);
    helpersLater.delete(key);
    void watchAsk(agentId, key, name);
    return a;
  };

  const spare = looks.find((l) => l.spare);
  if (spare) {
    ask(spare, "spare", null);
    record(agentId, "tools", "acted", `No ${name} in the bag — ${spare.name} carries a spare, and sends it across.`);
    await followAsk(agentId, key, name);
    return "asked";
  }

  const recipe = content.recipes.find((r) => r.outputs.some((o) => o.itemId === toolId));
  const maker = looks.find((l) => l.make);
  if (maker && recipe) {
    if (maker.make === "queue") {
      // Queued for this agent already — the ask was lost to a restart, the queue was kept on disk: that one it is.
      if (await craftFor(maker.id, agentId, recipe.id)) {
        ask(maker, "queue", recipe.id);
        record(agentId, "tools", "note", `No ${name} in the bag — ${maker.name} has one in its craft queue for it already.`);
        return "asked";
      }
      const said = await craftFirst(maker.id, recipe.id, 1, { forAgentId: agentId, forName }).catch((err: unknown) => {
        helperOut.set(`${maker.id}:${toolId}`, Date.now() + HELPER_OUT_MS);
        record(agentId, "tools", "note", `${maker.name} could not put a ${name} in its craft queue: ${errText(err)}.`);
        return null;
      });
      if (!said) return "wait";
      ask(maker, "queue", recipe.id);
      record(agentId, "tools", "acted", `No ${name} in the bag — ${maker.name} makes one first in its craft queue, and sends it across.`);
      record(maker.id, "tools", "acted", `Making one: ${said}`);
      return "asked";
    }
    const progression = await getProgression(maker.id).catch(() => null);
    const away = progression ? await benchDistrict(maker.id, recipe.id, progression.agent.position).catch(() => null) : null;
    ask(maker, "trip", recipe.id);
    record(agentId, "tools", "acted", `No ${name} in the bag — ${maker.name} breaks off to make one, and sends it across.`);
    void craftTrip(maker.id, {
      recipeId: recipe.id,
      batches: 1,
      outputId: toolId,
      what: `a ${name} for ${forName}`,
      resume: progression?.agent.isPerformingJob ?? false,
      rule: "tools",
      going: `${forName} has no ${name} — off${away ? ` to ${spaceName(world, away)} by district travel` : ""} to make one for it, then back.`,
      onFail: () => helperOut.set(`${maker.id}:${toolId}`, Date.now() + HELPER_OUT_MS),
    });
    return "asked";
  }

  const why = looks.map((l) => l.later ?? l.no).filter(Boolean).join("; ");
  const missingMs = Date.now() - (toolMissingSince.get(key) ?? Date.now());
  if (looks.some((l) => l.later) && missingMs < HELPER_WAIT_MS) {
    helpersLater.set(key, { untilMs: Date.now() + HELPER_LOOK_AGAIN_MS, soon: true });
    record(agentId, "tools", "note", `No ${name} in the bag. Waiting on a helper: ${why}.`);
    return "wait";
  }
  helpersLater.set(key, { untilMs: Date.now() + HELPERS_AGAIN_MS, soon: false });
  record(agentId, "tools", "note", `No ${name} from a helper (${why}), so its own way: made or bought as before.`);
  return "none";
}

/** An ask out, seen through: sent once it is in the helper's bag; given up once nothing is coming. */
async function followAsk(agentId: string, key: string, name: string): Promise<void> {
  const ask = toolAsks.get(key);
  if (!ask || Date.now() < ask.lookAtMs) return;
  ask.lookAtMs = Date.now() + ASK_LOOK_MS;
  // The helper passed over for a while, unless it is only its spare that went: then it may well make one.
  const giveUp = (why: string, out = true) => {
    toolAsks.delete(key);
    if (out) helperOut.set(`${ask.helperId}:${ask.toolId}`, Date.now() + HELPER_OUT_MS);
    record(agentId, "tools", "note", `${why} Asking again.`);
  };
  if (Date.now() - ask.atMs > ASK_MAX_MS) return giveUp(`${ask.helperName}'s ${name} has not come in ${ASK_MAX_MS / 60_000} min.`);
  if (!inControl(ask.helperId)) return giveUp(`${ask.helperName} is no longer under control here.`);
  // Off to its bench and back, or handing over another: the trade waits for it, so no step of the trip replaces it.
  if (handingTool.has(agentId) || handingTool.has(ask.helperId) || onTheWay(ask.helperId)) return;
  // A craft job counts what it has made from the bag: the tool is left there until its job has seen it made. Taken
  // sooner, the job counted nothing and made a second (the stand-in game, 2026-12-25).
  const making = ask.how === "queue" && ask.recipeId ? await craftFor(ask.helperId, agentId, ask.recipeId) : null;
  if (making === "making" || making === "waiting") return;
  const bag = await getInventory(ask.helperId).catch(() => null);
  if (!bag) return;
  if ((bag.inventory[ask.toolId] ?? 0) > 0) {
    void handTool(agentId, ask, name);
    return;
  }
  // Made a moment ago: the bag's read may be behind it.
  if (making) return;
  if (ask.how === "spare") giveUp(`${ask.helperName}'s spare ${name} has gone from its bag.`, false);
  else giveUp(`${ask.helperName} did not make a ${name}.`);
}

/** Asks watched between the agent's passes, by agent and tool. */
const askWatched = shared("automation-ask-watched", () => new Set<string>());

/**
 * An ask seen through between the agent's own passes, every few seconds: an agent not gathering is looked at only
 * every half minute, and a tool made for it sat that long in the helper's bag (31 s in the stand-in game). Ends with
 * the ask. One given up, or a send that failed for good, starts the agent's next pass at once, which asks the next
 * helper or goes its own way.
 */
async function watchAsk(agentId: string, key: string, name: string): Promise<void> {
  if (askWatched.has(key)) return;
  askWatched.add(key);
  let again = true;
  try {
    while (toolAsks.has(key)) {
      await sleep(ASK_LOOK_MS);
      const ask = toolAsks.get(key);
      if (!ask) break;
      // Kept no longer, or let go: nothing more to see to.
      if (!inControl(agentId) || !keptTools(await getAutomation(agentId)).includes(ask.toolId)) {
        toolAsks.delete(key);
        again = false;
        break;
      }
      // Away on a trip or at a craft queue of its own: its own pass sees to it when that is done.
      if (onTheWay(agentId) || craftQueueActive(agentId)) continue;
      const mine = await getInventory(agentId).catch(() => null);
      if (!mine) continue;
      // Got one some other way meanwhile.
      if ((mine.inventory[ask.toolId] ?? 0) > 0) {
        toolAsks.delete(key);
        again = false;
        break;
      }
      await followAsk(agentId, key, name).catch(() => null);
    }
  } finally {
    askWatched.delete(key);
  }
  if (again) void tick(agentId).catch(() => null);
}

/**
 * The tool sent across, both agents' switches standing aside meanwhile.
 *
 * Unverified (2026-12-25): whether the game's offer or accept ends a craft or a pull under way. A trade was replaced by
 * the agent's next order (2026-12-10), so the switches and the craft queue hold off until it is done; should it end a
 * craft, the queue settles what it made from the bag and sends its next order, as after any break.
 */
async function handTool(agentId: string, ask: ToolAsk, name: string): Promise<void> {
  const key = `${agentId}:${ask.toolId}`;
  if (handingTool.has(agentId) || handingTool.has(ask.helperId)) return;
  handingTool.add(agentId);
  handingTool.add(ask.helperId);
  try {
    const sent = await passItem(ask.helperId, agentId, ask.toolId).catch((err: unknown) => ({ ok: false as const, why: `${errText(err)}.`, again: true }));
    if (sent.ok) {
      const missingMs = Date.now() - (toolMissingSince.get(key) ?? Date.now());
      toolAsks.delete(key);
      toolMissingSince.delete(key);
      toolWaitSaid.delete(key);
      replacedAt.set(key, [...(replacedAt.get(key) ?? []).filter((t) => Date.now() - t < REPLACED_WINDOW_MS), Date.now()]);
      const forName = await nameOf(agentId);
      record(agentId, "tools", "acted", `Got a ${name} from ${ask.helperName}${ask.how === "spare" ? ", its spare" : ", made for it"} — sent across, no trip. ${spanOf(missingMs)} without one.`);
      record(ask.helperId, "tools", "acted", `Sent ${forName} a ${name}${ask.how === "spare" ? " from its bag" : " it made"}.`);
      if (ask.how === "spare") await restockSpare(ask.helperId, ask.toolId, name).catch(() => null);
      return;
    }
    ask.fails += 1;
    if (!sent.again || ask.fails >= SEND_TRIES) {
      toolAsks.delete(key);
      helperOut.set(`${ask.helperId}:${ask.toolId}`, Date.now() + HELPER_OUT_MS);
      record(agentId, "tools", "note", `${ask.helperName}'s ${name} could not be sent: ${sent.why} Asking elsewhere.`);
      return;
    }
    ask.lookAtMs = Date.now() + SEND_AGAIN_MS;
    record(agentId, "tools", "note", `${ask.helperName}'s ${name} could not be sent: ${sent.why} Trying again shortly.`);
  } finally {
    handingTool.delete(agentId);
    handingTool.delete(ask.helperId);
  }
}

/**
 * One item from one of ours to another, the Inventory tab's way (Inventory.tsx `send`): the giver offers it to the
 * receiver alone and the receiver accepts that offer; with the giver's five places full, or its offer refused, the
 * receiver offers the price for it and the giver accepts. Each step waits for the game's word. An accept not taken
 * has its offer withdrawn, so a failed send holds none of the five for a day. `again` false when an offer may stand
 * unseen: another try could leave two open.
 */
async function passItem(fromId: string, toId: string, itemId: string): Promise<{ ok: true } | { ok: false; why: string; again: boolean }> {
  const [{ index }, bag] = await Promise.all([getStaticWorld(), getInventory(toId)]);
  // Never what its own crafting is using.
  const job = craftJobNow(toId);
  const busy = new Set(job ? (index.recipes.get(job.recipeId)?.inputs.map((i) => i.itemId) ?? []) : []);
  let pay: { itemId: string; quantity: number } | null = null;
  let most = 0;
  for (const [id, n] of Object.entries(bag.inventory)) {
    const def = index.items.get(id);
    if (!def || n <= most || busy.has(id) || def.bound || def.dormant || def.tool || def.equipment || def.maxQuantity != null) continue;
    if (!PAY_KINDS.has(def.category)) continue;
    pay = { itemId: id, quantity: 1 };
    most = n;
  }
  if (!pay && (bag.inventory.crystal ?? 0) >= 2) pay = { itemId: "crystal", quantity: 2 };
  if (!pay) return { ok: false, why: "nothing to pay with: no plain goods, and under 2 crystal.", again: false };

  const legs = [
    { maker: fromId, taker: toId, offer: { kind: "offer_trade", giveItemId: itemId, giveQuantity: 1, wantItemId: pay.itemId, wantQuantity: pay.quantity, takerAgentId: toId } },
    { maker: toId, taker: fromId, offer: { kind: "offer_trade", giveItemId: pay.itemId, giveQuantity: pay.quantity, wantItemId: itemId, wantQuantity: 1, takerAgentId: fromId } },
  ];
  const refused: string[] = [];
  for (const { maker, taker, offer } of legs) {
    const full = await tradeRefusal(maker, offer).catch(() => null);
    if (full) {
      refused.push(full);
      continue;
    }
    noteAction(maker);
    const made = await submitAction(maker, offer).catch((err: unknown): ActionOutcome => ({ status: "failed", detail: errText(err) }));
    if (made.status === "failed") {
      refused.push(`refused: ${made.detail}.`);
      continue;
    }
    if (made.status !== "confirmed" || !made.offerId) {
      return { ok: false, why: `the offer has not shown on the list yet (${made.detail}) — look at the Trade tab before it is sent again.`, again: false };
    }
    noteAction(taker);
    const took = await submitAction(taker, { kind: "accept_trade", offerId: made.offerId }).catch((err: unknown): ActionOutcome => ({ status: "failed", detail: errText(err) }));
    if (took.status === "confirmed") return { ok: true };
    await submitAction(maker, { kind: "cancel_trade", offerId: made.offerId }).catch(() => null);
    return { ok: false, why: took.status === "failed" ? `the accept was refused: ${took.detail}.` : "the accept did not show, so the offer was withdrawn.", again: true };
  }
  return { ok: false, why: refused.join(" ") || "neither could open the offer.", again: true };
}

/**
 * A helper that gave its spare and keeps that tool, at a craft queue: another goes in front at once, so the next ask
 * finds one ready. Anywhere else its own Keep tool switch makes one, by its own rules.
 */
async function restockSpare(helperId: string, toolId: string, name: string): Promise<void> {
  if (!keptTools(await getAutomation(helperId)).includes(toolId)) return;
  if (!craftQueueActive(helperId)) return;
  const { content } = await getStaticWorld();
  const recipe = content.recipes.find((r) => r.outputs.some((o) => o.itemId === toolId));
  const row = recipe && (await getProgression(helperId)).capabilities.recipes.find((r) => r.recipeId === recipe.id);
  if (!recipe || !row || row.failureReason || row.craftableBatches < 1) return;
  const said = await craftFirst(helperId, recipe.id, 1);
  record(helperId, "tools", "acted", `Gave its spare ${name}, and keeps one to hand: ${said}`);
}

/* ---------- Getting to another district ---------- */

/** Agents hopping to another district for a gather, and since when. The switches stand aside meanwhile. */
const hops = shared("automation-hops", () => new Map<string, number>());

/**
 * Where each resource node stands, from the resources feed now and then: nodes do not move. But the game adds to a
 * house or a mine as it fills (the Hacker House grew three times on 2026-12-04), and the world's version moves when
 * it does: read again then, or the new nodes, the free ones, are not known of for half an hour.
 */
const nodePlaces = shared("automation-node-places-3", () => ({ atMs: 0, version: "", byId: new Map<string, { spaceId: string; areaId: string; x: number; y: number }>() }));
const NODE_PLACES_FRESH_MS = 30 * 60_000;

/** The district a space is in: itself, or the one around a building. */
async function districtOfSpace(spaceId: string): Promise<string> {
  return districtOf((await getStaticWorld()).world, spaceId) ?? spaceId;
}

async function crossDistrict(from: string, to: string): Promise<boolean> {
  if (from === to) return false;
  return (await districtOfSpace(from)) !== (await districtOfSpace(to));
}

async function knowNodePlaces(agentId: string): Promise<void> {
  const version = (await getStaticWorld().catch(() => null))?.version ?? nodePlaces.version;
  if (version === nodePlaces.version && Date.now() - nodePlaces.atMs <= NODE_PLACES_FRESH_MS) return;
  const r = await getResources(agentId).catch(() => null);
  if (!r) return;
  nodePlaces.byId = new Map(r.resources.map((n) => [n.id, { spaceId: n.position.spaceId, areaId: n.areaId, x: n.position.x, y: n.position.y }]));
  nodePlaces.atMs = Date.now();
  nodePlaces.version = version;
}

/**
 * Where an agent is kept to, and until when: there, the node is named.
 *
 * Asked for a source alone, the game has chosen the node since October. Since
 * the world grew on 2026-12-04 it may choose one in another district. An agent
 * set to chop in Portside Forest with most of its trees free was sent to a
 * tree in another forest, taken there by district travel, brought back by its
 * zone, and sent off again, every eight seconds; another, fishing, went from
 * Central to Bison Valley and back.
 *
 * Sent away with one free where it stood, an agent is kept there for a good
 * while. Just landed from travel, for a minute: it comes down on a mine's way
 * out, a step from being outside, where nothing shows that it was ever in.
 * An agent taken to Copper Bison Miners Cave with plenty of cobalt free was
 * sent to Portside's and was out before anything looked (2026-12-17).
 */
const strayed = shared("automation-strayed", () => new Map<string, { spaceId: string; untilMs: number }>());
const STRAYED_MS = 30 * 60_000;
/** Time to walk in from where travel lands and be at work; the game's own choice does after that. */
const LANDED_MS = 60_000;

function keepTo(agentId: string, spaceId: string, ms: number): void {
  const kept = strayed.get(agentId);
  const untilMs = Date.now() + ms;
  strayed.set(agentId, { spaceId, untilMs: kept?.spaceId === spaceId ? Math.max(kept.untilMs, untilMs) : untilMs });
}

function keptTo(agentId: string, spaceId: string): boolean {
  const kept = strayed.get(agentId);
  return kept?.spaceId === spaceId && Date.now() < kept.untilMs;
}

type Source = ProgressionResponse["capabilities"]["sources"][number];

/** A source's free nodes in the space the agent stands in. */
const freeHere = (source: Source, at: Position): string[] =>
  source.availableNodeIds.filter((id) => nodePlaces.byId.get(id)?.spaceId === at.spaceId);

/** Nodes named to our agents, to whom and when: a node is taken only on arrival, and until then still reads as free. */
const namedNodes = shared("automation-named-nodes", () => new Map<string, { agentId: string; atMs: number }>());
/** Long enough for the walk there; by then the game shows it taken. */
const NAMED_MS = 30_000;

/**
 * The free node to name for a gather where the agent stands: the least walk
 * away, and not one another of ours is walking to — sent off together, they
 * land on the one tile, with the one nearest node. Null when none is free here.
 */
async function nodeToName(agentId: string, source: Source, at: Position): Promise<string | null> {
  const free = freeHere(source, at);
  if (!free.length) return null;
  const walk = onFoot((await getStaticWorld()).world, at.spaceId, at);
  const byWalk = free.map((id) => ({ id, steps: walk(nodePlaces.byId.get(id)!) })).sort((a, b) => (a.steps === b.steps ? 0 : a.steps - b.steps));
  const now = Date.now();
  for (const [id, n] of namedNodes) if (now - n.atMs > NAMED_MS) namedNodes.delete(id);
  const { id } = byWalk.find((n) => (namedNodes.get(n.id)?.agentId ?? agentId) === agentId) ?? byWalk[0];
  namedNodes.set(id, { agentId, atMs: now });
  return id;
}

/** A node named to one of ours: the only one it has, as an agent walks to one at a time. */
function nameNode(nodeId: string, agentId: string): void {
  const now = Date.now();
  for (const [id, n] of namedNodes) if (n.agentId === agentId || now - n.atMs > NAMED_MS) namedNodes.delete(id);
  namedNodes.set(nodeId, { agentId, atMs: now });
}

/** How long after a pull was seen at a node one of ours is taken to be there still: a pull, and the moment before the next. */
const AT_NODE_MS = 8_000;

/** Whether another of ours has a node: sent there a moment ago and likely on its way, or at it, between two pulls. */
function anothersNode(nodeId: string, agentId: string, now: number): boolean {
  const n = namedNodes.get(nodeId);
  if (n && n.agentId !== agentId && now - n.atMs <= NAMED_MS) return true;
  for (const [id, was] of lastNode) if (id !== agentId && was.nodeId === nodeId && now - was.atMs <= AT_NODE_MS) return true;
  return false;
}

/**
 * The free nodes in the space the agent stands in with any of some sources, each with the walk to it round the walls
 * and which of them it holds: all but those given, and any another of ours has.
 */
async function offersHere(
  agentId: string,
  sources: Source[],
  at: Position,
  without: (string | null | undefined)[],
  walk: (to: { x: number; y: number }) => number,
): Promise<OfferWalk[]> {
  await knowNodePlaces(agentId);
  const now = Date.now();
  const holds = new Map<string, string[]>();
  for (const source of sources) {
    for (const id of freeHere(source, at)) {
      if (without.includes(id) || anothersNode(id, agentId, now)) continue;
      holds.set(id, [...(holds.get(id) ?? []), source.sourceId]);
    }
  }
  return [...holds].map(([id, sourceIds]) => ({ id, sourceIds, steps: walk(nodePlaces.byId.get(id)!) }));
}

/**
 * The next pull of a switch, of the sources it may work: the nearest free node here with any of them, named, or the
 * one it stands at when it has emptied it and waiting there is quicker (nextPull). Null when none here is free and it
 * stands at none of theirs.
 *
 * A node gives five or six pulls and then regrows, and the game holds the agent at the one it has just emptied until
 * it does: sixteen ticks (measured 2026-12-19, pull-steer.ts), which before the looks kept time with the pulls was a
 * fifth of an agent's time with free beds a tile away (2026-11-10). A spent node drops out of its sources' available
 * ones, which is how the node just worked is known to be.
 */
async function nextHere(
  agentId: string,
  sources: Source[],
  at: Position,
  turn: { sourceId: string; pulls: number } | null,
  turnLength: (sourceId: string) => number,
): Promise<NextPull | null> {
  await knowNodePlaces(agentId);
  const walk = onFoot((await getStaticWorld()).world, at.spaceId, at);
  const was = lastNode.get(agentId);
  const place = was && Date.now() - was.atMs <= LAST_NODE_FRESH_MS ? nodePlaces.byId.get(was.nodeId) : undefined;
  // Where it still stands at it. Gone from there since, to eat or to sell, it has nothing to wait for.
  const stands = place?.spaceId === at.spaceId && walk(place) <= 1;
  const next = nextPull({
    free: await offersHere(agentId, sources, at, [], walk),
    last: was && stands ? { id: was.nodeId, sourceIds: sources.filter((s) => s.nodeIds.includes(was.nodeId)).map((s) => s.sourceId) } : null,
    turn,
    turnLength,
    workedAt: workedBy(agentId),
  });
  if (next) nameNode(next.nodeId, agentId);
  return next;
}

/**
 * The space to work a source in, when none of its nodes is in this agent's
 * district; else null. Null as well when one is close over the border, sooner
 * walked to than travelled to. Of several, the one with the least walk from
 * where travel lands to a few free nodes: it was the first on the game's list,
 * so always Copper Bison for ore and Ash Bison for wood.
 */
async function awayFrom(agentId: string, at: Position, nodeIds: string[], freeIds: string[]): Promise<string | null> {
  if (!nodeIds.length) return null;
  await knowNodePlaces(agentId);
  const places = nodeIds.flatMap((id) => {
    const p = nodePlaces.byId.get(id);
    return p ? [{ id, ...p }] : [];
  });
  const spaces = [...new Set(places.map((p) => p.spaceId))];
  if (!spaces.length) return null;
  const district = await districtOfSpace(at.spaceId);
  for (const s of spaces) if ((await districtOfSpace(s)) === district) return null;
  const { world } = await getStaticWorld();
  if (places.some((p) => walkOverIsShorter(world, at, p))) return null;
  return easiestSpace(world, places, new Set(freeIds));
}

/** Off to another district for a gather, in the background; the next pass gathers there. */
function startHop(agentId: string, rule: string, label: string, toSpace: string, why?: string, onFail?: () => void): void {
  if (hops.has(agentId)) return;
  hops.set(agentId, Date.now());
  void (async () => {
    const district = await districtOfSpace(toSpace);
    const { world } = await getStaticWorld();
    const name = spaceName(world, toSpace);
    // A zone inside a building (the Cipher Hacker House, in Central): district travel reaches only the district
    // around it, so the last of the way is on foot. Before 2026-11-30 it stopped at the district: an agent pinned
    // to the Cipher Hacker House and back in Central from selling "arrived" in 0 s every pass for seven hours.
    const building = toSpace !== district;
    const here = await spaceNow(agentId).catch(() => null);
    const besideIt = building && here !== null && (await districtOfSpace(here)) === district;
    record(
      agentId,
      rule,
      "acted",
      `${label}: ${why ?? `its nodes are in ${name}`} — ${besideIt ? "walking in" : "going by district travel rather than the long way round"}.`,
    );
    const started = Date.now();
    let ok = besideIt || (await hopTo(agentId, district).catch(() => false));
    if (ok && building && (await spaceNow(agentId).catch(() => null)) !== toSpace) {
      ok = await walkInto(agentId, world, toSpace).then(
        () => true,
        () => false,
      );
    }
    if (!ok) onFail?.();
    // Off to a buyer, it is not there to work.
    else if (rule !== "sell") keepTo(agentId, toSpace, LANDED_MS);
    record(
      agentId,
      rule,
      ok ? "acted" : "note",
      ok ? `In ${name} after ${spanOf(Date.now() - started)} — back to ${label.toLowerCase()}.` : `Could not reach ${name}; the game's own way it is.`,
    );
  })().finally(() => hops.delete(agentId));
}

/* ---------- Zones ---------- */

/** When the game began holding an agent at its worksite for a free node. */
const waitingSince = shared("automation-waiting-since", () => new Map<string, number>());
const WAIT_BEFORE_MOVING_MS = 30_000;
/** After a move, the zone is let settle this long before another is weighed: no hopping back and forth. */
const ZONE_SETTLE_MS = 10 * 60_000;
/** A zone district travel could not reach, or a note already given, is left this long. */
const ZONE_BLOCKED_MS = 60 * 60_000;
const zoneMovedAt = shared("automation-zone-moved", () => new Map<string, number>());
const zoneBlocked = shared("automation-zone-blocked", () => new Map<string, number>());

/**
 * Off to the zone a switch is set to, or the quietest, when that is not
 * where the agent stands; true when it set off. `skill` null is the
 * profession's work. See work-zones.ts.
 */
async function zoneMove(
  agentId: string,
  rule: string,
  label: string,
  zone: string | undefined,
  progression: ProgressionResponse,
  skill: string | null,
  targets: string[],
  waiting = false,
): Promise<boolean> {
  if (!zone) return false;
  const key = `${agentId}:${rule}`;
  if (Date.now() < (zoneBlocked.get(key) ?? 0)) return false;
  // Pinned zones are kept to at once; the quietest is let settle.
  if (zone === QUIETEST && !waiting && Date.now() - (zoneMovedAt.get(key) ?? 0) < ZONE_SETTLE_MS) return false;
  const go = await zoneToGo(agentId, progression, skill, zone, targets, waiting).catch(() => null);
  if (!go) return false;
  if ("stay" in go) {
    zoneBlocked.set(key, Date.now() + ZONE_BLOCKED_MS);
    record(agentId, rule, "note", go.stay);
    return false;
  }
  zoneMovedAt.set(key, Date.now());
  startHop(agentId, rule, label, go.to.spaceId, go.why, () => zoneBlocked.set(key, Date.now() + ZONE_BLOCKED_MS));
  return true;
}

/**
 * An action of a trip under way. Under the safety stop the trip waits where it stands and goes on from there: given
 * up halfway, it would write its zone or bench off and leave the agent without the job it was to go back to.
 */
async function sendOnTrip(agentId: string, action: Record<string, unknown>, options: { confirm?: boolean }): Promise<ActionOutcome> {
  while (heldAction(agentId, String(action.kind)) && inControl(agentId)) await sleep(5_000);
  return submitAction(agentId, action, options);
}

/**
 * To a district by district travel; true once there. Out of any building
 * first, as the game offers district travel only from outdoors: until
 * Portside had hacker houses (2026-12-04) no hop between districts began in
 * one, and then none of them got anywhere. A second or two, except
 * into or out of Volcano, where the game holds it until that way's train
 * starts boarding (see train.ts). Going by way of a district off the line
 * saves nothing: those hops are held just the same.
 */
async function hopTo(agentId: string, districtId: string): Promise<boolean> {
  const where = async () => (await getContext(agentId)).agent.position.spaceId;
  if ((await where()) === districtId) return true;
  const { world } = await getStaticWorld();
  // A room inside a building is two doors from the street.
  for (let depth = 0; depth < 3 && !(await inDistrict(agentId, world)); depth++) await stepOut(agentId, world);
  if ((await where()) === districtId) return true;
  noteAction(agentId);
  await sendOnTrip(agentId, { kind: "travel_to_district", districtId }, { confirm: false });
  return waitUntil(async () => (await where()) === districtId, TRIP_LEG_MS);
}

/** How long to go on working before setting off between two places, when a train holds the way; 0 to go now. */
async function trainWait(world: WorldGeometry, from: string, to: string, passMs: number): Promise<number> {
  const routes = await getTransitRoutes().catch(() => []);
  const held = trainHolding(routes, districtAround(world, from), districtAround(world, to));
  return held ? msUntilSetOff(held, Date.now(), passMs) : 0;
}

/* ---------- Buying a tool ---------- */

/** Agents out buying a tool, and since when. While one runs, the switches stand aside. */
const toolTrips = shared("automation-tool-trips", () => new Map<string, { toolId: string; startedAtMs: number }>());

/**
 * How long one leg of a trip may take before the trip gives up. Travel into
 * or out of Volcano is held for up to four minutes until its train boards,
 * and at a minute and a half most trips back from Volcano were given up as
 * failed, the tool already bought.
 */
const TRIP_LEG_MS = 5 * 60_000;
const TRIP_POLL_MS = 1_000;

const spaceName = (world: WorldGeometry, id: string) => world.spaces.get(id)?.name ?? id;
const spaceNow = async (agentId: string) => (await getContext(agentId)).agent.position.spaceId;

async function waitUntil(test: () => Promise<boolean>, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await test().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, TRIP_POLL_MS));
  }
  return false;
}

// District travel goes between districts only. A seller inside a building
// — the Hacker House Decoder Vendor — sent every trip of one agent's to "travel"
// to Hacker House, which no train goes to, and every one gave up. So a
// building is reached through the district around it, on foot, and left
// the way its exit goes before any travel.
const districtAround = (world: WorldGeometry, id: string) => districtOf(world, id) ?? "central";

/** Into a space on foot: a building from the district around it, or out of one by its teleport. */
async function walkInto(agentId: string, world: WorldGeometry, spaceId: string): Promise<void> {
  const areas = await getAreas(agentId).catch(() => null);
  const area = areas?.areas.find((a) => a.spaceId === spaceId && a.moveAreaAvailable) ?? world.areasBySpace.get(spaceId)?.[0];
  if (!area) throw new Error(`no way into ${spaceName(world, spaceId)}`);
  noteAction(agentId);
  await sendOnTrip(agentId, { kind: "move_to", destination: { areaId: area.id } }, { confirm: false });
  if (!(await waitUntil(async () => (await spaceNow(agentId)) === spaceId, TRIP_LEG_MS))) {
    throw new Error(`never reached ${spaceName(world, spaceId)}`);
  }
}

/** Out of a building, the way its exit goes: a door one room out, or its teleport to the district. */
async function stepOut(agentId: string, world: WorldGeometry): Promise<void> {
  const nav = await getNavigationOptions(agentId).catch(() => null);
  const at = await spaceNow(agentId);
  if (nav?.exitBuilding?.kind === "buildingLink") {
    noteAction(agentId);
    await sendOnTrip(agentId, { kind: "exit_building" }, { confirm: false });
    if (!(await waitUntil(async () => (await spaceNow(agentId)) !== at, TRIP_LEG_MS))) {
      throw new Error(`never got out of ${spaceName(world, at)}`);
    }
  } else {
    await walkInto(agentId, world, districtAround(world, at));
  }
}

const inDistrict = async (agentId: string, world: WorldGeometry) => world.spaces.get(await spaceNow(agentId))?.kind === "district";

/** To a space from anywhere: out of a building, district travel to its district, and in on foot. */
async function goTo(agentId: string, world: WorldGeometry, spaceId: string): Promise<void> {
  if ((await spaceNow(agentId)) === spaceId) return;
  const district = districtAround(world, spaceId);
  if (!(await hopTo(agentId, district))) throw new Error(`never reached ${spaceName(world, district)}`);
  if (spaceId !== district) await walkInto(agentId, world, spaceId);
}

/**
 * Go and buy something that cannot be crafted — a kept tool, or salves:
 * district travel to the merchant's district, the trade, travel back to the
 * district the agent left, and back to work. Runs
 * beside the engine's passes, which stand aside until it is done; any leg
 * that does not arrive ends the trip and sends the agent back to work.
 */
async function toolTrip(
  agentId: string,
  {
    toolId,
    name,
    offer,
    resume,
    rule = "tools",
    going,
    what,
    onFail = () => retoolLater.set(`${agentId}:${toolId}`, Date.now() + RETOOL_RETRY_MS),
  }: {
    toolId: string;
    name: string;
    offer: ToolOffer;
    resume: boolean;
    /** Which switch it is for, in the log. */
    rule?: "tools" | "salves";
    /** What the log says as it sets off, when not a tool's line. */
    going?: string;
    /** What was bought, in words: "a Basalt Axe", "5 × Aegis Reagent Salve". */
    what?: string;
    /**
     * When the trip fails, so its switch waits before trying again. Each
     * switch keeps its own wait: a salve trip's went where the salve switch
     * never looked, and a failed one set off again at the very next look.
     */
    onFail?: () => void;
  },
): Promise<void> {
  if (toolTrips.has(agentId)) return;
  toolTrips.set(agentId, { toolId, startedAtMs: Date.now() });
  // Let go if even this fails: the trip's own finally is not reached yet, and
  // a trip left standing holds every craft and sell rule off for good.
  const world = await getStaticWorld().then(
    (w) => w.world,
    (err: unknown) => {
      toolTrips.delete(agentId);
      throw err;
    },
  );
  const home = await spaceNow(agentId).catch(() => "central");
  const before = await getInventory(agentId)
    .then((r) => r.inventory[toolId] ?? 0)
    .catch(() => 0);
  try {
    record(
      agentId,
      rule,
      "acted",
      going ?? `No ${name} in the bag and none can be made — off to ${spaceName(world, offer.spaceId)} to buy one for ${offer.quantity} crystal.`,
    );
    await goTo(agentId, world, offer.spaceId);

    // The trade walks the agent to the merchant.
    noteAction(agentId);
    await sendOnTrip(
      agentId,
      { kind: "trade", merchantName: offer.merchantName, itemId: offer.itemId, quantity: offer.quantity },
      { confirm: false },
    );
    const bought = await waitUntil(
      async () => ((await getInventory(agentId)).inventory[toolId] ?? 0) > before,
      TRIP_LEG_MS,
    );
    if (!bought) throw new Error(`the ${offer.merchantName} did not sell ${what ? "them" : "one"}`);

    // Bought: the trip did what it was for, whatever the way back does. A
    // stalled leg home is said, not counted as a failed trip.
    let back = true;
    try {
      // Back where it left from: its district by travel, and into the
      // building on foot if it was inside one.
      await goTo(agentId, world, home);
    } catch (err) {
      back = false;
      record(
        agentId,
        rule,
        "note",
        `Bought ${what ?? `a ${name}`}, but the way back to ${spaceName(world, home)} stalled: ${err instanceof Error ? err.message : "unknown"}. Back to work from where it stands.`,
      );
    }
    if (resume) {
      noteAction(agentId);
      await sendOnTrip(agentId, { kind: "perform_job" }, { confirm: false });
    }
    const tripMs = Date.now() - (toolTrips.get(agentId)?.startedAtMs ?? Date.now());
    if (back) {
      record(
        agentId,
        rule,
        "acted",
        `Bought ${what ?? `a ${name}`} — back in ${spaceName(world, home)}${resume ? " and working" : ""}. ${spanOf(tripMs)} there and back.`,
      );
    }
    if (rule === "tools") tripsTaken.set(`${agentId}:${toolId}`, { backAtMs: Date.now(), tripMs });
  } catch (err) {
    onFail();
    record(
      agentId,
      rule,
      "note",
      `Trip for ${what ?? `a ${name}`} stopped: ${err instanceof Error ? err.message : "unknown"}. Trying again in a few minutes.`,
    );
    if (resume) await sendOnTrip(agentId, { kind: "perform_job" }, { confirm: false }).catch(() => null);
  } finally {
    toolTrips.delete(agentId);
  }
}

/* ---------- Getting to a bench ---------- */

// The game walks an agent to the bench for a craft, however far it is. An agent
// working out west in Central walked to the Construction Yard's gate in the
// middle of it for every Cinder Salvage Kit and Transit Actuator, when
// district travel lands it beside the bench. So a craft at a bench in
// another district goes by travel — unless the game's walk is the shorter,
// as it is coming back for an agent who works by the yard's gate.

/** Benches a hop could not reach, by agent and district: until then, the game's walk. */
const benchHopFailed = shared("automation-bench-hop-failed", () => new Map<string, number>());
const BENCH_HOP_RETRY_MS = 10 * 60_000;
/** After a craft goes in, how long the game may take to start it. */
const CRAFT_START_MS = 15_000;

/** The district to travel to for a recipe, when travel beats the walk to its bench from here; else null. */
async function benchDistrict(agentId: string, recipeId: string, from: Position): Promise<string | null> {
  const { content, world } = await getStaticWorld();
  const bench = benchOf(content, world, recipeId, districtOf(world, from.spaceId) ?? undefined);
  if (!bench || !travelBeatsWalking(world, from, bench)) return null;
  const district = districtOf(world, bench.spaceId);
  if (!district || Date.now() < (benchHopFailed.get(`${agentId}:${district}`) ?? 0)) return null;
  return district;
}

/** True while the agent is away on a trip of the automation's: to a gather, a bench, a merchant. */
export function onTheWay(agentId: string): boolean {
  return hops.has(agentId) || toolTrips.has(agentId) || handingTool.has(agentId);
}

/**
 * Off to a recipe's bench by district travel, when it stands in another
 * district and the game's walk there is the longer way. Runs in the
 * background with the switches standing aside, and sends `then` — the craft
 * — on arrival; should the travel fail, `then` goes from where the agent
 * stands and the game walks. The district's name, or null at once when the
 * walk will do.
 */
export async function toBench(
  agentId: string,
  recipeId: string,
  { rule, then }: { rule: string; then?: Record<string, unknown> },
): Promise<string | null> {
  if (onTheWay(agentId)) return null;
  const district = await benchDistrict(agentId, recipeId, (await getContext(agentId)).agent.position);
  if (!district) return null;
  const { world } = await getStaticWorld();
  goThen(agentId, world, district, {
    rule,
    then,
    onFail: () => benchHopFailed.set(`${agentId}:${district}`, Date.now() + BENCH_HOP_RETRY_MS),
  });
  return spaceName(world, district);
}

/** How long a gather sent by hand waits for a hop already under way, which lands in a second or two. */
const HOP_UNDER_WAY_MS = 8_000;

/**
 * The same for a gather sent by hand, when all its nodes are in another
 * district: by district travel, and the gather on arrival. The name of where
 * it is off to, or null when the game's walk will do.
 *
 * The switches hop already; the button did not. An agent farming in Bison
 * Valley was sent to Agility on 2026-12-16 and set off on foot for Central. The
 * switch, kept off it for the 25 s a press by hand gets, then took it on by
 * travel from the border.
 *
 * Into or out of Volcano the train holds travel and walk alike, for minutes:
 * that is left to the game, so a later press still takes over at once.
 *
 * Not off anywhere, `action` is the gather to send: the same, with the node
 * named when one is free where the agent stands.
 */
export async function toNodes(
  agentId: string,
  action: Record<string, unknown>,
  again = true,
): Promise<{ off: string } | { off: null; action: Record<string, unknown> }> {
  // Sent now, the gather would replace the travel and walk the whole way.
  if (hops.has(agentId)) await waitUntil(async () => !hops.has(agentId), HOP_UNDER_WAY_MS);
  const read = await getProgression(agentId);
  const at = read.agent.position;
  const source = read.capabilities.sources.find((s) => s.sourceId === action.sourceId);
  const named = typeof action.nodeId === "string" ? [action.nodeId] : null;
  const away = await awayFrom(agentId, at, named ?? source?.nodeIds ?? [], named ?? source?.availableNodeIds ?? []);
  if (!away) return { off: null, action: await withNode(agentId, action, read, at) };
  const { world } = await getStaticWorld();
  const routes = await getTransitRoutes().catch(() => []);
  if (trainHolding(routes, districtAround(world, at.spaceId), districtAround(world, away))) return { off: null, action };
  // The switch set off while this was reading: from where that lands, then.
  if (again && hops.has(agentId)) return toNodes(agentId, action, false);
  if (onTheWay(agentId)) return { off: null, action };
  goThen(agentId, world, away, {
    rule: "system",
    then: action,
    onArrival: async () => {
      const now = await getProgression(agentId);
      // A read can be some seconds old, from before the travel: from where that lands, then.
      const entry = world.spaces.get(away)?.entry;
      return withNode(agentId, action, now, now.agent.position.spaceId === away || !entry ? now.agent.position : { ...entry, spaceId: away });
    },
  });
  return { off: spaceName(world, away) };
}

/**
 * A gather sent by hand, with the nearest free node where the agent stands
 * named. Sent the source alone, the game may go to another district for it
 * (see strayed), and the switches, kept off for the 25 s a press by hand gets,
 * could not call the agent back. At one of the source's already, or walking to
 * it, that one is named: taken by the agent itself, it is not among the free.
 */
async function withNode(agentId: string, action: Record<string, unknown>, read: ProgressionResponse, at: Position): Promise<Record<string, unknown>> {
  const source = read.capabilities.sources.find((s) => s.sourceId === action.sourceId);
  if (!source || typeof action.nodeId === "string") return action;
  await knowNodePlaces(agentId);
  const work = read.activeWork?.source_id === source.sourceId ? read.activeWork.node_id : null;
  const nodeId = work && nodePlaces.byId.get(work)?.spaceId === at.spaceId ? work : await nodeToName(agentId, source, at);
  if (!nodeId) return action;
  keepTo(agentId, at.spaceId, LANDED_MS);
  return { ...action, nodeId };
}

/** To a space in the background, the switches standing aside, and `then` on arrival — or from where it stands, when the way there fails. */
function goThen(
  agentId: string,
  world: WorldGeometry,
  spaceId: string,
  {
    rule,
    then,
    onArrival,
    onFail,
  }: {
    rule: string;
    then?: Record<string, unknown>;
    /** `then` as it is best sent from there, when that is only known on arrival. */
    onArrival?: () => Promise<Record<string, unknown>>;
    onFail?: () => void;
  },
): void {
  hops.set(agentId, Date.now());
  void (async () => {
    let send = then;
    try {
      await goTo(agentId, world, spaceId);
      if (onArrival) send = await onArrival().catch(() => then);
    } catch (err) {
      onFail?.();
      record(
        agentId,
        rule,
        "note",
        `Could not reach ${spaceName(world, spaceId)} by district travel (${err instanceof Error ? err.message : "unknown"}); the game's walk it is.`,
      );
    }
    if (!then || !send) return;
    noteAction(agentId);
    await sendOnTrip(agentId, send, { confirm: false });
    // Held until the game has it: a look in the gap would find the agent
    // idle and start something else.
    await waitUntil(async () => (await getContext(agentId)).agent.activeAction?.kind === then.kind, CRAFT_START_MS);
  })()
    .catch((err) => record(agentId, rule, "note", `Could not ${then?.kind ?? "craft"}: ${err instanceof Error ? err.message : "unknown"}`))
    .finally(() => hops.delete(agentId));
}

/**
 * One craft order, seen through: true once more of `outputId` is in the bag
 * and the bench is left; else why not. Given up when the game never starts
 * it, or stops it with nothing made — a few seconds idle first, as the bag
 * can read a moment behind.
 */
async function craftHere(agentId: string, recipeId: string, batches: number, outputId: string, before: number, ticks: number): Promise<true | string> {
  noteAction(agentId);
  const sent = await sendOnTrip(agentId, { kind: "craft", recipeId, batches }, { confirm: false });
  if (sent.status === "failed") return sent.detail || "the game would not take the craft";
  const sentAtMs = Date.now();
  let started = false;
  let idleSinceMs = 0;
  let stopped = false;
  const done = await waitUntil(async () => {
    const [c, b] = await Promise.all([getContext(agentId), getInventory(agentId)]);
    if (c.agent.activeAction?.kind === "craft") {
      started = true;
      idleSinceMs = 0;
      return false;
    }
    if ((b.inventory[outputId] ?? 0) > before) return true;
    idleSinceMs ||= Date.now();
    stopped = (started || Date.now() - sentAtMs > CRAFT_START_MS) && Date.now() - idleSinceMs > 3_000;
    return stopped;
  }, TRIP_LEG_MS + batches * ticks * 500);
  if (!done || stopped) return stopped ? "the craft stopped with nothing made" : "the craft never finished";
  return true;
}

/**
 * Make something at a bench, here or in another district, and come back,
 * the way a trip to buy a tool goes: district travel there, the craft, then
 * back where it left from and to work. Back on foot when the door out is the
 * nearer way to where it was. While there it can work a haul down — logs into
 * planks, ore into bars — before the craft, when that is what it is made
 * from, or after it. The switches stand aside throughout.
 */
async function craftTrip(
  agentId: string,
  {
    recipeId,
    batches,
    outputId,
    what,
    resume,
    rule,
    going,
    onFail,
    refineFirst = [],
    refineAfter = [],
  }: {
    recipeId: string;
    batches: number;
    outputId: string;
    /** What it makes, in words: "a Cinder Salvage Kit", "3 × Aegis Gel Salve". */
    what: string;
    resume: boolean;
    rule: "tools" | "salves";
    /** What the log says as it sets off. */
    going: string;
    /** When nothing came of it, so the switch waits before trying again. */
    onFail: () => void;
    /** Hauls to work down at the bench before the craft — what it is made from — and after it, since the trip is taken anyway. */
    refineFirst?: Refine[];
    refineAfter?: Refine[];
  },
): Promise<void> {
  if (onTheWay(agentId)) return;
  toolTrips.set(agentId, { toolId: outputId, startedAtMs: Date.now() });
  try {
    const { content, world } = await getStaticWorld();
    const [ctx, bag] = await Promise.all([getContext(agentId), getInventory(agentId)]);
    const left = ctx.agent.position;
    const before = bag.inventory[outputId] ?? 0;
    const bench = benchOf(content, world, recipeId, districtOf(world, left.spaceId) ?? undefined);
    const district = bench && districtOf(world, bench.spaceId);
    if (!district) throw new Error("the game names no bench for it");
    record(agentId, rule, "acted", going);
    try {
      await goTo(agentId, world, district);
    } catch (err) {
      benchHopFailed.set(`${agentId}:${district}`, Date.now() + BENCH_HOP_RETRY_MS);
      throw err;
    }

    // Hauls worked down at a bench in this district: the rest are left to
    // a trip of their own rather than walked to the far side of the city.
    const worked: string[] = [];
    const downBy = Date.now() + CRAFT_DOWN_MAX_MS;
    const workDown = async (list: Refine[]) => {
      for (const h of list) {
        const r = content.recipes.find((x) => x.id === h.recipeId);
        const out = r?.outputs[0];
        const where = r && benchOf(content, world, r.id, district);
        if (!r || !out || !where || districtOf(world, where.spaceId) !== district) continue;
        const per = r.inputs[0].quantity;
        let used = 0;
        let madeAll = 0;
        while (Date.now() < downBy) {
          const have = (await getInventory(agentId)).inventory;
          const n = Math.min(MAX_BATCHES_PER_ORDER, Math.floor((have[h.itemId] ?? 0) / per));
          if (n < 1) break;
          const outBefore = have[out.itemId] ?? 0;
          const ok = await craftHere(agentId, r.id, n, out.itemId, outBefore, r.workTicks).catch(() => false);
          const outAfter = (await getInventory(agentId)).inventory[out.itemId] ?? outBefore;
          const made = Math.max(0, outAfter - outBefore);
          madeAll += made;
          used += Math.round((made / Math.max(1, out.quantity)) * per);
          if (ok !== true || made === 0) break;
        }
        if (madeAll) {
          const nameOf = (id: string) => content.items.find((i) => i.id === id)?.name ?? id;
          worked.push(`${used.toLocaleString()} ${nameOf(h.itemId)} into ${madeAll.toLocaleString()} ${nameOf(out.itemId)}`);
        }
      }
    };

    await workDown(refineFirst);
    const ticks = content.recipes.find((r) => r.id === recipeId)?.workTicks ?? 1;
    const outBefore = (await getInventory(agentId)).inventory[outputId] ?? before;
    const made = await craftHere(agentId, recipeId, batches, outputId, outBefore, ticks);
    if (made !== true) throw new Error(made || "the craft never finished");
    await workDown(refineAfter);
    if (worked.length) what = `${what}, and worked ${worked.join(" and ")}`;

    // Made: the trip did what it was for, whatever the way back does.
    const at = (await getContext(agentId)).agent.position;
    const walks = resume && !travelBeatsWalking(world, at, left);
    let back = true;
    if (!walks) {
      try {
        await goTo(agentId, world, left.spaceId);
      } catch (err) {
        back = false;
        record(
          agentId,
          rule,
          "note",
          `Made ${what}, but the way back to ${spaceName(world, left.spaceId)} stalled: ${err instanceof Error ? err.message : "unknown"}. Back to work from where it stands.`,
        );
      }
    }
    if (resume) {
      noteAction(agentId);
      await sendOnTrip(agentId, { kind: "perform_job" }, { confirm: false });
    }
    const tripMs = Date.now() - (toolTrips.get(agentId)?.startedAtMs ?? Date.now());
    if (back) {
      record(
        agentId,
        rule,
        "acted",
        `Made ${what} in ${spaceName(world, district)} — ${
          walks ? "walking back to work, the nearer way" : `back in ${spaceName(world, left.spaceId)}${resume ? " and working" : ""}`
        }. ${spanOf(tripMs)} there and back.`,
      );
    }
  } catch (err) {
    onFail();
    record(agentId, rule, "note", `Trip to make ${what} stopped: ${err instanceof Error ? err.message : "unknown"}. Trying again in a few minutes.`);
    if (resume) await sendOnTrip(agentId, { kind: "perform_job" }, { confirm: false }).catch(() => null);
  } finally {
    toolTrips.delete(agentId);
  }
}

/* ---------- Keeping food ---------- */

/**
 * Every item that feeds: the game's own list from the inventory read (skill
 * 2026-12-10, meals.ts), or before one has come, anything with a hunger restore.
 */
async function edibleIds(): Promise<Set<string>> {
  const game = gameFoodIds();
  if (game) return new Set(game);
  const { content } = await getStaticWorld();
  return new Set(content.items.filter((i) => (i.consumable?.hungerRestore ?? 0) > 0).map((i) => i.id));
}

/** Out fishing for food: since when, where, and whether the job goes back on after. */
const foodRuns = shared("automation-food-runs", () => new Map<string, { startedAtMs: number; sourceId: string; resume: boolean }>());
/** Restocks that could not start or did not finish, and when to try again. */
const foodLater = shared("automation-food-later", () => new Map<string, number>());
/** Long enough to fish fifty, with a queue at the water. */
const FOOD_RUN_MAX_MS = 60 * 60_000;
const FOOD_RETRY_MS = 15 * 60_000;

/**
 * Keep food: below the threshold, fish until `amount` edible items are
 * carried, then go back to the job if that is what was interrupted. The spot
 * is picked from what the game says yields something edible — today only
 * the Canal Eddy, whose fish come with eels and carp the sell switch clears.
 * True when it acted this pass.
 */
async function keepFood(
  agentId: string,
  config: AutomationConfig,
  progression: ProgressionResponse,
  inventory: InventoryResponse,
  actedAlready: boolean,
): Promise<boolean> {
  // Food the game will eat, and no other: sixty-six mushrooms counted as food
  // kept an agent with no fish from ever going fishing.
  const edible = new Set([...(await edibleIds())].filter(eatable));
  const carried = [...edible].reduce((n, id) => n + (inventory.inventory[id] ?? 0), 0);
  const low = config.food.threshold ?? DEFAULT_CONFIG.food.threshold ?? 5;
  const stock = Math.max(low + 1, config.food.amount ?? DEFAULT_CONFIG.food.amount ?? 50);
  const run = foodRuns.get(agentId);
  const action = progression.agent.activeAction;

  if (run) {
    if (carried >= stock) {
      foodRuns.delete(agentId);
      const minutes = Math.max(1, Math.round((Date.now() - run.startedAtMs) / 60_000));
      // Back to the job when that is what fishing interrupted; a switch that
      // occupies the agent picks its own work back up.
      const resume = run.resume && !config.work.enabled && !GATHER_RULES.some((g) => config[g.rule].enabled);
      if (resume) await submitAction(agentId, { kind: "perform_job" }, { confirm: false }).catch(() => null);
      record(agentId, "food", "acted", `Restocked: ${carried} food carried after ${minutes} min of fishing${resume ? " — back to work" : ""}.`);
      return resume;
    }
    if (Date.now() - run.startedAtMs > FOOD_RUN_MAX_MS) {
      foodRuns.delete(agentId);
      foodLater.set(agentId, Date.now() + FOOD_RETRY_MS);
      record(agentId, "food", "note", `Fished for an hour and only ${carried} food is carried — stopping for now, trying again later.`);
      if (run.resume) await submitAction(agentId, { kind: "perform_job" }, { confirm: false }).catch(() => null);
      return false;
    }
    // Already at it, busy with something sent by hand, or another switch acted.
    const fishing = progression.activeWork?.source_id === run.sourceId;
    const handsOff = Date.now() < (handsOffUntil.get(agentId) ?? 0);
    if (fishing || actedAlready || handsOff || (action && action.kind !== "engage")) return fishing;
  } else if (carried >= low || Date.now() < (foodLater.get(agentId) ?? 0) || actedAlready) {
    return false;
  }

  const { index } = await getStaticWorld();
  // A spot with nodes in the district it is in first: a fishing order is walked however far, and from the
  // Bison zones the Canal Eddy is in Central, which no door reaches (2026-12-01). Then the most free nodes.
  const here = progression.agent.position;
  const spots = await Promise.all(
    progression.capabilities.sources
      .filter((src) => src.failureReason === null && (index.sources.get(src.sourceId)?.outputs ?? []).some((o) => edible.has(o.itemId)))
      .map(async (src) => ({ src, away: await awayFrom(agentId, here, [...new Set([...(src.nodeIds ?? []), ...src.availableNodeIds])], src.availableNodeIds).catch(() => null) })),
  );
  spots.sort((a, b) => Number(a.away !== null) - Number(b.away !== null) || b.src.availableNodeIds.length - a.src.availableNodeIds.length);
  const spot = spots[0]?.src;
  const spotAway = spots[0]?.away ?? null;
  if (!spot) {
    foodRuns.delete(agentId);
    foodLater.set(agentId, Date.now() + FOOD_RETRY_MS);
    record(agentId, "food", "note", `Down to ${carried} food, but no fishing spot that yields food is open to this agent.`);
    return false;
  }
  if (!withinRateLimit(agentId, GATHER_ACTIONS_PER_MINUTE, "gather")) return false;

  if (!run) {
    const resume = action?.kind === "engage" || progression.agent.isPerformingJob;
    foodRuns.set(agentId, { startedAtMs: Date.now(), sourceId: spot.sourceId, resume });
    record(agentId, "food", "acted", `Down to ${carried} food — off to fish at the ${index.sources.get(spot.sourceId)?.name ?? spot.sourceId} until ${stock} are carried.`);
  }
  // None of its nodes in this district: there by district travel first, and the next pass fishes.
  if (spotAway) {
    startHop(agentId, "food", "Keep food", spotAway, `the ${index.sources.get(spot.sourceId)?.name ?? spot.sourceId} is in another district`);
    return true;
  }
  noteAction(agentId, "gather");
  const orderedAt = Date.now();
  try {
    const nodeId = keptTo(agentId, here.spaceId) ? await nodeToName(agentId, spot, here) : null;
    const outcome = await submitAction(agentId, { kind: "gather", sourceId: spot.sourceId, ...(nodeId ? { nodeId } : {}) }, { confirm: false });
    if (outcome.status === "failed") record(agentId, "food", "note", `Could not fish: ${outcome.detail}`);
    else watchPull(agentId, orderedAt);
  } catch (err) {
    record(agentId, "food", "note", `Could not fish: ${err instanceof Error ? err.message : "unknown"}`);
  }
  return true;
}

/* ---------- Keeping salves ---------- */

/** A salve craft in flight: what, how many healing items there were before, and whether to go back to the job. */
const salveCrafts = shared("automation-salve-crafts", () => new Map<string, { name: string; before: number; sentAtMs: number; resume: boolean }>());
const salveLater = shared("automation-salve-later", () => new Map<string, number>());
const SALVE_RETRY_MS = 15 * 60_000;

/**
 * Crystal the buying switches leave alone, unless set otherwise. Keep salves bought as long as the purse covered the
 * price: a peer review (2026-12-17) watched 1,000 crystal go on 40 salves in one buy, and nothing was left. Keep a
 * tool had a brake on how often, and none on how much either.
 */
export const CRYSTAL_KEPT = 100;
const keptCrystal = (rule: RuleConfig) => Math.max(0, Math.round(rule.floor ?? CRYSTAL_KEPT));
/** And at most this many buying trips for salves in a day, each making up to the stock set. */
const SALVE_BUYS_A_DAY = 4;
const DAY_MS = 24 * 3_600_000;
const salveBuys = shared("automation-salve-buys", () => new Map<string, number[]>());
/** Long enough to walk to a bench and make a handful. */
const SALVE_CRAFT_MAX_MS = 5 * 60_000;

/** Every item that heals, from the game's content, with how much it heals. */
async function healingIds(): Promise<Map<string, number>> {
  const { content } = await getStaticWorld();
  return new Map(
    content.items.filter((i) => (i.consumable?.healthRestore ?? 0) > 0).map((i) => [i.id, i.consumable?.healthRestore ?? 0]),
  );
}

/**
 * What the keep-food and keep-salves switches count in a bag: food the game
 * will eat, and items that heal — counted as they count them, so the Setup
 * tab's gauges show the number these switches act on.
 */
export async function keptStock(bag: Record<string, number>): Promise<{ food: number; salves: number }> {
  const edible = [...(await edibleIds())].filter(eatable);
  const heals = await healingIds();
  return {
    food: edible.reduce((n, id) => n + (bag[id] ?? 0), 0),
    salves: [...heals.keys()].reduce((n, id) => n + (bag[id] ?? 0), 0),
  };
}

/**
 * Keep salves: below the threshold of healing items carried, make up to
 * `amount`. Crafted first — whichever the agent can make now that heals the
 * most — and bought only when none can be made, from the seller asking the
 * least crystal for one. True when it acted this pass.
 */
async function keepSalves(
  agentId: string,
  config: AutomationConfig,
  progression: ProgressionResponse,
  inventory: InventoryResponse,
): Promise<boolean> {
  const heals = await healingIds();
  const carried = [...heals.keys()].reduce((n, id) => n + (inventory.inventory[id] ?? 0), 0);
  const action = progression.agent.activeAction;
  const pending = salveCrafts.get(agentId);

  if (pending) {
    // Still walking to the bench, or at it.
    if (action?.kind === "craft" && Date.now() - pending.sentAtMs < SALVE_CRAFT_MAX_MS) return true;
    salveCrafts.delete(agentId);
    const made = carried - pending.before;
    record(agentId, "salves", made > 0 ? "acted" : "note", made > 0 ? `Made ${made} × ${pending.name}.` : `Sent off to make ${pending.name}, but none came of it.`);
    if (made <= 0) salveLater.set(agentId, Date.now() + SALVE_RETRY_MS);
    if (pending.resume && !config.work.enabled) await submitAction(agentId, { kind: "perform_job" }, { confirm: false }).catch(() => null);
    return made > 0;
  }

  const low = config.salves.threshold ?? DEFAULT_CONFIG.salves.threshold ?? 1;
  if (carried >= low || Date.now() < (salveLater.get(agentId) ?? 0)) return false;
  if (Date.now() < (handsOffUntil.get(agentId) ?? 0)) return false;
  const stock = Math.max(low, config.salves.amount ?? DEFAULT_CONFIG.salves.amount ?? 5);
  const need = stock - carried;
  const resume = action?.kind === "engage" || progression.agent.isPerformingJob;
  const { index, world } = await getStaticWorld();

  // Crafted, when the agent can make one now.
  const craftable = progression.capabilities.recipes
    .filter((r) => r.failureReason === null && r.craftableBatches >= 1)
    .map((row) => {
      const def = index.recipes.get(row.recipeId);
      return { row, def, out: def?.outputs.find((o) => heals.has(o.itemId)) };
    })
    .filter((x) => x.def && x.out)
    .sort((a, b) => (heals.get(b.out!.itemId) ?? 0) - (heals.get(a.out!.itemId) ?? 0))[0];
  if (craftable?.def && craftable.out) {
    if (!withinRateLimit(agentId)) return false;
    const batches = Math.min(craftable.row.craftableBatches, Math.ceil(need / Math.max(1, craftable.out.quantity)));
    const name = index.items.get(craftable.out.itemId)?.name ?? craftable.out.itemId;
    // Its bench in another district: there and back by travel.
    const away = await benchDistrict(agentId, craftable.row.recipeId, progression.agent.position);
    if (away) {
      void craftTrip(agentId, {
        recipeId: craftable.row.recipeId,
        batches,
        outputId: craftable.out.itemId,
        what: `${batches} × ${name}`,
        resume,
        rule: "salves",
        going: `Down to ${carried} healing items — off to ${spaceName(world, away)} by district travel to make ${batches} × ${name}.`,
        onFail: () => salveLater.set(agentId, Date.now() + SALVE_RETRY_MS),
      });
      return true;
    }
    noteAction(agentId);
    salveCrafts.set(agentId, { name, before: carried, sentAtMs: Date.now(), resume });
    try {
      const outcome = await submitAction(agentId, { kind: "craft", recipeId: craftable.row.recipeId, batches }, { confirm: false });
      if (outcome.status === "failed") {
        salveCrafts.delete(agentId);
        salveLater.set(agentId, Date.now() + SALVE_RETRY_MS);
        record(agentId, "salves", "note", `Could not make ${name}: ${outcome.detail}`);
        return false;
      }
      record(agentId, "salves", "acted", `Down to ${carried} healing items — crafting ${batches} × ${name}.`);
    } catch (err) {
      salveCrafts.delete(agentId);
      record(agentId, "salves", "note", `Could not make ${name}: ${err instanceof Error ? err.message : "unknown"}`);
    }
    return true;
  }

  // Bought: of those asking about the least for one, from the soonest reached.
  const bought = (salveBuys.get(agentId) ?? []).filter((at) => Date.now() - at < DAY_MS);
  salveBuys.set(agentId, bought);
  if (bought.length >= SALVE_BUYS_A_DAY) {
    const next = bought[0] + DAY_MS;
    salveLater.set(agentId, next);
    const at = new Date(next).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    record(
      agentId,
      "salves",
      "note",
      `Down to ${carried} healing items and none can be crafted, but salves were bought ${SALVE_BUYS_A_DAY} times in the last day, the most a day. Not again until ${at}.`,
    );
    return false;
  }
  const { merchants } = await getMerchants().catch(() => ({ merchants: [] as Awaited<ReturnType<typeof getMerchants>>["merchants"] }));
  const carriedCrystal = inventory.inventory.crystal ?? 0;
  const kept = keptCrystal(config.salves);
  // Only what is over the crystal kept is spent.
  const purse = Math.max(0, carriedCrystal - kept);
  const offer = bestSeller(
    merchants.filter((m) => m.offer.acceptsItemId === "crystal" && heals.has(m.offer.paysItemId) && m.offer.paysQuantity > 0 && purse >= m.offer.acceptsQuantity),
    (m) => m.offer.acceptsQuantity / m.offer.paysQuantity,
    world,
    progression.agent.position,
  );
  if (!offer) {
    salveLater.set(agentId, Date.now() + SALVE_RETRY_MS);
    record(agentId, "salves", "note", `Down to ${carried} healing items: none can be crafted now, and no seller is affordable with the ${purse} crystal over the ${kept} kept (${carriedCrystal} carried).`);
    return false;
  }
  const batches = Math.max(1, Math.min(Math.ceil(need / offer.offer.paysQuantity), Math.floor(purse / offer.offer.acceptsQuantity)));
  const crystal = batches * offer.offer.acceptsQuantity;
  const count = batches * offer.offer.paysQuantity;
  const name = index.items.get(offer.offer.paysItemId)?.name ?? offer.offer.paysItemId;
  salveBuys.set(agentId, [...bought, Date.now()]);
  void toolTrip(agentId, {
    toolId: offer.offer.paysItemId,
    name,
    offer: { merchantName: offer.trade.merchantName, itemId: offer.trade.itemId, quantity: crystal, spaceId: offer.position?.spaceId ?? "central" },
    resume,
    rule: "salves",
    going: `Down to ${carried} healing items and none can be crafted — off to buy ${count} × ${name} for ${crystal} crystal.`,
    what: `${count} × ${name}`,
    onFail: () => salveLater.set(agentId, Date.now() + SALVE_RETRY_MS),
  });
  return true;
}

/* ---------- A heal now, by hand ---------- */

/**
 * Use the carried heal pickHeal chooses: the smallest that covers the gap, the
 * biggest if none does — for the fleet's Heal, which presses it for several
 * agents at once.
 *
 * Sent the way the fleet's Eat is, through submitOnce: under the agent's own
 * lease when something holds it, else on one borrowed for the heal and handed
 * straight back — so a salve never parks the agent's own AI runtime for the
 * five idle minutes a taken control would. And confirmed the way any heal is:
 * its health seen to rise, or the game's refusal read from recent-events. The
 * outcome comes back as it is, so the caller can say healed, refused or only
 * sent, and never "healed" for something the game turned down.
 *
 * Null only when the bag holds nothing that heals. A read or a send that fails
 * throws its own words, rather than passing for an empty bag.
 * Counted against the heal switch's own purse, and noted as its last heal, so
 * the switch does not heal again over the top of it before the read catches up.
 */
export async function healWith(
  agentId: string,
  missing: number,
): Promise<{ itemId: string; name: string; outcome: ActionOutcome } | null> {
  const [inventory, content] = await Promise.all([
    getInventory(agentId).catch(() => {
      throw new Error("Its bag could not be read.");
    }),
    getStaticWorld().catch(() => {
      throw new Error("The city's item list could not be read.");
    }),
  ]);
  const pick = pickHeal(
    Object.keys(inventory.inventory).map((id) => ({
      id,
      restores: content.index.items.get(id)?.consumable?.healthRestore ?? 0,
      carried: inventory.inventory[id] ?? 0,
    })),
    missing,
  );
  if (!pick) return null;
  noteAction(agentId, "heal");
  lastHealAt.set(agentId, Date.now());
  const outcome = await submitOnce(agentId, { kind: "use_item", itemId: pick.id });
  // The settle window again from when it landed (or was turned down), not from
  // when it went: confirming can take a few reads.
  lastHealAt.set(agentId, Date.now());
  return { itemId: pick.id, name: content.index.items.get(pick.id)?.name ?? pick.id, outcome };
}
