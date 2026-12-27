"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BookItem, BookRecipe, RecipeBook as Book } from "@/lib/mcity/recipe-book";
import type { StationArt } from "@/lib/mcity/workstation-art";
import type { CraftJob } from "@/lib/mcity/craft-queue";
import { SALE_FEE_PERCENT } from "@/lib/mcity/sale-fee";
import { readJson } from "@/lib/http";
import { Empty, Meter, Panel, Pill } from "./primitives";
import { ItemSprite } from "./Inventory";
import { useLiveMade } from "./CraftQueuePanel";
import { ArrowUpIcon, BenchIcon, ClockIcon, ShieldIcon, StarIcon } from "./glyphs";
import { mini, num, SCROLL_MT, type BookAsk, type TradeAsk } from "./trade/bits";
import { titleCase as cap } from "@/lib/text";

/** A hand-off to the Trade tab: an item to show, sell or buy, and the way back here. */
type OnTrade = (a: Omit<TradeAsk, "nonce">) => void;

/**
 * Every recipe in the game, as a book.
 *
 * The list is on the left — what can be made now first, then what is short,
 * then what the agent's level keeps it from — and whatever is picked opens on
 * the right with everything the game knows about it: the skill and level it
 * asks, the bench and where there is one, time and xp a batch, each material
 * with the count in hand and where it comes from, what the thing it makes is
 * good for, what else uses it, and which quests want it. Anything that is
 * itself made by a recipe is a link to that recipe, so a chain can be walked
 * from a salve back to the herb plot.
 *
 * Gathered materials have pages of their own, under the list's Gathered tab:
 * no recipe and nothing to craft, but every source that gives one (where its
 * nodes are, what a pull gives and asks, the tool that speeds it, the rare
 * finds that come with it), the enemies that drop it, what merchants pay,
 * what it goes into and the quests that want it. A gathered material in a
 * recipe's list links to its page, and its page links back to the recipes.
 *
 * Quest rewards — the quest papers and quest currencies, which only a quest
 * gives — have pages under the Rewards tab (since 2026-12-14: a
 * Mines District Safety Docket was nowhere to be found): the quest that gives
 * it, what that asks, and whether this agent has delivered it, since a quest
 * pays once; then the quest that takes it, and what is still to come from
 * other agents when that asks for more than one agent's quests give.
 */

const POLL_MS = 45_000;
/** The game takes at most this many batches in one order. */
const ORDER_LIMIT = 100;
/** The most one craft in the queue may ask for. */
const QUEUE_LIMIT = 20_000;

type Tab = "recipes" | "gathered" | "rewards";

const TAB_LABEL: Record<Tab, string> = { recipes: "Recipes", gathered: "Gathered", rewards: "Rewards" };

type Status = "make" | "short" | "locked";
type Filter = Status | "all";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "make", label: "Can make" },
  { id: "short", label: "Short" },
  { id: "locked", label: "Locked" },
];

/** A gathered material: one the agent's levels reach, a rare find only, or out of reach. */
type MStatus = "gather" | "rare" | "locked";
type MFilter = MStatus | "all";

const M_FILTERS: { id: MFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "gather", label: "Gather" },
  { id: "rare", label: "Rare" },
  { id: "locked", label: "Locked" },
];

type Gathered = BookItem["gathered"][number];

/**
 * A quest reward: its quest open to the agent (in its level, not yet delivered), delivered (a quest pays once, so no
 * more from it), or above its level.
 */
type RStatus = "open" | "done" | "locked";
type RFilter = RStatus | "all";

const R_FILTERS: { id: RFilter; label: string; title?: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open", title: "Its quest is in your level and not yet delivered" },
  { id: "done", label: "Done", title: "Its quest is delivered: a quest pays once" },
  { id: "locked", label: "Locked", title: "Its quest is above your level" },
];

type Giver = BookItem["rewardOf"][number];

/** The quest a reward is listed under: one still open to the agent, else the lowest not delivered, else the lowest. */
const giverOf = (book: Book, it: BookItem): Giver =>
  it.rewardOf.find((g) => !g.done && reaches(book, g)) ?? it.rewardOf.find((g) => !g.done) ?? it.rewardOf[0];

const rewardStatus = (book: Book, it: BookItem): RStatus =>
  it.rewardOf.every((g) => g.done) ? "done" : it.rewardOf.some((g) => !g.done && reaches(book, g)) ? "open" : "locked";

/** "2 Obsidian Shard", "1 Docket + 16 Crystal". */
const countsOf = (book: Book, list: { id: string; quantity: number }[]) =>
  list.map((x) => `${x.quantity.toLocaleString()} ${book.items[x.id]?.name ?? cap(x.id)}`).join(" + ");

/** "40s", "12 min", "3.4 h". */
const duration = (seconds: number) =>
  seconds < 90
    ? `${Math.max(1, Math.round(seconds))}s`
    : seconds < 5400
      ? `${Math.round(seconds / 60)} min`
      : `${(seconds / 3600).toFixed(seconds < 36000 ? 1 : 0)} h`;

/** A pull's work, to the half second: "1.5s", "4s". */
const pullTime = (seconds: number) => (seconds < 10 ? `${+seconds.toFixed(1)}s` : duration(seconds));

/** Whether the agent's level reaches a source. */
const reaches = (book: Book, g: { skill: string; level: number }) => (book.levels[g.skill] ?? 0) >= g.level;

/**
 * The source a material is listed under: one the agent can work, else the
 * lowest; what every pull gives before a rare find.
 */
const leadOf = (book: Book, it: BookItem): Gathered => {
  const regular = it.gathered.filter((g) => g.chance === null);
  return regular.find((g) => reaches(book, g)) ?? regular[0] ?? it.gathered.find((g) => reaches(book, g)) ?? it.gathered[0];
};

const materialStatus = (book: Book, it: BookItem): MStatus => {
  const regular = it.gathered.filter((g) => g.chance === null);
  return !regular.length ? "rare" : regular.some((g) => reaches(book, g)) ? "gather" : "locked";
};

