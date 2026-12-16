import "server-only";

import { getStaticWorld } from "./client";
import { getAutomation, GATHER_RULES, type AutomationConfig } from "./automation";
import { learnLevels, levelCurve } from "./levels";
import { liveAgent, liveAgentCard } from "./livefeed";
import { rosterStatus, type RosterStatus } from "./roster";
import { unitColor } from "./unit-colors";
import { getHourlyXp, getXpLog } from "./xplog";

/**
 * Our agents as the Agents page shows them: one card each, everything on it
 * read from what this server already holds — the live feed, the switches,
 * the experience log, and the level table that comes with the static world.
 * A look at every card asks the city for nothing.
 */

export interface AgentCard extends RosterStatus {
  /** Its colour, as on its Map. */
  tone: string;
  profession: string | null;
  rank: number | null;
  emoji: string | null;
  /** What it is at, in words: "Mining at Copper Drift". Null when the feed has not said. */
  doing: string | null;
  /** More of it: "52 batches left", "on the way". */
  doingNote: string | null;
  /** The skill it is working on now — or its calling's when idle — and how far into the level. */
  focus: { skill: string; name: string; level: number; share: number | null } | null;
  /** Experience gained in the last hour, across every skill; null when nothing has been logged. */
  xpHour: number | null;
  /** The last 24 hours' experience, hour by hour, oldest first: the slim line on its card. */
  xpDay: number[];
  hunger: { value: number; state: string | null } | null;
  load: { state: string | null; speed: number | null; heaviest: string | null } | null;
  crystal: number | null;
  /** The switches it has on, the one that occupies it first. */
  switches: { label: string; occupation: boolean }[];
}

const PROFESSION_SKILL: Record<string, string> = { lumberjack: "woodcutting", miner: "mining", hacker: "hacking" };
const titleCase = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const HOUR = 3_600_000;

/** The switches, short, in the order they are worth reading: what occupies it, then what keeps it going. */
const SWITCHES: [keyof AutomationConfig, string][] = [
  ["work", "Work"],
  ...GATHER_RULES.map((g) => [g.rule, g.label] as [keyof AutomationConfig, string]),
  ["craft", "Craft off"],
  ["sell", "Sell off"],
  ["tools", "Keep tool"],
  ["food", "Keep food"],
  ["salves", "Keep salves"],
  ["heal", "Heal"],
  ["eat", "Eat"],
];
const OCCUPYING = new Set<keyof AutomationConfig>(["work", ...GATHER_RULES.map((g) => g.rule)]);

export async function rosterCards(): Promise<AgentCard[]> {
  const [roster, world] = await Promise.all([
    rosterStatus(),
    getStaticWorld().catch(() => null),
    // Where each level starts, for the share of the way to the next: read
    // from the game's table now and then, and kept (levels.ts).
    learnLevels().catch(() => undefined),
  ]);
  const index = world?.index ?? null;
  const curve = levelCurve();
  const cutoff = Date.now() - HOUR;

  return Promise.all(
    roster.map(async (a, i): Promise<AgentCard> => {
      const live = a.live ? liveAgentCard(a.id) : null;
      const crystal = a.live ? (liveAgent(a.id)?.crystal ?? null) : null;
      const action = live?.action ?? null;
      const work = live?.work ?? null;
      const phase = action?.phase ?? null;
      const kind = action?.kind ?? null;
      const moving = live?.status === "traveling" || phase === "traveling" || kind === "move_to" || work?.kind === "travel_to_worksite";

      // What it is at, by what the game says it is working on.
      const source = work?.sourceId ? index?.sources.get(work.sourceId) : undefined;
      const recipe = work?.recipeId ? index?.recipes.get(work.recipeId) : undefined;
      let doing: string | null = null;
      let note: string | null = null;
      let skill: string | null = null;
      if (!a.live) doing = a.live === false ? "Off the map" : null;
      else if (!action) doing = "Idle";
      else if (recipe) {
        doing = `Crafting ${recipe.name}`;
        skill = recipe.skill ?? null;
        note = [moving ? "on the way to the bench" : null, work?.batchesLeft != null ? `${work.batchesLeft.toLocaleString()} left` : null]
          .filter(Boolean)
          .join(" · ") || null;
      } else if (source) {
        skill = source.skill ?? null;
        doing = `${titleCase(skill ?? "Gathering")} at ${source.name}`;
        note = work?.kind === "wait" ? "waiting for a node" : moving ? "on the way" : null;
      } else if (kind === "move_to" || moving) {
        const to = action.destination ? world?.world.spaces.get(action.destination)?.name : null;
        doing = to ? `Walking to ${to}` : "On the move";
      } else if (kind === "trade") doing = "Trading";
      else if (kind === "sleep") doing = "Asleep";
      else doing = titleCase((action.activity ?? kind ?? "busy").replace(/^craft:/, "crafting "));

      // Each of the last 24 hours, the current one last, every skill together.
      const firstHour = Math.floor(Date.now() / HOUR) * HOUR - 23 * HOUR;
      const xpDay = new Array<number>(24).fill(0);
      for (const h of getHourlyXp(a.id, firstHour)) {
        const i = Math.round((h.hourMs - firstHour) / HOUR);
        if (i >= 0 && i < 24) xpDay[i] += Object.values(h.bySkill).reduce((n, v) => n + v, 0);
      }

      const config = await getAutomation(a.id).catch(() => null);
      const switches = config
        ? SWITCHES.filter(([k]) => config[k]?.enabled).map(([k, label]) => ({ label, occupation: OCCUPYING.has(k) }))
        : [];

      // The skill in hand; between pulls or on the way, its gathering
      // switch's, then its calling's.
      const profession = live?.profession ?? null;
      skill ??=
        GATHER_RULES.find((r) => config?.[r.rule]?.enabled)?.skill ??
        (profession ? (PROFESSION_SKILL[profession] ?? null) : null);
      const s = skill ? live?.skills[skill] : undefined;
      let focus: AgentCard["focus"] = null;
      if (skill && s) {
        const from = curve.start[s.level];
        const to = curve.start[s.level + 1];
        const share = Number.isFinite(from) && Number.isFinite(to) && to > from ? Math.max(0, Math.min(1, (s.xp - from) / (to - from))) : null;
        focus = { skill, name: titleCase(skill), level: s.level, share };
      }

      // The last hour's experience, as the log has it.
      const gains = getXpLog(a.id, 1_500).filter((e) => e.atMs >= cutoff && !e.away);
      const xpHour = gains.length ? Math.round(gains.reduce((n, e) => n + e.gained, 0)) : getXpLog(a.id, 1).length ? 0 : null;

      return {
        ...a,
        tone: unitColor(i),
        profession,
        rank: live?.rank ?? null,
        emoji: live?.emoji ?? null,
        doing,
        doingNote: note,
        focus,
        xpHour,
        xpDay: xpDay.map((v) => Math.round(v)),
        hunger: live?.hunger ?? null,
        load: live?.load ?? null,
        crystal,
        switches,
      };
    }),
  );
}