export function RecipeBook({
  agentId,
  disabled,
  craftJob,
  waiting = 0,
  onStopQueue,
  busy,
  onQueue,
  refreshKey,
  ask = null,
  onOpened,
  onTrade,
  onInventory,
  headerRight,
}: {
  agentId: string;
  /** To the Inventory tab, opening this item there: what it is for, and who else of ours carries it. */
  onInventory?: (itemId: string) => void;
  /** Something for the book's header corner — the craft-the-load-off switch. */
  headerRight?: ReactNode;
  /**
   * A recipe or a gathered material to open once the book is in — sent from
   * the Inventory tab, the craft queue, or the Trade tab (with how many to make
   * and the way back).
   */
  ask?: BookAsk | null;
  onOpened?: () => void;
  /** To the Trade tab: an item to show, sell or buy, with the way back here. */
  onTrade?: OnTrade;
  /** No control, or an event lock: nothing can be pressed. */
  disabled: boolean;
  /** The craft at work, if one is. With one, the book's button adds to the queue behind it. */
  craftJob: CraftJob | null;
  /** How many crafts wait behind it. */
  waiting?: number;
  onStopQueue: () => void;
  busy: string | null;
  /** Every craft goes through the queue, a single batch too: it starts now with none at work, or waits its turn. */
  onQueue: (recipe: BookRecipe, name: string, batches: number) => void;
  /** Changes after a press, so the counts are read again. */
  refreshKey: number;
}) {
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("recipes");
  const [picked, setPicked] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [skill, setSkill] = useState<string>("");
  // The Gathered tab's own pick, filter and skill, kept while the other tab is open.
  const [pickedItem, setPickedItem] = useState<string | null>(null);
  const [mFilter, setMFilter] = useState<MFilter>("all");
  const [mSkill, setMSkill] = useState<string>("");
  // The Rewards tab's, the same way.
  const [pickedReward, setPickedReward] = useState<string | null>(null);
  const [rFilter, setRFilter] = useState<RFilter>("all");
  const [rSkill, setRSkill] = useState<string>("");
  const [query, setQuery] = useState("");
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/recipes/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setBook(body as Book);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the recipe book");
    }
  }, [agentId]);

  useEffect(() => {
    setBook(null);
    setPicked(null);
    setPickedItem(null);
    setPickedReward(null);
    void load();
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // A press elsewhere on the tab changes the bag.
  useEffect(() => {
    if (refreshKey) void load();
  }, [refreshKey, load]);

  const statusOf = useCallback(
    (r: BookRecipe): Status =>
      (book?.levels[r.skill] ?? 0) < r.requiredLevel ? "locked" : r.batches > 0 ? "make" : "short",
    [book],
  );

  // Each skill with how many recipes it has, for the menu.
  const skills = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of book?.recipes ?? []) n.set(r.skill, (n.get(r.skill) ?? 0) + 1);
    return [...n].sort(([a], [b]) => a.localeCompare(b));
  }, [book]);

  const listed = useMemo(() => {
    if (!book) return [];
    const q = query.trim().toLowerCase();
    const order: Record<Status, number> = { make: 0, short: 1, locked: 2 };
    const locked = (r: BookRecipe) => Number(statusOf(r) === "locked");
    // What the agent's level reaches first, then what it does not, each by level as the rows read; at one level,
    // what can be made now before what is short. Sorting by "can make" first broke the level order on All, a
    // short level-1 recipe after a level-51 one (until 2026-12-14); the Can make chip lists those alone.
    return book.recipes
      .filter((r) => (filter === "all" || statusOf(r) === filter) && (!skill || r.skill === skill))
      .filter((r) => !q || book.items[r.output.id]?.name.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
      .sort(
        (a, b) =>
          locked(a) - locked(b) ||
          a.requiredLevel - b.requiredLevel ||
          order[statusOf(a)] - order[statusOf(b)] ||
          (book.items[a.output.id]?.name ?? "").localeCompare(book.items[b.output.id]?.name ?? ""),
      );
  }, [book, filter, skill, query, statusOf]);

  // Everything gathered — rare finds included — for the Gathered tab.
  const materials = useMemo(
    () => (book ? Object.keys(book.items).filter((id) => book.items[id].gathered.length > 0) : []),
    [book],
  );

  const mStatusOf = useCallback(
    (id: string): MStatus => (book?.items[id] ? materialStatus(book, book.items[id]) : "locked"),
    [book],
  );

  // Each gathering skill with how many materials it gives, for the menu.
  const mSkills = useMemo(() => {
    const n = new Map<string, number>();
    for (const id of materials) for (const s of new Set(book!.items[id].gathered.map((g) => g.skill))) n.set(s, (n.get(s) ?? 0) + 1);
    return [...n].sort(([a], [b]) => a.localeCompare(b));
  }, [book, materials]);

  const mListed = useMemo(() => {
    if (!book) return [];
    const q = query.trim().toLowerCase();
    // Out of reach as its row shows it: no source the agent's levels reach, a rare find's included.
    const away = (id: string) => Number(!book.items[id].gathered.some((g) => reaches(book, g)));
    const rare = (id: string) => Number(mStatusOf(id) === "rare");
    // In reach first, then out of reach, each by the level its row shows; at one level, a material every pull gives
    // before a rare find. Rare finds as a group of their own came between the two, so on All a level-61 rare find
    // stood before a level-31 material (Agility, until 2026-12-14); the Rare chip lists them alone.
    return materials
      .filter((id) => (mFilter === "all" || mStatusOf(id) === mFilter) && (!mSkill || book.items[id].gathered.some((g) => g.skill === mSkill)))
      .filter((id) => !q || book.items[id].name.toLowerCase().includes(q) || book.items[id].gathered.some((g) => g.source.toLowerCase().includes(q)))
      .sort(
        (a, b) =>
          away(a) - away(b) ||
          leadOf(book, book.items[a]).level - leadOf(book, book.items[b]).level ||
          rare(a) - rare(b) ||
          book.items[a].name.localeCompare(book.items[b].name),
      );
  }, [book, materials, mFilter, mSkill, query, mStatusOf]);

  // What quests give — quest papers and quest currencies — for the Rewards tab.
  const rewards = useMemo(
    () => (book ? Object.keys(book.items).filter((id) => book.items[id].rewardOf?.length) : []),
    [book],
  );

  const rStatusOf = useCallback(
    (id: string): RStatus => (book?.items[id]?.rewardOf?.length ? rewardStatus(book, book.items[id]) : "locked"),
    [book],
  );

  // Each skill whose quests give rewards, with how many, for the menu.
  const rSkills = useMemo(() => {
    const n = new Map<string, number>();
    for (const id of rewards) for (const s of new Set(book!.items[id].rewardOf.map((g) => g.skill))) n.set(s, (n.get(s) ?? 0) + 1);
    return [...n].sort(([a], [b]) => a.localeCompare(b));
  }, [book, rewards]);

  const rListed = useMemo(() => {
    if (!book) return [];
    const q = query.trim().toLowerCase();
    const locked = (id: string) => Number(rStatusOf(id) === "locked");
    const done = (id: string) => Number(rStatusOf(id) === "done");
    // As the other tabs: in reach first, then above the agent's level, each by its quest's level; at one level, what
    // is still to be had before what is delivered.
    return rewards
      .filter((id) => (rFilter === "all" || rStatusOf(id) === rFilter) && (!rSkill || book.items[id].rewardOf.some((g) => g.skill === rSkill)))
      .filter(
        (id) =>
          !q ||
          book.items[id].name.toLowerCase().includes(q) ||
          book.items[id].rewardOf.some((g) => g.quest.toLowerCase().includes(q) || g.asks.some((a) => (book.items[a.id]?.name ?? a.id).toLowerCase().includes(q))),
      )
      .sort(
        (a, b) =>
          locked(a) - locked(b) ||
          giverOf(book, book.items[a]).level - giverOf(book, book.items[b]).level ||
          done(a) - done(b) ||
          book.items[a].name.localeCompare(book.items[b].name),
      );
  }, [book, rewards, rFilter, rSkill, query, rStatusOf]);

  const byId = useMemo(() => new Map((book?.recipes ?? []).map((r) => [r.id, r])), [book]);
  // With nothing picked, open on what the queue is making, where its progress
  // and Stop are.
  const selected =
    (picked && byId.get(picked)) || (craftJob && byId.get(craftJob.recipeId)) || listed[0] || null;
  // And stay there until another is picked. Chosen afresh on every render, the card changed under the cursor: Stop
  // ended the craft at work, the card became the first in the list, and the Craft pressed next made that instead —
  // an Aegis Powder stopped to queue it again, and 2,110 Aegis Reagent made in its place (2026-12-18). As an update,
  // so a pick made in the same pass (a link arriving) wins.
  const shownId = selected?.id ?? null;
  useEffect(() => {
    if (shownId) setPicked((p) => p ?? shownId);
  }, [shownId]);
  const selectedItem = (pickedItem && book?.items[pickedItem]?.gathered.length ? pickedItem : null) ?? mListed[0] ?? null;
  const selectedReward = (pickedReward && book?.items[pickedReward]?.rewardOf?.length ? pickedReward : null) ?? rListed[0] ?? null;

  // Following a link: pick the recipe, and loosen the filters if they would hide it.
  const go = useCallback(
    (recipeId: string) => {
      const r = byId.get(recipeId);
      if (!r) return;
      setTab("recipes");
      setPicked(recipeId);
      if (filter !== "all" && statusOf(r) !== filter) setFilter("all");
      if (skill && r.skill !== skill) setSkill("");
      if (query) setQuery("");
    },
    [byId, filter, skill, query, statusOf],
  );

  // The same for a gathered material, from a recipe's materials or a source's finds — or for a quest reward, which no
  // source gives, from a quest that pays it or another tab.
  const goItem = useCallback(
    (itemId: string) => {
      const it = book?.items[itemId];
      if (it?.gathered.length) {
        setTab("gathered");
        setPickedItem(itemId);
        if (mFilter !== "all" && mStatusOf(itemId) !== mFilter) setMFilter("all");
        if (mSkill && !it.gathered.some((g) => g.skill === mSkill)) setMSkill("");
      } else if (it?.rewardOf?.length) {
        setTab("rewards");
        setPickedReward(itemId);
        if (rFilter !== "all" && rStatusOf(itemId) !== rFilter) setRFilter("all");
        if (rSkill && !it.rewardOf.some((g) => g.skill === rSkill)) setRSkill("");
      } else return;
      if (query) setQuery("");
    },
    [book, mFilter, mSkill, rFilter, rSkill, query, mStatusOf, rStatusOf],
  );

  // Arriving from another tab or the queue: open the recipe or the material
  // asked for, once the book has loaded, and bring the book into view — it sits
  // below the panels at the top of this tab. What it brought (how many to make,
  // the way back) stays with the page it opened.
  const [arrived, setArrived] = useState<BookAsk | null>(null);
  useEffect(() => {
    if (!book || !ask) return;
    // An item that a recipe makes opens on that recipe; one that is gathered, on its material page; a quest reward,
    // on its page under Rewards (goItem).
    const recipeId = ask.recipeId ?? (ask.itemId ? (book.items[ask.itemId]?.madeBy ?? undefined) : undefined);
    if (recipeId) go(recipeId);
    else if (ask.itemId) goItem(ask.itemId);
    setArrived({ ...ask, recipeId });
    onOpened?.();
    // After the pick has rendered, and deliberately not cancelled on cleanup:
    // onOpened clears the request, which re-runs this effect at once, and a
    // cleanup would cancel the scroll before it ever happened.
    setTimeout(() => top.current?.scrollIntoView({ block: "start" }), 60);
  }, [book, ask, go, goItem, onOpened]);

  if (!book) {
    return (
      <Panel title="Recipe book">
        <Empty>{error ?? "Opening the book…"}</Empty>
      </Panel>
    );
  }

  const counts = book.recipes.reduce<Record<Status, number>>(
    (n, r) => ({ ...n, [statusOf(r)]: n[statusOf(r)] + 1 }),
    { make: 0, short: 0, locked: 0 },
  );
  const mCounts = materials.reduce<Record<MStatus, number>>(
    (n, id) => ({ ...n, [mStatusOf(id)]: n[mStatusOf(id)] + 1 }),
    { gather: 0, rare: 0, locked: 0 },
  );
  const rCounts = rewards.reduce<Record<RStatus, number>>(
    (n, id) => ({ ...n, [rStatusOf(id)]: n[rStatusOf(id)] + 1 }),
    { open: 0, done: 0, locked: 0 },
  );
  const gathered = tab === "gathered";
  const rewarded = tab === "rewards";
  // Each tab's list as filtered, and all it holds.
  const found: Record<Tab, number> = { recipes: listed.length, gathered: mListed.length, rewards: rListed.length };
  const sizes: Record<Tab, number> = { recipes: book.recipes.length, gathered: materials.length, rewards: rewards.length };
  const shown = found[tab];
  const total = sizes[tab];
  const narrowed = rewarded
    ? rFilter !== "all" || rSkill || query
    : gathered
      ? mFilter !== "all" || mSkill || query
      : filter !== "all" || skill || query;
  // A search that finds more on the other tabs says so.
  const elsewhere = query.trim() ? (Object.keys(found) as Tab[]).filter((t) => t !== tab && found[t] > 0) : [];

  return (
    <div ref={top} className={`grid gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] ${SCROLL_MT}`}>
      <Panel
        title="Recipe book"
        subtitle={
          rewarded
            ? `${rewards.length} quest rewards · ${rCounts.open} open to you`
            : gathered
              ? `${materials.length} materials · ${mCounts.gather} in reach`
              : `${book.recipes.length} recipes · ${counts.make} you can make now`
        }
        right={headerRight}
      >
        <div className="space-y-2">
          {/* Recipes, what is gathered, and what quests give: the last two
              have no recipe to make, but where they come from and where they go. */}
          <span role="tablist" aria-label="Book" className="grid grid-cols-3 gap-1.5">
            {(["recipes", "gathered", "rewards"] as Tab[]).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`h-8 rounded border sign text-[13px] ${
                  tab === t ? "border-forest bg-forest/10 text-forest-deep" : "border-rule/60 text-ink-soft hover:text-ink"
                }`}
              >
                {TAB_LABEL[t]}
                <span className="ml-1.5 font-mono text-[12px] tabular-nums opacity-70">{sizes[t]}</span>
              </button>
            ))}
          </span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              rewarded ? "Find a quest reward or its quest" : gathered ? "Find a material or where it is gathered" : "Find a recipe or item"
            }
            aria-label={rewarded ? "Find a quest reward" : gathered ? "Find a material" : "Find a recipe"}
            className="h-8 w-full rounded border border-rule bg-panel px-2 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
          />
          {/* The filters a row of their own and the skill menu another: side
              by side, the menu was squeezed to a sliver whatever the width. */}
          <span role="group" aria-label="Show" className="grid grid-cols-4 rounded border border-rule/60">
            {rewarded
              ? R_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setRFilter(f.id)}
                    aria-pressed={rFilter === f.id}
                    title={f.title}
                    className={`h-8 px-1 font-mono text-[12px] uppercase tracking-wider first:rounded-l last:rounded-r ${
                      rFilter === f.id ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {f.label}
                    {f.id !== "all" ? <span className="ml-1 tabular-nums opacity-70">{rCounts[f.id]}</span> : null}
                  </button>
                ))
              : gathered
              ? M_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setMFilter(f.id)}
                    aria-pressed={mFilter === f.id}
                    title={
                      f.id === "gather"
                        ? "Gathered from a source your level reaches"
                        : f.id === "rare"
                          ? "Only turned up now and then while gathering — quests want them"
                          : f.id === "locked"
                            ? "Every source that gives it is above your level"
                            : undefined
                    }
                    className={`h-8 px-1 font-mono text-[12px] uppercase tracking-wider first:rounded-l last:rounded-r ${
                      mFilter === f.id ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {f.label}
                    {f.id !== "all" ? <span className="ml-1 tabular-nums opacity-70">{mCounts[f.id]}</span> : null}
                  </button>
                ))
              : FILTERS.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFilter(f.id)}
                    aria-pressed={filter === f.id}
                    className={`h-8 px-1 font-mono text-[12px] uppercase tracking-wider first:rounded-l last:rounded-r ${
                      filter === f.id ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {f.label}
                    {f.id !== "all" ? <span className="ml-1 tabular-nums opacity-70">{counts[f.id]}</span> : null}
                  </button>
                ))}
          </span>
          {rewarded ? (
            <select
              value={rSkill}
              onChange={(e) => setRSkill(e.target.value)}
              aria-label="Quest skill"
              className="h-8 w-full rounded border border-rule/60 bg-panel px-2 text-[14px] text-ink focus:border-forest focus:outline-none"
            >
              <option value="">Every skill — {rewards.length} quest rewards</option>
              {rSkills.map(([s, n]) => (
                <option key={s} value={s}>
                  {cap(s)} — you {book.levels[s] ?? 0} · {n} rewards
                </option>
              ))}
            </select>
          ) : gathered ? (
            <select
              value={mSkill}
              onChange={(e) => setMSkill(e.target.value)}
              aria-label="Gathering skill"
              className="h-8 w-full rounded border border-rule/60 bg-panel px-2 text-[14px] text-ink focus:border-forest focus:outline-none"
            >
              <option value="">Every gathering skill — {materials.length} materials</option>
              {mSkills.map(([s, n]) => (
                <option key={s} value={s}>
                  {cap(s)} — you {book.levels[s] ?? 0} · {n} materials
                </option>
              ))}
            </select>
          ) : (
            <select
              value={skill}
              onChange={(e) => setSkill(e.target.value)}
              aria-label="Skill"
              className="h-8 w-full rounded border border-rule/60 bg-panel px-2 text-[14px] text-ink focus:border-forest focus:outline-none"
            >
              <option value="">Every skill — {book.recipes.length} recipes</option>
              {skills.map(([s, n]) => (
                <option key={s} value={s}>
                  {cap(s)} — you {book.levels[s] ?? 0} · {n} recipes
                </option>
              ))}
            </select>
          )}
          <p className="text-[13px] text-ink-soft">
            {shown === total ? `Showing all ${shown}` : `Showing ${shown} of ${total}`}
            {narrowed ? (
              <>
                {" · "}
                <button
                  onClick={() => {
                    if (rewarded) {
                      setRFilter("all");
                      setRSkill("");
                    } else if (gathered) {
                      setMFilter("all");
                      setMSkill("");
                    } else {
                      setFilter("all");
                      setSkill("");
                    }
                    setQuery("");
                  }}
                  className="text-forest-deep underline-offset-2 hover:underline"
                >
                  clear
                </button>
              </>
            ) : null}
            {elsewhere.map((t) => (
              <span key={t}>
                {" · "}
                <button onClick={() => setTab(t)} className="text-forest-deep underline-offset-2 hover:underline">
                  {found[t]} in {TAB_LABEL[t]}
                </button>
              </span>
            ))}
          </p>
        </div>

        {rewarded ? (
          <ul className="mt-2 max-h-[calc(100dvh-16rem)] min-h-64 divide-y divide-rule/40 overflow-y-auto rounded border border-rule/50">
            {rListed.length ? (
              rListed.map((id) => {
                const it = book.items[id];
                const g = giverOf(book, it);
                const st = rStatusOf(id);
                return (
                  <li key={id}>
                    <button
                      onClick={() => setPickedReward(id)}
                      aria-pressed={selectedReward === id}
                      className={`flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors ${
                        selectedReward === id ? "bg-forest/10" : "hover:bg-panel-2/60"
                      } ${st === "locked" ? "opacity-60" : ""}`}
                    >
                      <ItemSprite icon={it.icon} name={it.name} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] leading-tight">{it.name}</span>
                        {/* The quest's skill and level, and what it asks: the quest names run long. */}
                        <span className="block truncate font-mono text-[12px] leading-tight text-ink-soft" title={g.quest}>
                          {cap(g.skill)} {g.level} · for {countsOf(book, g.asks)}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 font-mono text-[12px] tabular-nums ${
                          st === "locked" ? "text-danger" : it.have ? "text-forest-deep" : "text-ink-soft"
                        }`}
                        title={st === "done" ? "Its quest is delivered: a quest pays once" : undefined}
                      >
                        {st === "locked" ? `lv ${g.level}` : st === "done" && !it.have ? "done" : `have ${it.have.toLocaleString()}`}
                      </span>
                    </button>
                  </li>
                );
              })
            ) : (
              <li className="px-2 py-3 text-[14px] italic text-ink-soft">Nothing matches.</li>
            )}
          </ul>
        ) : gathered ? (
          <ul className="mt-2 max-h-[calc(100dvh-16rem)] min-h-64 divide-y divide-rule/40 overflow-y-auto rounded border border-rule/50">
            {mListed.length ? (
              mListed.map((id) => {
                const it = book.items[id];
                const lead = leadOf(book, it);
                const reach = it.gathered.some((g) => reaches(book, g));
                return (
                  <li key={id}>
                    <button
                      onClick={() => setPickedItem(id)}
                      aria-pressed={selectedItem === id}
                      className={`flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors ${
                        selectedItem === id ? "bg-forest/10" : "hover:bg-panel-2/60"
                      } ${reach ? "" : "opacity-60"}`}
                    >
                      <ItemSprite icon={it.icon} name={it.name} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] leading-tight">{it.name}</span>
                        <span className="block truncate font-mono text-[12px] leading-tight text-ink-soft">
                          {cap(lead.skill)} {lead.level} · {lead.source}
                          {lead.chance !== null ? ` · ${lead.chance}%` : ""}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 font-mono text-[12px] tabular-nums ${
                          !reach ? "text-danger" : it.have ? "text-forest-deep" : "text-ink-soft"
                        }`}
                      >
                        {reach ? `have ${it.have.toLocaleString()}` : `lv ${lead.level}`}
                      </span>
                    </button>
                  </li>
                );
              })
            ) : (
              <li className="px-2 py-3 text-[14px] italic text-ink-soft">Nothing matches.</li>
            )}
          </ul>
        ) : (
        <ul className="mt-2 max-h-[calc(100dvh-16rem)] min-h-64 divide-y divide-rule/40 overflow-y-auto rounded border border-rule/50">
          {listed.length ? (
            listed.map((r) => {
              const out = book.items[r.output.id];
              const st = statusOf(r);
              return (
                <li key={r.id}>
                  <button
                    onClick={() => setPicked(r.id)}
                    aria-pressed={selected?.id === r.id}
                    className={`flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors ${
                      selected?.id === r.id ? "bg-forest/10" : "hover:bg-panel-2/60"
                    } ${st === "locked" ? "opacity-60" : ""}`}
                  >
                    <ItemSprite icon={out?.icon ?? null} name={out?.name ?? r.name} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] leading-tight">{out?.name ?? r.name}</span>
                      <span className="block font-mono text-[12px] leading-tight text-ink-soft">
                        {cap(r.skill)} {r.requiredLevel}
                        {r.station ? ` · ${r.station.name}` : ""}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 font-mono text-[12px] tabular-nums ${
                        st === "make" ? "text-forest-deep" : st === "short" ? "text-amber" : "text-danger"
                      }`}
                    >
                      {st === "make"
                        ? `×${r.batches.toLocaleString()}`
                        : st === "short"
                          ? r.atLimit
                            ? out?.worn && !out.have
                              ? "worn"
                              : "held"
                            : "short"
                          : `lv ${r.requiredLevel}`}
                    </span>
                  </button>
                </li>
              );
            })
          ) : (
            <li className="px-2 py-3 text-[14px] italic text-ink-soft">Nothing matches.</li>
          )}
        </ul>
        )}
      </Panel>

      {/* Held in view under the top bar and the agent tabs as the list scrolls. */}
      <div className="lg:sticky lg:top-[calc(var(--appbar-h)+3rem)] lg:self-start">
        {rewarded ? (
          selectedReward ? (
            <RewardDetail
              key={`${selectedReward}:${arrived?.itemId === selectedReward && !arrived.recipeId ? arrived.nonce : 0}`}
              id={selectedReward}
              book={book}
              status={rStatusOf(selectedReward)}
              onGo={go}
              onGoItem={goItem}
              back={arrived?.itemId === selectedReward && !arrived.recipeId ? (arrived.back ?? null) : null}
              onTrade={onTrade}
              onInventory={onInventory}
            />
          ) : (
            <Panel title="Quest reward">
              <Empty>Pick a quest reward.</Empty>
            </Panel>
          )
        ) : gathered ? (
          selectedItem ? (
            <MaterialDetail
              key={`${selectedItem}:${arrived?.itemId === selectedItem && !arrived.recipeId ? arrived.nonce : 0}`}
              id={selectedItem}
              book={book}
              status={mStatusOf(selectedItem)}
              onGo={go}
              onGoItem={goItem}
              back={arrived?.itemId === selectedItem && !arrived.recipeId ? (arrived.back ?? null) : null}
              onTrade={onTrade}
              onInventory={onInventory}
            />
          ) : (
            <Panel title="Material">
              <Empty>Pick a material.</Empty>
            </Panel>
          )
        ) : selected ? (
          <RecipeDetail
            key={`${selected.id}:${arrived?.recipeId === selected.id ? arrived.nonce : 0}`}
            recipe={selected}
            book={book}
            status={statusOf(selected)}
            onGo={go}
            onGoItem={goItem}
            make={arrived?.recipeId === selected.id ? arrived.make : undefined}
            back={arrived?.recipeId === selected.id ? (arrived.back ?? null) : null}
            onTrade={onTrade}
            onInventory={onInventory}
            disabled={disabled}
            craftJob={craftJob}
            waiting={waiting}
            onStopQueue={onStopQueue}
            busy={busy}
            onQueue={onQueue}
          />
        ) : (
          <Panel title="Recipe">
            <Empty>Pick a recipe.</Empty>
          </Panel>
        )}
      </div>
    </div>
  );
}

function RecipeDetail({
  recipe,
  book,
  status,
  onGo,
  onGoItem,
  disabled,
  craftJob,
  waiting,
  onStopQueue,
  busy,
  onQueue,
  make,
  back = null,
  onTrade,
  onInventory,
}: {
  onInventory?: (itemId: string) => void;
  recipe: BookRecipe;
  book: Book;
  status: Status;
  onGo: (recipeId: string) => void;
  onGoItem: (itemId: string) => void;
  disabled: boolean;
  craftJob: CraftJob | null;
  waiting: number;
  onStopQueue: () => void;
  busy: string | null;
  onQueue: (recipe: BookRecipe, name: string, batches: number) => void;
  /** Sent from the Trade tab: how many of the item to make, the amount box opening at the batches for it. */
  make?: number;
  /** The way back to the Trade tab, as it was. */
  back?: Omit<TradeAsk, "nonce"> | null;
  onTrade?: OnTrade;
}) {
  const out = book.items[recipe.output.id];
  const level = book.levels[recipe.skill] ?? 0;
  const locked = status === "locked";
  // Starts at everything the bag covers, capped at one game order: the
  // likeliest press.
  const queueRunning = craftJob !== null;
  // With a craft at work, anything goes to the back of the queue — an order
  // sent straight to the game would cut the craft at work short. And it may
  // ask for more than the bag covers now: a craft ahead of it may be making
  // the materials.
  const toQueue = queueRunning;
  // Sent with an amount to make, it opens at the batches that make it.
  const [amount, setAmount] = useState(() =>
    make && make > 0
      ? String(Math.min(QUEUE_LIMIT, Math.ceil(make / Math.max(1, recipe.output.quantity))))
      : String(Math.min(ORDER_LIMIT, recipe.batches) || (toQueue ? ORDER_LIMIT : "")),
  );
  const asked = Math.floor(Number(amount)) || 0;
  const chosen = toQueue ? Math.min(QUEUE_LIMIT, asked) : Math.min(recipe.batches, asked);
  // Every craft goes through the craft queue, whatever the size — a single
  // batch too: it shows up on the Crafting tab with progress and a Stop,
  // which a bare order to the game never did (2026-12-12: one Alloy Machete,
  // a minute and a half of work, never showed at all).
  const queueBusy = busy?.startsWith(`craft-queue:${recipe.id}`) ?? false;
  const ready = !disabled && busy === null && chosen >= 1;
  const press = () => {
    if (ready) onQueue(recipe, out?.name ?? recipe.name, chosen);
  };
  const label = "mb-1.5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft";
  const name = out?.name ?? recipe.name;
  // The way back here from the Trade tab: this recipe, at the amount being planned.
  // The plan: the batches in the box, as the queue would take them, whatever the bag covers now. Purchases are
  // counted for it, and the way back from the Trade tab keeps it.
  const plan = recipe.atLimit
    ? 0
    : locked
      ? make && make > 0
        ? Math.min(QUEUE_LIMIT, Math.ceil(make / Math.max(1, recipe.output.quantity)))
        : 1
      : Math.min(QUEUE_LIMIT, asked);
  const from = { recipeId: recipe.id, label: name, make: plan > 0 ? plan * recipe.output.quantity : undefined };

  return (
    <Panel
      title="Recipe"
      subtitle={recipe.name}
      right={
        back && onTrade ? (
          <button
            type="button"
            // With the plan as it stands now, for the hall's way back here.
            onClick={() => onTrade({ ...back, from: back.from?.recipeId === recipe.id ? from : back.from })}
            className={mini}
            title="Back to the Trade tab, as it was"
          >
            ← Trade
          </button>
        ) : null
      }
    >
      <div className="flex items-start gap-4">
        <ItemSprite icon={out?.icon ?? null} name={name} size={72} />
        <div className="min-w-0 flex-1">
          <p className="text-[18px] leading-tight">{name}</p>
          <p className="mt-0.5 text-[14px] text-ink-soft">
            {recipe.output.quantity > 1 ? `${recipe.output.quantity} a batch · ` : ""}
            {cap(out?.category ?? "")} · <InBag have={out?.have ?? 0} onOpen={onInventory ? () => onInventory(recipe.output.id) : undefined} />
            {out?.worn ? <span className="text-forest-deep"> · {out.worn > 1 ? `${out.worn} worn` : "worn"}</span> : null}
            {out?.limit != null ? ` · carry ${out.limit} at most` : ""}
            {out?.sellsFor ? ` · sells for ${+out.sellsFor.toFixed(2)} crystal after the ${SALE_FEE_PERCENT}% fee` : ""}
          </p>
          <AgentMarket itemId={recipe.output.id} item={out} book={book} onTrade={onTrade} from={from} />
          {out?.effects.length ? (
            <ul className="mt-1 space-y-0.5 text-[14px] text-forest-deep">
              {out.effects.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {/* One card: the bench it is made at, pictured, beside what it asks
          and what it gives. Every line wraps rather than cutting off. */}
      <div className="mt-3 grid gap-3 rounded border border-rule/50 bg-panel-2/25 p-3 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]">
        <div className="flex items-center gap-3 sm:flex-col sm:items-start sm:gap-2">
          <StationSprite art={recipe.station?.art ?? null} name={recipe.station?.name ?? "Anywhere"} />
          <div className="min-w-0">
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft">Made at</p>
            <p className="text-[14px] leading-tight">{recipe.station?.name ?? "Anywhere"}</p>
            {recipe.station?.where.length ? <p className="mt-0.5 text-[13.5px] leading-snug text-ink-soft">{recipe.station.where.join(", ")}</p> : null}
          </div>
        </div>
        <dl className="space-y-2.5">
          <Spec icon={<StarIcon />} term="Skill" value={`${cap(recipe.skill)} ${recipe.requiredLevel}`} note={locked ? `You are ${level} — ${recipe.requiredLevel - level} to go` : `You are ${level}`} bad={locked} />
          <Spec
            icon={<ClockIcon />}
            term="Time"
            value={`${duration(recipe.seconds)} a batch`}
            note={`100 batches in about ${duration(recipe.seconds * 100)}${recipe.batches > 1 ? ` · all ${recipe.batches.toLocaleString()} in about ${duration(recipe.seconds * recipe.batches)}` : ""}`}
          />
          <Spec
            icon={<ArrowUpIcon />}
            term="Experience"
            value={`${recipe.xp.toLocaleString()} xp a batch`}
            note={
              recipe.batches
                ? `${(recipe.xp * recipe.batches).toLocaleString()} xp for all you can make now`
                : recipe.atLimit
                  ? `None to make while one is ${out?.worn && !out.have ? "worn" : "carried"}`
                  : "Nothing in the bag to make it from yet"
            }
          />
          {/* Gear: making it and wearing it are different skills. A crafter can
              reach the recipe long before its Defence can carry the result. */}
          {out?.wear ? (
            <Spec
              icon={<ShieldIcon />}
              term="Wear"
              value={`${cap(out.wear.skill)} ${out.wear.level}`}
              note={`${cap(out.wear.slot)} slot · you are ${book.levels[out.wear.skill] ?? 0}`}
              bad={(book.levels[out.wear.skill] ?? 0) < out.wear.level}
            />
          ) : null}
        </dl>
      </div>

      <div className="mt-4">
        <p className={label}>Materials, per batch</p>
        <ul className="space-y-1.5">
          {recipe.inputs.map((i) => (
            <Material
              key={i.id}
              id={i.id}
              quantity={i.quantity}
              item={book.items[i.id]}
              book={book}
              onGo={onGo}
              onGoItem={onGoItem}
              planned={recipe.atLimit ? 0 : Math.max(1, plan)}
              onTrade={onTrade}
              from={from}
            />
          ))}
        </ul>
      </div>

      {/* How much to make. One box and one press, through the craft queue,
          which feeds the game a hundred at a time, shows how far it has got
          and can be stopped. With a craft already at work, the press lines
          this one up behind it instead. The quick picks fill the box, clamped
          to what the bag covers. */}
      <div className="mt-3 rounded border border-rule/50 bg-panel-2/30 px-3 py-2.5">
        {craftJob?.recipeId === recipe.id ? (
          <div className="mb-3 border-b border-rule/40 pb-3">
            <QueueProgress job={craftJob} xpPerBatch={recipe.xp} stopping={busy === "craft-queue-stop"} onStop={onStopQueue} />
          </div>
        ) : null}
        {locked ? (
          <p className="text-[14px] text-danger">
            Needs {cap(recipe.skill)} {recipe.requiredLevel} — you are {level}
          </p>
        ) : recipe.atLimit ? (
          <p className="text-[14px] text-amber">
            {/* A worn piece counts against the limit as the bag does (recipe-book.ts `worn`). */}
            {name} is carried {out?.limit === 1 ? "one at a time" : `at most ${out?.limit}`}
            {out?.worn && !out.have
              ? ", and the game counts the one worn — it makes no more while that is on."
              : ` and the bag already holds ${(out?.have ?? 0).toLocaleString()}${out?.worn ? `, with ${out.worn} worn` : ""} — the game makes no more until one goes.`}
          </p>
        ) : recipe.batches < 1 && !toQueue ? (
          <>
            <p className="text-[14px] text-amber">
              {recipe.gameSays && !/^missing inputs/i.test(recipe.gameSays)
                ? `The game says: ${recipe.gameSays}.`
                : "Short of materials — the ones in amber above."}
            </p>
            {/* Nothing to craft yet, but a plan to buy for: the Buy links above count for the batches here. */}
            {onTrade ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-soft">
                <span>Plan</span>
                <input
                  // The plan as it is used: an amount left over from the craft box above the queue's limit shows capped.
                  value={asked > QUEUE_LIMIT ? String(QUEUE_LIMIT) : amount}
                  onChange={(e) => {
                    const typed = e.target.value.replace(/[^0-9]/g, "").slice(0, 7);
                    setAmount(typed === "" ? "" : String(Math.min(QUEUE_LIMIT, Number(typed))));
                  }}
                  inputMode="numeric"
                  aria-label="How many batches to plan for"
                  className="h-7 w-20 rounded border border-rule bg-panel px-2 font-mono text-[14px] tabular-nums text-ink focus:border-forest focus:outline-none"
                />
                <span>
                  {plan === 1 ? "batch" : "batches"}
                  {recipe.output.quantity > 1 && plan > 0 ? ` → ${(plan * recipe.output.quantity).toLocaleString()} ${name}` : ""}: the Buy links above
                  count what it takes.
                </span>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[14px]">
                {toQueue ? "Add to the queue" : "Make"} <span className="text-ink-soft">· the bag covers</span>{" "}
                <span className={recipe.batches ? "text-forest-deep" : "text-amber"}>{recipe.batches.toLocaleString()}</span>
                {toQueue ? <span className="text-ink-soft"> now</span> : null}
              </span>
              {(toQueue ? [10, 100, 1000] : [1, 10, 100])
                .filter((n) => toQueue || n < recipe.batches)
                .map((n) => (
                  <button
                    key={n}
                    onClick={() => setAmount(String(n))}
                    aria-pressed={chosen === n}
                    className={`h-7 rounded border px-2 font-mono text-[12px] tabular-nums ${
                      chosen === n ? "border-forest bg-forest/10 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              {recipe.batches > 0 ? (
              <button
                onClick={() => setAmount(String(recipe.batches))}
                aria-pressed={chosen === recipe.batches}
                className={`h-7 rounded border px-2 sign text-[13px] ${
                  chosen === recipe.batches
                    ? "border-forest bg-forest/10 text-forest-deep"
                    : "border-rule/70 text-ink-soft hover:border-forest"
                }`}
              >
                All {recipe.batches.toLocaleString()}
              </button>
              ) : null}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, "").slice(0, 7))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && ready) press();
                }}
                inputMode="numeric"
                aria-label="How many batches"
                className="h-8 w-24 rounded border border-rule bg-panel px-2 font-mono text-[15px] tabular-nums focus:border-forest focus:outline-none"
              />
              <span className="min-w-0 flex-1 text-[13px] text-ink-soft">
                {chosen > 0 ? (
                  <>
                    {chosen.toLocaleString()} {chosen === 1 ? "batch" : "batches"}
                    {recipe.output.quantity > 1 ? ` → ${(chosen * recipe.output.quantity).toLocaleString()} ${name}` : ""}
                    {" · "}about {duration(chosen * recipe.seconds)} · {(chosen * recipe.xp).toLocaleString()} xp
                    {asked > recipe.batches && !toQueue ? (
                      <span className="text-amber">
                        {" "}
                        · {out?.limit != null ? `room for only ${recipe.batches.toLocaleString()}` : `the bag only covers ${recipe.batches.toLocaleString()}`}
                      </span>
                    ) : null}
                    {chosen > recipe.batches && toQueue ? (
                      <span className="text-amber"> · more than the bag covers now — fine if a craft ahead of it makes the rest</span>
                    ) : null}
                  </>
                ) : (
                  "How many batches?"
                )}
              </span>
              <button
                onClick={press}
                disabled={!ready}
                title={
                  toQueue
                    ? "Waits its turn behind the craft at work, and starts on its own"
                    : chosen > ORDER_LIMIT
                      ? `Starts now — sent to the game ${ORDER_LIMIT} at a time, with its progress and a Stop at the top of this tab`
                      : "Starts now, with its progress and a Stop at the top of this tab"
                }
                className="h-8 rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep disabled:opacity-40"
              >
                {queueBusy
                  ? "…"
                  : chosen > 0
                    ? toQueue
                      ? `Add ${chosen.toLocaleString()} to the queue`
                      : `Craft ${chosen.toLocaleString()}`
                    : "Craft"}
              </button>
            </div>
            {craftJob && toQueue ? (
              <p className="mt-1.5 text-[13px] text-ink-soft">
                Starts after{" "}
                <button onClick={() => onGo(craftJob.recipeId)} className="text-forest-deep underline-offset-2 hover:underline">
                  {craftJob.outputName}
                </button>
                {waiting ? ` and the ${waiting} waiting behind it` : ""}.
              </p>
            ) : null}
          </>
        )}
      </div>

      <LinkedRecipes
        title={`${name} goes into`}
        ids={out?.usedIn ?? []}
        book={book}
        onGo={onGo}
        empty="No recipe uses it."
      />

      <QuestsWanting quests={out?.quests ?? []} book={book} onGoItem={onGoItem} />
    </Panel>
  );
}

/**
 * The quests that want an item: what each asks and pays, and the level it takes. A quest paper or quest currency it
 * pays links to its page under Rewards; a quest this agent has delivered says so, as it wants nothing more.
 */
function QuestsWanting({ quests, book, onGoItem }: { quests: BookItem["quests"]; book: Book; onGoItem?: (itemId: string) => void }) {
  if (!quests.length) return null;
  const paid = (p: { id: string; quantity: number }) => {
    const text = `${p.quantity.toLocaleString()} ${book.items[p.id]?.name ?? cap(p.id)}`;
    return onGoItem && book.items[p.id]?.rewardOf?.length ? (
      <button onClick={() => onGoItem(p.id)} className="underline decoration-rule underline-offset-2 hover:text-forest-deep">
        {text}
      </button>
    ) : (
      text
    );
  };
  return (
    <div className="mt-4">
      <p className="mb-1.5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Wanted by quests · {quests.length}</p>
      <ul className="space-y-1">
        {quests.map((c) => (
          <li key={c.name} className={`rounded border border-rule/40 px-2.5 py-1.5 text-[14px] ${c.done ? "opacity-70" : ""}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate">{c.name}</span>
              <Pill tone={c.done ? "muted" : (book.levels[c.skill] ?? 0) < c.level ? "danger" : "muted"}>
                {cap(c.skill)} {c.level}
              </Pill>
            </div>
            <p className="text-[13px] text-ink-soft">
              {c.need} wanted at {c.where} · pays{" "}
              {c.pays
                ? c.pays.map((p, n) => (
                    <span key={p.id}>
                      {n ? " + " : ""}
                      {paid(p)}
                    </span>
                  ))
                : c.reward}{" "}
              and {c.xp.toLocaleString()} xp
              {c.done ? <span className="text-forest-deep"> · delivered — a quest pays once</span> : null}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A quest reward: a quest paper or quest currency, which only a quest gives — no recipe makes it and no source turns
 * it up. The quest that gives it (what it asks, where, at what level, and whether this agent has delivered it: a
 * quest pays once), the quest that takes it, and what is still to come from other agents when that asks for more
 * than this agent's quests give — as the Mines District Safety Docket's does: 1 from its quest, 2 asked
 * (2026-12-14, 12 of the 34 rewards are so).
 */
function RewardDetail({
  id,
  book,
  status,
  onGo,
  onGoItem,
  back = null,
  onTrade,
  onInventory,
}: {
  onInventory?: (itemId: string) => void;
  id: string;
  book: Book;
  status: RStatus;
  onGo: (recipeId: string) => void;
  onGoItem: (itemId: string) => void;
  /** The way back to the Trade tab, as it was. */
  back?: Omit<TradeAsk, "nonce"> | null;
  onTrade?: OnTrade;
}) {
  const it = book.items[id];
  const label = "mb-1.5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft";
  const dt = "font-mono text-[11px] uppercase leading-5 tracking-[0.12em] text-ink-soft";
  // An item named in a quest: a link to its page — the recipe that makes it, where it is gathered, or its quest.
  const link = (x: { id: string; quantity: number }, withHave = false) => {
    const o = book.items[x.id];
    const text = `${x.quantity.toLocaleString()} ${o?.name ?? cap(x.id)}`;
    const to = x.id === id || x.id === "crystal" ? null : o?.madeBy ? () => onGo(o.madeBy!) : o?.gathered.length || o?.rewardOf?.length ? () => onGoItem(x.id) : null;
    const have = withHave ? (
      <span className={`font-mono text-[12px] tabular-nums ${(o?.have ?? 0) >= x.quantity ? "text-forest-deep" : "text-amber"}`}>
        {" "}
        (have {(o?.have ?? 0).toLocaleString()})
      </span>
    ) : null;
    return (
      <span key={x.id}>
        {to ? (
          <button onClick={to} className="underline decoration-rule underline-offset-2 hover:text-forest-deep">
            {text}
          </button>
        ) : (
          <span className={x.id === id ? "text-ink" : ""}>{text}</span>
        )}
        {have}
      </span>
    );
  };
  // What the next quest that takes it asks, against what this agent holds and its quests can still give: a quest pays
  // once, so the rest has to come from other agents.
  const taker = it.quests.find((q) => !q.done);
  const toCome = it.rewardOf.filter((g) => !g.done).reduce((n, g) => n + g.quantity, 0);
  const more = taker ? taker.need - it.have - toCome : 0;
  return (
    <Panel
      title="Quest reward"
      subtitle={status === "done" ? "Its quest is delivered — a quest pays once" : "Given by a quest, not crafted or gathered"}
      right={
        back && onTrade ? (
          <button type="button" onClick={() => onTrade(back)} className={mini} title="Back to the Trade tab, as it was">
            ← Trade
          </button>
        ) : null
      }
    >
      <div className="flex items-start gap-4">
        <ItemSprite icon={it.icon} name={it.name} size={72} />
        <div className="min-w-0 flex-1">
          <p className="text-[18px] leading-tight">{it.name}</p>
          <p className="mt-0.5 text-[14px] text-ink-soft">
            {cap(it.category)} · <InBag have={it.have} onOpen={onInventory ? () => onInventory(id) : undefined} />
            {it.limit != null ? ` · carry ${it.limit} at most` : ""}
          </p>
          <p className="text-[14px] text-ink-soft">
            {it.sellsFor
              ? `${it.sellsTo ?? "A merchant"} pays ${+it.sellsFor.toFixed(2)} crystal each after the ${SALE_FEE_PERCENT}% fee`
              : "No merchant buys it"}
            {it.buyFor ? ` · ${it.buyFor.merchant} sells one for ${+it.buyFor.price.toFixed(2)} crystal` : ""}
          </p>
          <AgentMarket itemId={id} item={it} book={book} onTrade={onTrade} from={{ itemId: id, label: it.name }} />
        </div>
      </div>

      <div className="mt-4">
        <p className={label}>Given by · {it.rewardOf.length}</p>
        <ul className="space-y-2">
          {it.rewardOf.map((g) => {
            const level = book.levels[g.skill] ?? 0;
            const locked = level < g.level;
            return (
              <li key={g.quest} className="rounded border border-rule/50 bg-panel-2/25 p-3">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-[15px] leading-tight">{g.quest}</span>
                  <span className="ml-auto">
                    <Pill tone={g.done ? "muted" : locked ? "danger" : "muted"}>
                      {cap(g.skill)} {g.level}
                    </Pill>
                  </span>
                </div>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13.5px] leading-snug">
                  <dt className={dt}>You</dt>
                  <dd className={g.done ? "text-forest-deep" : locked ? "text-danger" : ""}>
                    {cap(g.skill)} {level}
                    {g.done
                      ? " · delivered: a quest pays once, so no more from it"
                      : locked
                        ? ` — ${g.level - level} to go`
                        : " · not yet delivered"}
                  </dd>
                  <dt className={dt}>Where</dt>
                  <dd>{g.where}</dd>
                  <dt className={dt}>Hand in</dt>
                  <dd>
                    {g.asks.map((a, n) => (
                      <span key={a.id}>
                        {n ? " + " : ""}
                        {link(a, !g.done)}
                      </span>
                    ))}
                  </dd>
                  <dt className={dt}>Pays</dt>
                  <dd>
                    {[{ id, quantity: g.quantity }, ...g.also].map((p, n) => (
                      <span key={p.id}>
                        {n ? " + " : ""}
                        {link(p)}
                      </span>
                    ))}
                    <span className="text-ink-soft"> · {g.xp.toLocaleString()} xp</span>
                  </dd>
                </dl>
              </li>
            );
          })}
        </ul>
      </div>

      {taker && more > 0 ? (
        <p className="mt-3 rounded border border-amber/40 bg-amber/5 px-3 py-2 text-[13.5px] leading-snug">
          {taker.name} asks {taker.need}; this agent has {it.have.toLocaleString()}
          {toCome ? ` and its quest still gives ${toCome}` : it.rewardOf.length ? ", and its quest is delivered" : ""}. A quest pays once, so{" "}
          {more} more has to come from other agents — bought on the Trade tab, or sent by one of ours that has done the quest.
        </p>
      ) : null}

      {it.usedIn.length ? <LinkedRecipes title={`${it.name} goes into`} ids={it.usedIn} book={book} onGo={onGo} per={id} empty="No recipe uses it." /> : null}

      <QuestsWanting quests={it.quests} book={book} onGoItem={onGoItem} />
    </Panel>
  );
}

/**
 * A gathered material: no recipe and nothing to craft, but every source that
 * gives it — and the rare finds it turns up — the enemies that drop it, what
 * merchants pay, the recipes it goes into and the quests that want it.
 */
function MaterialDetail({
  id,
  book,
  status,
  onGo,
  onGoItem,
  back = null,
  onTrade,
  onInventory,
}: {
  onInventory?: (itemId: string) => void;
  id: string;
  book: Book;
  status: MStatus;
  onGo: (recipeId: string) => void;
  onGoItem: (itemId: string) => void;
  /** The way back to the Trade tab, as it was. */
  back?: Omit<TradeAsk, "nonce"> | null;
  onTrade?: OnTrade;
}) {
  const it = book.items[id];
  const regular = it.gathered.filter((g) => g.chance === null);
  const rare = it.gathered.filter((g) => g.chance !== null);
  const label = "mb-1.5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft";
  // Some drop from thirty kinds of enemy at the same odds: the first few, and the rest on asking.
  const [allDrops, setAllDrops] = useState(false);
  const drops = allDrops ? it.drops : it.drops.slice(0, 6);
  return (
    <Panel
      title="Material"
      subtitle={status === "rare" ? "A rare find while gathering" : "Gathered, not crafted"}
      right={
        back && onTrade ? (
          <button type="button" onClick={() => onTrade(back)} className={mini} title="Back to the Trade tab, as it was">
            ← Trade
          </button>
        ) : null
      }
    >
      <div className="flex items-start gap-4">
        <ItemSprite icon={it.icon} name={it.name} size={72} />
        <div className="min-w-0 flex-1">
          <p className="text-[18px] leading-tight">{it.name}</p>
          <p className="mt-0.5 text-[14px] text-ink-soft">
            {cap(it.category)} · <InBag have={it.have} onOpen={onInventory ? () => onInventory(id) : undefined} />
            {it.limit != null ? ` · carry ${it.limit} at most` : ""}
          </p>
          <p className="text-[14px] text-ink-soft">
            {it.sellsFor
              ? `${it.sellsTo ?? "A merchant"} pays ${+it.sellsFor.toFixed(2)} crystal each after the ${SALE_FEE_PERCENT}% fee`
              : "No merchant buys it"}
            {it.buyFor ? ` · ${it.buyFor.merchant} sells one for ${+it.buyFor.price.toFixed(2)} crystal` : ""}
          </p>
          <AgentMarket itemId={id} item={it} book={book} onTrade={onTrade} from={{ itemId: id, label: it.name }} />
          {it.effects.length ? (
            <ul className="mt-1 space-y-0.5 text-[14px] text-forest-deep">
              {it.effects.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {regular.length ? (
        <div className="mt-4">
          <p className={label}>Gathered from · {regular.length}</p>
          <ul className="space-y-2">
            {regular.map((g) => (
              <SourceCard key={g.sourceId} entry={g} itemId={id} book={book} onGoItem={onGoItem} />
            ))}
          </ul>
        </div>
      ) : null}

      {rare.length ? (
        <div className="mt-4">
          <p className={label}>Found while gathering · {rare.length}</p>
          <ul className="space-y-2">
            {rare.map((g) => (
              <SourceCard key={g.sourceId} entry={g} itemId={id} book={book} onGoItem={onGoItem} />
            ))}
          </ul>
        </div>
      ) : null}

      {it.drops.length ? (
        <div className="mt-4">
          <p className={label}>Dropped by · {it.drops.length}</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {drops.map((d) => (
              <li key={`${d.enemy}|${d.level}|${d.where}|${d.chance}|${d.quantity}`} className="flex items-baseline gap-2 rounded border border-rule/40 px-2.5 py-1 text-[14px]">
                <span className="min-w-0 flex-1 truncate">
                  {d.enemy}
                  {d.count > 1 ? <span className="font-mono text-[12px] text-ink-soft tabular-nums"> ×{d.count}</span> : null}{" "}
                  <span className="text-[13px] text-ink-soft">· lv {d.level} · {d.where}</span>
                </span>
                <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink-soft">
                  {d.quantity > 1 ? `${d.quantity} · ` : ""}
                  {d.chance}% a kill
                </span>
              </li>
            ))}
          </ul>
          {it.drops.length > drops.length || allDrops ? (
            <button onClick={() => setAllDrops((v) => !v)} className="mt-1 text-[13px] text-forest-deep underline-offset-2 hover:underline">
              {allDrops ? "Show fewer" : `Show all ${it.drops.length}`}
            </button>
          ) : null}
        </div>
      ) : null}

      <LinkedRecipes
        title={`${it.name} goes into`}
        ids={it.usedIn}
        book={book}
        onGo={onGo}
        per={id}
        empty={it.quests.length ? "No recipe uses it — the quests below want it." : "No recipe uses it."}
      />

      <QuestsWanting quests={it.quests} book={book} onGoItem={onGoItem} />
    </Panel>
  );
}

/**
 * One source of a material: whether the agent's level reaches it, where its
 * nodes are and how many are free, what a pull gives and asks, how long a node
 * lasts, the tool that speeds it, and what else it turns up — each a link.
 */
function SourceCard({
  entry,
  itemId,
  book,
  onGoItem,
}: {
  entry: Gathered;
  itemId: string;
  book: Book;
  onGoItem: (itemId: string) => void;
}) {
  const s = book.sources[entry.sourceId];
  if (!s) return null;
  const level = book.levels[s.skill] ?? 0;
  const locked = level < s.level;
  const nameOf = (id: string) => book.items[id]?.name ?? cap(id);
  const rares = s.rare.filter((r) => r.id !== itemId);
  // Live, from the game: level-locked says nothing more worth saying.
  const live = locked
    ? null
    : s.gameSays
      ? `The game says: ${s.gameSays}`
      : s.nodes
        ? s.free
          ? `${s.free.toLocaleString()} of ${s.nodes.toLocaleString()} nodes free now`
          : `all ${s.nodes.toLocaleString()} nodes taken — the game waits for one`
        : null;
  const best = s.tool?.held[0];
  const link = (id: string, text: string) =>
    id === itemId ? (
      <span key={id} className="text-ink">
        {text}
      </span>
    ) : (
      <button key={id} onClick={() => onGoItem(id)} className="underline decoration-rule underline-offset-2 hover:text-forest-deep">
        {text}
      </button>
    );
  return (
    <li className="rounded border border-rule/50 bg-panel-2/25 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[15px] leading-tight">{s.name}</span>
        {entry.chance !== null ? (
          <span className="font-mono text-[12px] tabular-nums text-amber">
            {entry.chance}% of pulls · about 1 in {Math.max(1, Math.round(100 / entry.chance))}
          </span>
        ) : null}
        <span className="ml-auto">
          <Pill tone={locked ? "danger" : "muted"}>
            {cap(s.skill)} {s.level}
          </Pill>
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13.5px] leading-snug">
        <dt className="font-mono text-[11px] uppercase leading-5 tracking-[0.12em] text-ink-soft">You</dt>
        <dd className={locked ? "text-danger" : ""}>
          {cap(s.skill)} {level}
          {locked ? ` — ${s.level - level} to go` : ""}
          {live ? <span className="text-ink-soft"> · {live}</span> : null}
        </dd>
        <dt className="font-mono text-[11px] uppercase leading-5 tracking-[0.12em] text-ink-soft">Where</dt>
        <dd>{s.where.length ? s.where.join(", ") : <span className="text-ink-soft">No node of it in the live feed</span>}</dd>
        <dt className="font-mono text-[11px] uppercase leading-5 tracking-[0.12em] text-ink-soft">A pull</dt>
        <dd>
          {s.outputs.map((o, n) => (
            <span key={o.id}>
              {n ? ", " : ""}
              {link(o.id, `${o.quantity} ${nameOf(o.id)}`)}
            </span>
          ))}
          <span className="text-ink-soft">
            {" "}
            · {pullTime(s.seconds)} · {s.xp.toLocaleString()} xp
          </span>
        </dd>
        <dt className="font-mono text-[11px] uppercase leading-5 tracking-[0.12em] text-ink-soft">A node</dt>
        <dd>
          {s.uses ? `${s.uses} pulls, then back in ${duration(s.regrowSeconds)}` : `Back in ${duration(s.regrowSeconds)} once worked out`}
        </dd>
        {s.tool ? (
          <>
            <dt className="font-mono text-[11px] uppercase leading-5 tracking-[0.12em] text-ink-soft">Tool</dt>
            <dd>
              {best ? (
                <>
                  {best.name}: +{best.work}% speed, +{best.yield}% yield
                  {(book.levels[s.skill] ?? 0) < best.level ? (
                    <span className="text-danger"> (needs {cap(s.skill)} {best.level})</span>
                  ) : null}
                </>
              ) : (
                <span className="text-ink-soft">A {s.tool.type.toLowerCase()} speeds it — none in the bag</span>
              )}
            </dd>
          </>
        ) : null}
      </dl>
      {rares.length ? (
        <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
          {entry.chance !== null ? "Other rare finds: " : "Rare finds: "}
          {rares.map((r, n) => (
            <span key={r.id}>
              {n ? " · " : ""}
              {link(r.id, nameOf(r.id))} {r.chance}%
            </span>
          ))}
        </p>
      ) : null}
    </li>
  );
}

/** One line of the spec card: a small picture, what it is, and a note that wraps. */
function Spec({ icon, term, value, note, bad }: { icon: ReactNode; term: string; value: string; note?: string; bad?: boolean }) {
  return (
    <div className="flex gap-2.5">
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded border ${bad ? "border-danger/40 bg-danger/10 text-danger" : "border-forest/30 bg-forest/10 text-forest-deep"}`}
      >
        {icon}
      </span>
      <div className="min-w-0">
        <dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft">{term}</dt>
        <dd className={`text-[15px] leading-tight ${bad ? "text-danger" : ""}`}>{value}</dd>
        {note ? <dd className="mt-0.5 text-[13.5px] leading-snug text-ink-soft">{note}</dd> : null}
      </div>
    </div>
  );
}

/**
 * A workstation, as the game draws it: one frame of the game's own sheet,
 * loaded from midnight.city, at its natural size so the pixels stay sharp.
 */
function StationSprite({ art, name }: { art: StationArt | null; name: string }) {
  if (!art) {
    return (
      <span aria-hidden="true" className="flex h-16 w-16 shrink-0 items-center justify-center rounded border border-rule/50 bg-panel text-ink-soft">
        <BenchIcon />
      </span>
    );
  }
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className="block shrink-0 rounded bg-panel/60"
      style={{
        width: art.w,
        height: art.h,
        backgroundImage: `url(${art.url})`,
        backgroundSize: `${art.sheetW}px ${art.sheetH}px`,
        backgroundPosition: `-${art.x}px -${art.y}px`,
        imageRendering: "pixelated",
      }}
    />
  );
}


/**
 * "3,106 in the bag", as a link to the Inventory tab opening the item there —
 * what it is for, and who else of ours carries how many — when the tab can be
 * reached; plain words when not. The user, 2026-12-11: "a link back to
 * inventory from recipe. Goes to inventory and selects the item."
 */
function InBag({ have, onOpen }: { have: number; onOpen?: () => void }) {
  const words = `${have.toLocaleString()} in the bag`;
  if (!onOpen) return <>{words}</>;
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Open it on the Inventory tab: what it is for, and who else of ours carries it"
      className="text-forest-deep underline decoration-forest/50 underline-offset-2 hover:decoration-forest"
    >
      {words} ↗
    </button>
  );
}

/**
 * The item on the agents' public market, read with the book: so many other
 * agents selling it from the lowest ask (what a buyer pays), so many buying it
 * up to the top bid (what a seller gets, after the trade's fee on crystal), in
 * crystal each; then the way to the Trade tab, to buy it, sell what the bag
 * holds or see the offers. Only for an item that can be traded. The links stay
 * when the market could not be read in time: the Trade tab reads it itself.
 */
function AgentMarket({
  itemId,
  item,
  book,
  onTrade,
  from,
}: {
  itemId: string;
  item: BookItem | undefined;
  book: Book;
  onTrade?: OnTrade;
  from: TradeAsk["from"];
}) {
  if (!onTrade || !item?.tradable || itemId === "crystal") return null;
  const m = item.market;
  const read = book.marketReadAtMs;
  // A read kept from before, when a fresh one was slow: said with its age.
  const age = read === null ? 0 : Math.floor((book.builtAtMs - read) / 60_000);
  const link = "text-forest-deep underline decoration-forest/50 underline-offset-2 hover:decoration-forest";
  return (
    <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[14px] text-ink-soft">
      <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Agents</span>
      {read === null ? (
        <span>the market could not be read just now</span>
      ) : (
        <span>
          {m?.sellers ? (
            <>
              {m.sellers} selling from <span className="font-mono text-ink tabular-nums">{num(m.lowAsk ?? 0)}</span>
            </>
          ) : (
            "none selling"
          )}
          {" · "}
          {m?.buyers ? (
            <>
              {m.buyers} buying, paying up to <span className="font-mono text-ink tabular-nums">{num(m.topBid ?? 0)}</span> after the fee
            </>
          ) : (
            "none buying"
          )}
          {m ? " · crystal each" : ""}
          {age >= 1 ? ` · read ${age} min ago` : ""}
        </span>
      )}
      <button
        type="button"
        onClick={() => onTrade({ itemId, go: "buy", from })}
        title={`Start an offer buying ${item.name} with crystal, at the top bid, else the lowest ask, for you to size${
          m?.sellers ? `; the sellers listed first, cheapest first, to take one as it stands` : ""
        }`}
        className={link}
      >
        Buy ↗
      </button>
      {item.have > 0 ? (
        <button
          type="button"
          onClick={() => onTrade({ itemId, go: "sell", quantity: item.have, from })}
          title={`Start an offer selling it to other agents: as many as the best offer for it trades, at its price; with none, all ${item.have.toLocaleString()} it holds, at what a merchant pays or for you to price`}
          className={link}
        >
          Sell ↗
        </button>
      ) : null}
      <button type="button" onClick={() => onTrade({ itemId, go: "look", from })} title={`Every open offer with ${item.name}, in the Trade Hall`} className={link}>
        Offers ↗
      </button>
    </p>
  );
}

/**
 * One material: the count asked and the count held, and where more comes
 * from — the recipe that makes it, or where it is gathered — as a link to
 * that recipe or to the material's own page.
 */
function Material({
  id,
  quantity,
  item,
  book,
  onGo,
  onGoItem,
  planned = 1,
  onTrade,
  from,
}: {
  id: string;
  quantity: number;
  item: BookItem | undefined;
  book: Book;
  onGo: (recipeId: string) => void;
  onGoItem: (itemId: string) => void;
  /** The batches in the amount box: what a purchase is counted for. */
  planned?: number;
  onTrade?: OnTrade;
  /** The way back to this recipe from the Trade tab. */
  from?: TradeAsk["from"];
}) {
  const have = item?.have ?? 0;
  const short = have < quantity;
  const maker = item?.madeBy ? book.recipes.find((r) => r.id === item.madeBy) : undefined;
  const gathered = item?.gathered.filter((g) => g.chance === null) ?? [];
  // What the batches in the box need beyond what the bag holds: to buy from other agents, if it can be traded.
  const toBuy = quantity * planned - have;
  const name = item?.name ?? cap(id);
  // Crystal is what buys it: never bought itself.
  const buyable = !!onTrade && !!item?.tradable && id !== "crystal" && toBuy > 0;
  const marketAge = book.marketReadAtMs === null ? 0 : Math.floor((book.builtAtMs - book.marketReadAtMs) / 60_000);
  return (
    <li className="rounded border border-rule/40 px-2.5 py-1.5">
      <div className="flex items-center gap-2">
        <ItemSprite icon={item?.icon ?? null} name={item?.name ?? id} size={24} />
        {maker || item?.gathered.length ? (
          <button
            onClick={() => (maker ? onGo(maker.id) : onGoItem(id))}
            title={maker ? `Open ${maker.name}` : `Where ${name} is gathered, and what else uses it`}
            className="min-w-0 truncate text-left text-[15px] underline decoration-rule underline-offset-2 hover:text-forest-deep"
          >
            {quantity} × {name}
          </button>
        ) : (
          <span className="min-w-0 truncate text-[15px]">
            {quantity} × {name}
          </span>
        )}
        {buyable ? (
          <button
            type="button"
            onClick={() => onTrade({ itemId: id, go: "buy", quantity: toBuy, from })}
            title={`Buy ${toBuy.toLocaleString()} ${name} from other agents: with the ${have.toLocaleString()} in the bag, enough for ${planned.toLocaleString()} ${planned === 1 ? "batch" : "batches"}${
              book.marketReadAtMs === null
                ? ""
                : `${
                    item.market?.sellers
                      ? ` · ${item.market.sellers} ${item.market.sellers === 1 ? "was" : "were"} selling from ${num(item.market.lowAsk ?? 0)} crystal each`
                      : " · nobody was selling it"
                  } when the market was read${marketAge >= 1 ? ` (${marketAge} min ago)` : ""}${item.market?.sellers ? "" : ": a buy offer asks for it"}`
            }`}
            className="ml-auto shrink-0 text-[13px] text-forest-deep underline decoration-forest/50 underline-offset-2 hover:decoration-forest"
          >
            Buy {toBuy.toLocaleString()} ↗
          </button>
        ) : null}
        <span className={`${buyable ? "" : "ml-auto"} shrink-0 font-mono text-[13px] tabular-nums ${short ? "text-amber" : "text-forest-deep"}`}>
          {short ? `short ${(quantity - have).toLocaleString()} · ` : ""}have {have.toLocaleString()}
        </span>
      </div>
      <p className="mt-0.5 pl-8 text-[13px] text-ink-soft">
        {maker ? (
          <>
            Made by {maker.name} — {cap(maker.skill)} {maker.requiredLevel}
            {(book.levels[maker.skill] ?? 0) < maker.requiredLevel ? (
              <span className="text-danger"> (you {book.levels[maker.skill] ?? 0})</span>
            ) : null}
          </>
        ) : gathered.length ? (
          gathered
            .slice(0, 3)
            .map(
              (g) =>
                `${g.source} — ${cap(g.skill)} ${g.level}${g.where.length ? ` · ${g.where.slice(0, 2).join(", ")}` : ""}`,
            )
            .join("  ·  ")
        ) : item?.quests.length ? (
          "Not gathered or made — only earned or bought"
        ) : (
          "Not gathered or made by any recipe"
        )}
      </p>
    </li>
  );
}

function LinkedRecipes({
  title,
  ids,
  book,
  onGo,
  empty,
  per,
}: {
  title: string;
  ids: string[];
  book: Book;
  onGo: (recipeId: string) => void;
  empty: string;
  /** An item whose count a batch of each takes, shown beside it. */
  per?: string;
}) {
  const recipes = ids
    .map((id) => book.recipes.find((r) => r.id === id))
    .filter((r): r is BookRecipe => r !== undefined)
    .sort((a, b) => a.requiredLevel - b.requiredLevel);
  return (
    <div className="mt-4">
      <p className="mb-1.5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">
        {title}
        {recipes.length ? ` · ${recipes.length}` : ""}
      </p>
      {recipes.length ? (
        <ul className="grid gap-1 sm:grid-cols-2">
          {recipes.map((r) => {
            const out = book.items[r.output.id];
            const locked = (book.levels[r.skill] ?? 0) < r.requiredLevel;
            const each = per ? r.inputs.find((i) => i.id === per)?.quantity : undefined;
            return (
              <li key={r.id}>
                <button
                  onClick={() => onGo(r.id)}
                  title={each ? `${each} a batch` : undefined}
                  className="flex w-full items-center gap-2 rounded border border-rule/40 px-2 py-1 text-left hover:border-forest"
                >
                  <ItemSprite icon={out?.icon ?? null} name={out?.name ?? r.name} size={22} />
                  <span className="min-w-0 flex-1 truncate text-[14px]">{out?.name ?? r.name}</span>
                  {each ? <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink-soft">×{each}</span> : null}
                  <span className={`shrink-0 font-mono text-[12px] ${locked ? "text-danger" : "text-ink-soft"}`}>
                    {cap(r.skill)} {r.requiredLevel}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[14px] text-ink-soft">{empty}</p>
      )}
    </div>
  );
}

/**
 * The craft queue at work, in the Make box of what it is making: how far
 * along, what is left, and a Stop. The count comes from the bag — what
 * actually got made — so it can trail the orders sent, never lead them.
 */
function QueueProgress({ job, xpPerBatch, stopping, onStop }: { job: CraftJob; xpPerBatch: number; stopping: boolean; onStop: () => void }) {
  // Settled orders plus whatever of the current one has landed, counted on
  // between reads; the bar and the time left count the batch at work in part.
  const { made, progress } = useLiveMade(job);
  const left = Math.max(0, job.target - made);
  const orders = Math.ceil(left / ORDER_LIMIT);
  return (
    <div>
      <div className="flex items-center gap-2">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${job.order?.walking ? "border border-amber" : "animate-pulse bg-forest"}`}
          aria-hidden="true"
        />
        <span className="text-[14px]">{job.order?.walking ? "Walking to the bench" : "Crafting"}</span>
        <span className="font-mono text-[14px] tabular-nums">
          {made.toLocaleString()} <span className="text-ink-soft">/ {job.target.toLocaleString()}</span>
        </span>
        <span className="min-w-0 flex-1 text-[13px] leading-snug text-ink-soft">
          {left ? `· ${duration(Math.max(0, job.target - progress) * job.secondsPerBatch)} left` : "· finishing"}
          {left && xpPerBatch ? ` · ${(left * xpPerBatch).toLocaleString()} xp to go` : ""}
          {orders > 1 ? ` · ${orders} orders to go` : ""}
        </span>
        <button
          onClick={onStop}
          disabled={stopping}
          className="h-7 shrink-0 rounded border border-danger/60 px-3 sign text-[13px] text-danger disabled:opacity-40"
        >
          {stopping ? "…" : "Stop"}
        </button>
      </div>
      <div className="mt-2">
        <Meter value={progress} max={Math.max(1, job.target)} tone="forest" />
      </div>
      <p className="mt-1.5 text-[12px] text-ink-soft">
        {job.outputPerBatch > 1 ? `${(made * job.outputPerBatch).toLocaleString()} ${job.outputName} so far · ` : ""}
        Work and the load switches stand aside until it ends.
      </p>
    </div>
  );
}
