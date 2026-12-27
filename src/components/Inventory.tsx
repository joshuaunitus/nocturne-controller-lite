"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { FleetBags } from "@/lib/mcity/fleet-bags";
import type { BookPage, ItemIcon, ItemInfo, ItemLogLine, RecipeUse, ToolInfo, WornSlot } from "@/lib/mcity/item-info";
import type { AgentSnapshot } from "@/lib/mcity/snapshot";
import { SALE_FEE_PERCENT } from "@/lib/mcity/sale-fee";
import { readJson } from "@/lib/http";
import { titleCase as cap } from "@/lib/text";
import { Empty, Panel, Pill, SpriteIcon } from "./primitives";
import { CRYSTAL, num } from "./trade/bits";
import { Across, type PayWith, type SendPlan } from "./inventory/Across";
import { GearCard } from "./inventory/GearCard";
import { ItemSprite } from "./inventory/ItemSprite";
import { ToolsCard } from "./inventory/ToolsCard";

// The Crafting tab, the recipe book and the logs draw items with it.
export { ItemSprite };

/**
 * The bag, with what everything is for, who else of ours carries it, and what
 * has come and gone.
 *
 * Across the top, three cards: the bag and the crystal in one, every gear slot
 * (each a dropdown of what is worn and the bag's pieces for it), and the tools
 * with their Keep switches. Under them the bag — this agent's, or every item
 * our agents carry — as tiles or a list, by kind, name or count, with the
 * picked item open beside it: who else of ours carries it and how many, with a
 * quick send between them through the Trade Hall; what it does, every recipe it
 * goes into (and where to get what else each needs), where more comes from, and
 * what a merchant pays. Under that, the log of what came in and went out.
 * Picking an item anywhere — a tile, a gear slot, a line of the log — opens it.
 *
 * Laid out this way on 2026-12-11. The user: "Bring gear up but condense it
 * down. Combine In the bag and Crystal's on hand… Overall Bag improvements for
 * easier navigation and cross agent reference."
 */

const POLL_MS = 20_000;

/** How categories read, and the order they come in. */
const CATEGORY_ORDER = [
  "medicine",
  "food",
  "drink",
  "raw_resource",
  "processed_material",
  "tool",
  "trade_good",
  "quest_item",
  "machine",
  "utility_equipment",
  "weapon",
  "armor",
  "clothing",
  "ammunition",
  "currency",
];
const rankOf = (c: string) => {
  const i = CATEGORY_ORDER.indexOf(c);
  return i < 0 ? CATEGORY_ORDER.length : i;
};

/** How the bag is laid out, kept per browser: sorted by kind, name or count, as tiles or a list. */
const VIEW_KEY = "inventory-view";
/** What the receiver of a send pays, kept per browser (Across.tsx). */
const PAY_KEY = "inventory-send-pay";

type Scope = "here" | "all";
type Sort = "kind" | "name" | "count";
type Layout = "tiles" | "list";
/** The result of the last press, said by what it was pressed in. */
type Note = { where: "gear" | "tools" | "item"; bad: boolean; text: string };
type Outcome = { status: "confirmed" | "pending" | "failed"; detail: string; offerId?: string };

/** An item another tab asked this one to open — the recipe book's "in the bag ↗" — new each time it is asked. */
export interface BagAsk {
  itemId: string;
  nonce: number;
}

/** One item in the bag as shown: this agent's count, our other agents', and all that is known of it here. */
interface BagRow {
  id: string;
  name: string;
  icon: ItemIcon | null;
  category: string;
  /** In this bag. */
  here: number;
  /** In our other agents' bags, all together. */
  others: number;
  /** How many of our other agents hold some. */
  holders: number;
  /** What it is for: for an item in this bag only. */
  info: ItemInfo | null;
}

/** "9,379", "12k". */
const short = (n: number) => (n >= 10_000 ? `${Math.floor(n / 1000)}k` : n.toLocaleString());

/** An action for one agent, through the control route; its outcome, or an error saying why it was not sent. */
async function postAction(agentId: string, action: Record<string, unknown>): Promise<Outcome> {
  const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "action", action }),
  });
  const data = await readJson(res);
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
  return data as Outcome;
}

export function Inventory({
  agentId,
  snap,
  onOpenRecipe,
  ask = null,
  onAsked,
  onTrade,
  onOpenBook,
}: {
  agentId: string;
  snap: AgentSnapshot;
  /** Open this recipe in the Crafting tab's recipe book. */
  onOpenRecipe?: (recipeId: string) => void;
  /** An item to open on arrival, sent from the recipe book. */
  ask?: BagAsk | null;
  /** Told once the asked item is open, so the ask is let go. */
  onAsked?: () => void;
  /** Open the Trade tab's hall on this item. */
  onTrade?: (itemId: string) => void;
  /** Open this item's page in the Crafting tab's recipe book: the recipe that makes it, or where it is gathered. */
  onOpenBook?: (itemId: string) => void;
}) {
  /** A live event holds the agent: the game takes no ordinary action, so none is offered (the server refuses one too). */
  const locked = snap.eventLocked;
  const [items, setItems] = useState<ItemInfo[] | null>(null);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [gear, setGear] = useState<WornSlot[]>([]);
  const [log, setLog] = useState<ItemLogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fleet, setFleet] = useState<FleetBags | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [category, setCategory] = useState<string>("");
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [readyOnly, setReadyOnly] = useState(false);
  const [chosenScope, setScope] = useState<Scope>("here");
  // Lite may hold keys for this one agent alone: then there is no other bag to look in or send to, and what is for
  // them — the Whose bag switch, Our agents under an item — is left out until it holds another.
  const crew = !!fleet?.agents.some((a) => a.id !== agentId);
  const scope: Scope = crew ? chosenScope : "here";
  const [sort, setSort] = useState<Sort>("kind");
  const [layout, setLayout] = useState<Layout>("tiles");
  const [pay, setPay] = useState<PayWith>("crystal");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setItems(body.items as ItemInfo[]);
      setTools((body.tools as ToolInfo[] | undefined) ?? []);
      setGear((body.worn as WornSlot[] | undefined) ?? []);
      setLog((body.log as ItemLogLine[] | undefined) ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the bag");
    }
  }, [agentId]);

  /** Every bag of ours; `fresh` names agents to read again now, whatever the age of their last read. */
  const loadFleet = useCallback(async (fresh: string[] = []) => {
    try {
      const res = await fetch(`/api/bags${fresh.length ? `?fresh=${fresh.map(encodeURIComponent).join(",")}` : ""}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setFleet(body as FleetBags);
      setFleetError(null);
    } catch (err) {
      setFleetError(err instanceof Error ? err.message : "The other bags could not be read");
    }
  }, []);

  // An item another agent's bag sent this one to (Our agents → a name): `?item=` in the address, taken once and
  // cleared. Held in a ref, so the effect's second run in development (Strict Mode) opens it again.
  const askedItem = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (askedItem.current === undefined) {
      const url = new URL(window.location.href);
      askedItem.current = url.searchParams.get("item");
      if (askedItem.current) {
        url.searchParams.delete("item");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }
    setItems(null);
    setLog([]);
    setPicked(askedItem.current ?? null);
    setCategory("");
    void load();
    void loadFleet();
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
      void loadFleet();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load, loadFleet]);

  // An item the recipe book sent here: opened, with any filter that would hide its tile cleared, then its tile
  // brought into view once the bag is in. After the effect above, which clears the pick on arrival.
  const [reveal, setReveal] = useState<string | null>(null);
  useEffect(() => {
    if (!ask) return;
    setPicked(ask.itemId);
    setCategory("");
    setQuery("");
    setReadyOnly(false);
    setReveal(ask.itemId);
    onAsked?.();
  }, [ask, onAsked]);
  useEffect(() => {
    if (!reveal || !items) return;
    document.querySelector<HTMLElement>(`[data-item="${CSS.escape(reveal)}"]`)?.scrollIntoView({ block: "nearest" });
    setReveal(null);
  }, [reveal, items]);

  // The layout and the way of paying, as last chosen in this browser.
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as { sort?: unknown; layout?: unknown };
      if (v.sort === "kind" || v.sort === "name" || v.sort === "count") setSort(v.sort);
      if (v.layout === "tiles" || v.layout === "list") setLayout(v.layout);
      const p = localStorage.getItem(PAY_KEY);
      if (p === "crystal" || p === "goods") setPay(p);
    } catch {
      // No storage here: the defaults.
    }
  }, []);
  const keepView = (next: { sort?: Sort; layout?: Layout }) => {
    if (next.sort) setSort(next.sort);
    if (next.layout) setLayout(next.layout);
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ sort, layout, ...next }));
    } catch {
      // Not kept; fine.
    }
  };
  const choosePay = (p: PayWith) => {
    setPay(p);
    try {
      localStorage.setItem(PAY_KEY, p);
    } catch {
      // Not kept; fine.
    }
  };

  const act = useCallback(
    async (key: string, action: Record<string, unknown>, label: string, where: Note["where"] = "item"): Promise<Outcome["status"]> => {
      setBusy(key);
      setNote(null);
      try {
        const data = await postAction(agentId, action);
        const gearChange = action.kind === "equip" || action.kind === "unequip";
        setNote(
          data.status === "failed"
            ? { where, bad: true, text: `${label} — refused: ${data.detail}` }
            : gearChange && data.status !== "confirmed"
              ? { where, bad: true, text: `${label} — the game showed no change, so it may not have gone through. Look at the slot, and press again if not.` }
              : { where, bad: false, text: `${label} — ${data.detail ?? "sent"}` },
        );
        return data.status;
      } catch (err) {
        setNote({ where, bad: true, text: err instanceof Error ? err.message : "Failed" });
        return "failed";
      } finally {
        setBusy(null);
        void load();
      }
    },
    [agentId, load],
  );

  // A craft goes through the craft queue, one batch or a hundred: it shows on the Crafting tab with how far it has
  // got and a Stop, and waits its turn behind a craft at work rather than cutting it short. Sent straight to the
  // game, a tool made here showed nowhere (2026-12-12).
  const craft = useCallback(
    async (key: string, recipeId: string, batches: number, label: string, where: Note["where"] = "item") => {
      setBusy(key);
      setNote(null);
      try {
        const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "craft-queue", recipeId, batches }),
        });
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
        setNote({
          where,
          bad: false,
          text: data.queued
            ? `${label} — added to the craft queue, after the craft at work.`
            : `${label} — started. Its progress is in the craft queue on the Crafting tab.`,
        });
      } catch (err) {
        setNote({ where, bad: true, text: err instanceof Error ? err.message : "Failed" });
      } finally {
        setBusy(null);
        void load();
      }
    },
    [agentId, load],
  );

  // The best piece for each slot that has a better one, put on one after another: each waits for the game's word
  // on the last. One the game does not confirm stops the rest: sent on regardless, a jacket never went on
  // and nobody was told (2026-12-09).
  const equipBest = useCallback(
    async (pieces: ItemInfo[]) => {
      const on: string[] = [];
      for (const it of pieces) {
        if (!it.equip) continue;
        const got = await act(`equip:${it.id}`, it.equip.action, `Equip ${it.name}`, "gear");
        if (got === "failed") return;
        if (got !== "confirmed") {
          const so = on.length ? `Equipped ${on.join(", ")}; ` : "";
          setNote({ where: "gear", bad: true, text: `${so}${it.name} did not go on — the game showed no change. Equip best stopped there; press it again.` });
          return;
        }
        on.push(it.name);
      }
      if (on.length > 1) setNote({ where: "gear", bad: false, text: `Equipped ${on.join(", ")}.` });
    },
    [act],
  );

  // Keep one of a tool: its switch adds it to the list the engine remakes.
  const keep = useCallback(
    async (tool: ToolInfo) => {
      const next = tools.filter((t) => t.kept && t.id !== tool.id).map((t) => t.id);
      if (!tool.kept) next.push(tool.id);
      setBusy(`keep:${tool.id}`);
      setNote(null);
      try {
        const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            op: "automation",
            automation: { tools: { enabled: next.length > 0, target: next.join(",") } },
          }),
        });
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
        setNote({ where: "tools", bad: false, text: tool.kept ? `No longer keeping a ${tool.name}.` : `Keeping a ${tool.name} — a new one is made when it breaks.` });
      } catch (err) {
        setNote({ where: "tools", bad: true, text: err instanceof Error ? err.message : "Failed" });
      } finally {
        setBusy(null);
        void load();
      }
    },
    [agentId, tools, load],
  );

  /**
   * A send between two of ours, the Trade Hall's way: the giver offers the item to the receiver alone, for the price
   * chosen, and the receiver accepts that very offer at once — when this server drives it; otherwise the offer waits
   * for it. When the game refuses the giver's offer (its five slots full, as seen 2026-12-11), the
   * receiver offers the price for the item instead and the giver accepts: the same goods move. Only a refusal tries
   * the other way — an offer not yet seen may still open, and two must never be open for one send. An accept the game
   * refuses has its offer withdrawn again, so a failed send does not hold one of the five slots for a day. Each step
   * waits for the game's word before the next, as the docs ask ("Submit one trade, and wait for its outcome before
   * the next one").
   */
  const send = useCallback(
    async (p: SendPlan) => {
      setBusy("send");
      setNote(null);
      const what = `${num(p.quantity)} × ${p.itemName}`;
      const price = p.pay.itemId === "crystal" ? `${num(p.pay.quantity)} crystal` : `${num(p.pay.quantity)} × ${p.pay.name}`;
      const say = (bad: boolean, text: string) => setNote({ where: "item", bad, text });
      const why = (err: unknown) => (err instanceof Error ? err.message : "it failed");
      // Who may open the offer, in turn: the giver, then the receiver. Only an agent this server drives can.
      const makers = [p.giver, p.receiver].filter((a) => a.inControl);
      const refused: string[] = [];
      try {
        for (const maker of makers) {
          const byGiver = maker.id === p.giver.id;
          const taker = byGiver ? p.receiver : p.giver;
          // How it came to be this way round, said with whatever happens next.
          const how = refused.length ? ` ${refused.join(" ")} So ${maker.name} made the offer instead.` : "";
          const terms = byGiver ? `${what} to ${taker.name} alone, for ${price}` : `${price} for ${what}, to ${taker.name} alone`;
          setProgress(refused.length ? `${p.giver.name}'s offer was refused — ${maker.name} offers instead…` : `${maker.name} opens the offer…`);
          const offer = await postAction(
            maker.id,
            byGiver
              ? { kind: "offer_trade", giveItemId: p.itemId, giveQuantity: p.quantity, wantItemId: p.pay.itemId, wantQuantity: p.pay.quantity, takerAgentId: taker.id }
              : { kind: "offer_trade", giveItemId: p.pay.itemId, giveQuantity: p.pay.quantity, wantItemId: p.itemId, wantQuantity: p.quantity, takerAgentId: taker.id },
          ).catch((err: unknown) => {
            throw new Error(`${maker.name} could not open the offer: ${why(err)}${how}`);
          });
          if (offer.status === "failed") {
            const reason = offer.detail.trim();
            refused.push(`${maker.name}'s offer was refused: ${/[.!?)]$/.test(reason) ? reason : `${reason}.`}`);
            continue;
          }
          if (offer.status !== "confirmed") {
            say(true, `${maker.name}'s offer of ${terms} has not shown on its list yet, so ${taker.name} was not asked to accept. Look at ${maker.name}'s Trade tab before pressing again.${how} ${offer.detail}`);
            return;
          }
          if (!offer.offerId) {
            say(true, `${maker.name} offered ${terms}, but the offer's id was not read back, so ${taker.name} was not asked to accept: accept it on ${taker.name}'s Trade tab.${how}`);
            return;
          }
          if (!taker.inControl) {
            say(false, `${maker.name} offered ${terms}. It waits 24 hours: accept it on ${taker.name}'s Trade tab.${how}`);
            return;
          }
          setProgress(`${taker.name} accepts…`);
          const took = await postAction(taker.id, { kind: "accept_trade", offerId: offer.offerId }).catch((err: unknown) => {
            throw new Error(`${taker.name} could not accept: ${why(err)}. ${maker.name}'s offer stays open for it 24 hours — accept or withdraw it on the Trade tab.${how}`);
          });
          if (took.status === "confirmed") {
            say(false, `${p.receiver.name} has ${what} from ${p.giver.name}, for ${price}.${how}`);
            return;
          }
          if (took.status === "failed") {
            // A send that failed: its offer is taken back rather than left holding one of the maker's five slots.
            setProgress(`Withdrawing ${maker.name}'s offer…`);
            const back = await postAction(maker.id, { kind: "cancel_trade", offerId: offer.offerId }).catch(() => null);
            say(
              true,
              `${taker.name} could not accept — refused: ${took.detail}. ${
                back?.status === "confirmed"
                  ? `${maker.name}'s offer was withdrawn again.`
                  : `${maker.name}'s offer may still be open for it: withdraw it on ${maker.name}'s Trade tab if it is not wanted.`
              }${how}`,
            );
            return;
          }
          say(true, `${taker.name}'s accept has not shown yet: ${took.detail}${how}`);
          return;
        }
        say(true, refused.length ? refused.join(" ") : `Neither ${p.giver.name} nor ${p.receiver.name} is under control here.`);
      } catch (err) {
        say(true, err instanceof Error ? err.message : "The send failed.");
      } finally {
        setBusy(null);
        setProgress(null);
        void load();
        void loadFleet([p.giver.id, p.receiver.id]);
      }
    },
    [load, loadFleet],
  );

  /** That agent's bag, at this item: the address changes in place (Back returns here), and the tab stays Inventory. */
  const openAgent = useCallback((id: string, itemId: string) => {
    window.history.pushState(null, "", `/agent/${encodeURIComponent(id)}?item=${encodeURIComponent(itemId)}`);
  }, []);

  // How much of each item our other agents carry, and how many of them carry some.
  const elsewhere = useMemo(() => {
    const m = new Map<string, { others: number; holders: number }>();
    for (const a of fleet?.agents ?? []) {
      if (a.id === agentId) continue;
      for (const [id, n] of Object.entries(a.items)) {
        if (n <= 0 || id === "crystal") continue;
        const c = m.get(id) ?? { others: 0, holders: 0 };
        c.others += n;
        c.holders += 1;
        m.set(id, c);
      }
    }
    return m;
  }, [fleet, agentId]);

  // This bag's items, and with "All agents" every other item our agents carry.
  const rows = useMemo<BagRow[]>(() => {
    const mine = (items ?? []).map((it) => ({
      id: it.id,
      name: it.name,
      icon: it.icon,
      category: it.category,
      here: it.quantity,
      ...(elsewhere.get(it.id) ?? { others: 0, holders: 0 }),
      info: it,
    }));
    if (scope === "here" || !fleet) return mine;
    const held = new Set(mine.map((r) => r.id));
    const away = [...elsewhere.entries()]
      .filter(([id]) => !held.has(id))
      .map(([id, c]) => {
        const m = fleet.items[id];
        return { id, name: m?.name ?? cap(id), icon: m?.icon ?? null, category: m?.category ?? "unknown", here: 0, ...c, info: null };
      });
    return [...mine, ...away];
  }, [items, elsewhere, scope, fleet]);

  const allKinds = useMemo(() => {
    const held = new Set((items ?? []).map((i) => i.id));
    return (items?.length ?? 0) + [...elsewhere.keys()].filter((id) => !held.has(id)).length;
  }, [items, elsewhere]);

  const shown = useCallback((r: BagRow) => (scope === "all" ? r.here + r.others : r.here), [scope]);
  const q = query.trim().toLowerCase();
  const readyCount = useMemo(() => rows.filter((r) => r.info && ready(r.info)).length, [rows]);

  const groups = useMemo(() => {
    const visible = rows.filter(
      (r) => (!q || r.name.toLowerCase().includes(q)) && (!category || r.category === category) && (!readyOnly || (r.info !== null && ready(r.info))),
    );
    if (sort !== "kind") {
      const flat = [...visible].sort(sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => shown(b) - shown(a) || a.name.localeCompare(b.name));
      return flat.length ? ([["", flat]] as [string, BagRow[]][]) : [];
    }
    const m = new Map<string, BagRow[]>();
    for (const r of visible) m.set(r.category, [...(m.get(r.category) ?? []), r]);
    for (const list of m.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return [...m.entries()].sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[0].localeCompare(b[0]));
  }, [rows, q, category, readyOnly, sort, shown]);

  // Every kind in view with its count, for the chips — counted before the chip filter, so picking one does not hide
  // the others.
  const kinds = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.category, (m.get(r.category) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[0].localeCompare(b[0]));
  }, [rows]);

  // A name not in this bag that our other agents carry: said under an empty search, with the way to them.
  const awayMatches = useMemo(() => {
    if (scope !== "here" || !q || !fleet) return 0;
    const held = new Set((items ?? []).map((i) => i.id));
    return [...elsewhere.keys()].filter((id) => !held.has(id) && (fleet.items[id]?.name ?? id).toLowerCase().includes(q)).length;
  }, [scope, q, fleet, items, elsewhere]);

  // Picking from the log or a gear slot: open it, and clear a filter that would hide its tile.
  const pick = useCallback(
    (id: string) => {
      setPicked(id);
      const r = rows.find((x) => x.id === id);
      if (!r) return;
      if (category && r.category !== category) setCategory("");
      if (q && !r.name.toLowerCase().includes(q)) setQuery("");
      if (readyOnly && !(r.info && ready(r.info))) setReadyOnly(false);
    },
    [rows, category, q, readyOnly],
  );

  // Arrows through the bag: left and right to the one before and after, up and down to the nearest in the row above
  // or below (tiles) — the next line in a list. Home and End to either end. The item stepped onto opens.
  const onBagKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-item]")];
    if (!els.length) return;
    const at = els.findIndex((el) => el === document.activeElement);
    let next: HTMLElement | null = null;
    if (e.key === "Home") next = els[0];
    else if (e.key === "End") next = els[els.length - 1];
    else if (at < 0) next = els[0];
    else if (e.key === "ArrowRight") next = els[at + 1] ?? null;
    else if (e.key === "ArrowLeft") next = els[at - 1] ?? null;
    else next = byRow(els[at], e.key === "ArrowDown" ? 1 : -1, els);
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.scrollIntoView({ block: "nearest" });
    if (next.dataset.item) setPicked(next.dataset.item);
  };

  const selected = items?.find((i) => i.id === picked) ?? null;
  const pickedAway = !selected && picked && (fleet?.items[picked] || gear.some((w) => w.item?.id === picked)) ? picked : null;
  const itemNote = note?.where === "item" ? note : null;
  const across = (id: string, name: string) =>
    fleet && !crew ? null : (
      <Across
        key={id}
        itemId={id}
        itemName={name}
        hereId={agentId}
        fleet={fleet}
        fleetError={fleetError}
        locked={locked}
        busy={busy}
        pay={pay}
        onPay={choosePay}
        progress={progress}
        onSend={(p) => void send(p)}
        onOpen={(other) => openAgent(other, id)}
      />
    );
  /** To the Trade tab's hall on the item: not for one known never to trade (bound). */
  const toHall = (id: string) => (onTrade && fleet?.items[id]?.tradable !== false ? () => onTrade(id) : undefined);
  // " · Crafted ↗" or " · Gathered ↗": the item's page in the recipe book, for an item that has one.
  const toBook = (id: string, page: BookPage | null) => (onOpenBook && page ? { page, open: () => onOpenBook(id) } : undefined);

  return (
    <div className="space-y-4">
      {/* Bag and crystal, then gear, then tools on a wide screen; on a middling one gear takes a row of its own. */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[148px_minmax(0,1fr)_252px]">
        <BagSummary items={items} crystal={snap.crystal} className="order-1" />
        <GearCard
          className="order-2 sm:order-3 sm:col-span-2 lg:order-2 lg:col-span-1"
          gear={gear}
          items={items}
          busy={busy}
          locked={locked}
          note={note?.where === "gear" ? note : null}
          onEquip={(it) => it.equip && void act(`equip:${it.id}`, it.equip.action, `Equip ${it.name}`, "gear")}
          onUnequip={(w) => void act(`unequip:${w.slot}`, { kind: "unequip", slot: w.slot }, `Unequip ${w.item?.name ?? cap(w.slot)}`, "gear")}
          onEquipBest={(pieces) => void equipBest(pieces)}
          onPick={pick}
        />
        <ToolsCard
          key={agentId}
          className="order-3 sm:order-2 lg:order-3"
          agentId={agentId}
          from={snap.automation?.tools?.from}
          agents={fleet?.agents ?? []}
          onSaved={() => void load()}
          tools={tools}
          busy={busy}
          locked={locked}
          note={note?.where === "tools" ? note : null}
          onKeep={(t) => void keep(t)}
          onMake={(t) => t.recipe && void craft(`craft:${t.recipe.id}`, t.recipe.id, 1, `Make a ${t.name}`, "tools")}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Panel
          title="Bag"
          subtitle={
            !items
              ? "Loading…"
              : scope === "all"
                ? `Everything our ${fleet?.agents.length ?? ""} agents carry · dashed: none in this bag`
                : crew
                  ? "Pick an item to see what it is for, and who else has it"
                  : "Pick an item to see what it is for"
          }
          right={
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
              placeholder="Find"
              aria-label="Find an item"
              className="h-8 w-28 rounded border border-rule bg-panel px-2 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none sm:w-40"
            />
          }
        >
          <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            {crew ? (
              <Segmented
                label="Whose bag"
                value={scope}
                onChange={setScope}
                options={[
                  ["here", "This bag", items?.length],
                  ["all", "All agents", fleet ? allKinds : undefined],
                ]}
              />
            ) : null}
            <Segmented
              label="Sort"
              value={sort}
              onChange={(s) => keepView({ sort: s })}
              options={[
                ["kind", "Kind"],
                ["name", "A–Z"],
                ["count", "Most"],
              ]}
            />
            <Segmented
              label="Show as"
              value={layout}
              onChange={(l) => keepView({ layout: l })}
              options={[
                ["tiles", "Tiles"],
                ["list", "List"],
              ]}
            />
            {readyCount ? (
              <button
                type="button"
                onClick={() => setReadyOnly((v) => !v)}
                aria-pressed={readyOnly}
                title="Only what can be done something with now: used, or crafted into something the bag and the agent's level both cover"
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 sign text-[13px] ${
                  readyOnly ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                }`}
              >
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-forest" />
                Ready now <span className="tabular-nums opacity-70">{readyCount}</span>
              </button>
            ) : null}
          </div>
          {scope === "all" && fleetError ? <p className="mb-2 text-[13px] text-danger">The other bags could not be read: {fleetError}</p> : null}
          {kinds.length > 1 ? (
            <div role="group" aria-label="Kind" className="mb-3 flex flex-wrap gap-1.5">
              {[["", rows.length] as [string, number], ...kinds].map(([c, n]) => (
                <button
                  type="button"
                  key={c || "all"}
                  onClick={() => setCategory(c)}
                  aria-pressed={category === c}
                  className={`h-7 rounded-full border px-2.5 sign text-[13px] ${
                    category === c
                      ? "border-forest bg-forest/15 text-forest-deep"
                      : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                  }`}
                >
                  {c ? cap(c) : "All"} <span className="tabular-nums opacity-70">{n}</span>
                </button>
              ))}
            </div>
          ) : null}
          {!items ? (
            <Empty>{error ?? "Loading…"}</Empty>
          ) : groups.length === 0 ? (
            <div className="py-4 text-center text-[13px] text-ink-soft">
              <p>{q ? "Nothing in the bag by that name." : readyOnly ? "Nothing to do with anything now." : "Nothing in the bag."}</p>
              {awayMatches ? (
                <button type="button" onClick={() => setScope("all")} className="mt-1.5 underline decoration-dotted hover:text-forest-deep">
                  Our other agents carry {awayMatches} by that name — look in all bags
                </button>
              ) : null}
            </div>
          ) : (
            <div onKeyDown={onBagKey} className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
              {groups.map(([cat, list]) => (
                <section key={cat || "all"}>
                  {cat && !category ? <h3 className="mb-1.5 font-mono text-[12px] uppercase tracking-[0.12em] text-bark">{cap(cat)}</h3> : null}
                  {layout === "tiles" ? (
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(80px,1fr))] gap-1.5">
                      {list.map((r) => (
                        <li key={r.id}>
                          <ItemTile row={r} count={shown(r)} picked={r.id === picked} dim={scope === "all" && r.here === 0} onPick={() => setPicked(r.id)} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="space-y-px">
                      {list.map((r) => (
                        <li key={r.id}>
                          <ItemLine row={r} picked={r.id === picked} onPick={() => setPicked(r.id)} />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          )}
        </Panel>

        {/* Beside the bag on a wide screen, held in view under the bars while
            the page scrolls (scrolling inside when taller than the window);
            underneath it on a narrow one. */}
        <div className="lg:sticky lg:top-[calc(var(--appbar-h)+var(--agenttabs-h)+3.75rem)] lg:max-h-[calc(100dvh-var(--appbar-h)-var(--agenttabs-h)-4.75rem)] lg:self-start lg:overflow-y-auto lg:rounded-md">
          {selected ? (
            <ItemDetail
              item={selected}
              elsewhere={elsewhere.get(selected.id)}
              busy={busy}
              locked={locked}
              note={itemNote}
              across={across(selected.id, selected.name)}
              onUse={() => selected.use && act(`use:${selected.id}`, selected.use.action, `Use ${selected.name}`)}
              onEquip={() =>
                selected.equip && act(`equip:${selected.id}`, selected.equip.action, `Equip ${selected.name}`)
              }
              onCraft={(r, batches) => void craft(`craft:${r.recipeId}`, r.recipeId, batches, `Craft ${batches} × ${r.name}`)}
              onOpenRecipe={onOpenRecipe}
              onTrade={toHall(selected.id)}
              onBook={toBook(selected.id, selected.book)}
            />
          ) : pickedAway ? (
            <AwayDetail
              id={pickedAway}
              fleet={fleet}
              gear={gear}
              elsewhere={elsewhere.get(pickedAway)}
              note={itemNote}
              across={(name) => across(pickedAway, name)}
              onTrade={toHall(pickedAway)}
              onBook={toBook(pickedAway, fleet?.items[pickedAway]?.book ?? gear.find((w) => w.item?.id === pickedAway)?.book ?? null)}
            />
          ) : (
            <Panel title="Item">
              <p className="text-[14px] text-ink-soft">
                Pick anything in the bag, a gear slot, or a line in the log below, to see what it does, what it goes
                into, where more comes from{crew ? ", and who else of ours carries it" : ""}.
              </p>
              <p className="mt-2 text-[13px] text-ink-soft">Arrow keys step through the bag once an item has the focus.</p>
              {itemNote ? (
                <p className={`mt-3 text-[13px] ${itemNote.bad ? "text-danger" : "text-ink-soft"}`}>{itemNote.text}</p>
              ) : null}
            </Panel>
          )}
        </div>
      </div>

      <ItemLog log={log} picked={selected} onPick={pick} />
    </div>
  );
}

/** The next tile up or down: the nearest across in the closest row that way. */
function byRow(from: HTMLElement, dir: 1 | -1, els: HTMLElement[]): HTMLElement | null {
  const r = from.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  let rowTop: number | null = null;
  for (const el of els) {
    const t = el.getBoundingClientRect().top;
    if (dir === 1 ? t > r.top + 4 : t < r.top - 4) {
      if (rowTop === null || (dir === 1 ? t < rowTop : t > rowTop)) rowTop = t;
    }
  }
  if (rowTop === null) return null;
  let best: HTMLElement | null = null;
  let bestD = Infinity;
  for (const el of els) {
    const q = el.getBoundingClientRect();
    if (Math.abs(q.top - rowTop) > 4) continue;
    const d = Math.abs(q.left + q.width / 2 - cx);
    if (d < bestD) {
      bestD = d;
      best = el;
    }
  }
  return best;
}

/** A row of pressable choices, one of them on; a count beside a choice when it has one. */
function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: [T, string, number?][];
}) {
  return (
    <span role="group" aria-label={label} className="flex rounded border border-rule/60">
      {options.map(([v, words, n]) => (
        <button
          type="button"
          key={v}
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`h-7 px-2 font-mono text-[11.5px] uppercase tracking-wider first:rounded-l last:rounded-r ${
            value === v ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
          }`}
        >
          {words}
          {n !== undefined ? <span className="ml-1 tabular-nums opacity-70">{n}</span> : null}
        </button>
      ))}
    </span>
  );
}

/** The bag's size and the crystal on hand, in one small card. */
function BagSummary({ items, crystal, className = "" }: { items: ItemInfo[] | null; crystal: number; className?: string }) {
  const count = (items ?? []).reduce((n, i) => n + i.quantity, 0);
  const term = "font-mono text-[11.5px] uppercase tracking-[0.12em] text-ink-soft";
  return (
    <dl className={`grid grid-cols-2 content-center gap-x-3 gap-y-2 rounded-md border border-rule/70 bg-panel px-3 py-2.5 sm:grid-cols-1 ${className}`}>
      <div>
        <dt className={term}>In the bag</dt>
        <dd className="text-[19px] leading-tight tabular-nums">{items ? count.toLocaleString() : "…"}</dd>
        <dd className="text-[12.5px] text-ink-soft">{items ? `${items.length} kinds` : ""}</dd>
      </div>
      <div className="sm:border-t sm:border-rule/50 sm:pt-2">
        <dt className={term}>Crystal</dt>
        <dd className="flex items-center gap-1.5 text-[19px] leading-tight tabular-nums">
          <SpriteIcon icon={CRYSTAL} size={18} />
          {crystal.toLocaleString()}
        </dd>
        <dd className="text-[12.5px] text-ink-soft">on hand</dd>
      </div>
    </dl>
  );
}

/** Something can be done with it right now: used, or crafted into something. */
const ready = (it: ItemInfo) =>
  (it.use !== null && it.use.blockedReason === null) ||
  it.usedIn.some((r) => r.level >= r.requiredLevel && r.batches > 0);

/** Who has how many, in words for a hover. */
const holdWords = (r: BagRow) =>
  `${r.name} — ${r.here ? `${r.here.toLocaleString()} in this bag` : "none in this bag"}${
    r.others ? `; ${r.others.toLocaleString()} with ${r.holders} other agent${r.holders === 1 ? "" : "s"} of ours` : ""
  }`;

function ItemTile({ row, count, picked, dim, onPick }: { row: BagRow; count: number; picked: boolean; dim: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      data-item={row.id}
      onClick={onPick}
      aria-pressed={picked}
      title={holdWords(row)}
      className={`relative flex h-full w-full flex-col items-center gap-1 rounded border px-1 pb-1.5 pt-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-forest ${
        picked
          ? "border-forest bg-forest/10"
          : dim
            ? "border-dashed border-rule/60 hover:border-forest"
            : "border-rule/50 bg-panel-2/40 hover:border-forest"
      }`}
    >
      <ItemSprite icon={row.icon} name={row.name} />
      <span className="line-clamp-2 w-full text-center text-[13px] leading-tight">{row.name}</span>
      <span className="absolute right-1 top-1 rounded bg-panel/90 px-1 font-mono text-[12px] tabular-nums text-forest-deep">{short(count)}</span>
      {/* A dot for "there is something to do with this now" — a use, or a
          recipe the bag and the agent's level both cover. */}
      {row.info && ready(row.info) ? <span aria-hidden="true" className="absolute left-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-forest" /> : null}
    </button>
  );
}

/** A line of the bag as a list: the item, how many here, how many with our other agents, and what a merchant pays. */
function ItemLine({ row, picked, onPick }: { row: BagRow; picked: boolean; onPick: () => void }) {
  const sells = row.info?.sellsFor;
  return (
    <button
      type="button"
      data-item={row.id}
      onClick={onPick}
      aria-pressed={picked}
      title={holdWords(row)}
      className={`grid w-full grid-cols-[22px_minmax(0,1fr)_4.5rem_5.5rem] items-center gap-2 rounded border px-1.5 py-1 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-forest sm:grid-cols-[22px_minmax(0,1fr)_4.5rem_5.5rem_4.5rem] ${
        picked ? "border-forest bg-forest/10" : "border-transparent hover:border-rule/70 hover:bg-panel-2/40"
      }`}
    >
      <ItemSprite icon={row.icon} name={row.name} size={22} />
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={`truncate text-[14px] ${row.here ? "" : "text-ink-soft"}`}>{row.name}</span>
        {row.info && ready(row.info) ? <span aria-label="Something to do with it now" className="h-1.5 w-1.5 shrink-0 rounded-full bg-forest" /> : null}
      </span>
      <span className={`text-right font-mono text-[13px] tabular-nums ${row.here ? "text-forest-deep" : "text-ink-soft/60"}`}>
        {row.here ? row.here.toLocaleString() : "—"}
      </span>
      <span className="truncate text-right text-[12px] text-ink-soft">
        {row.others ? `+${short(row.others)} · ${row.holders} bag${row.holders === 1 ? "" : "s"}` : ""}
      </span>
      <span className="hidden truncate text-right text-[12px] text-ink-soft sm:block" title={sells ? `A merchant pays ${+sells.perUnit.toFixed(2)} each after the fee` : undefined}>
        {sells ? `${+sells.perUnit.toFixed(2)} cr` : ""}
      </span>
    </button>
  );
}

/** How much of an item our other agents carry: pieces in all, and how many of them carry some. */
interface Elsewhere {
  others: number;
  holders: number;
}

/**
 * The picked item. Everything worth knowing at a glance comes first, together: its name, how many this bag holds and
 * how many our other agents do, what kind it is, the way to the recipe book and the Trade Hall, its numbers as tiles
 * (gear's stats and the level that wears it, what a meal or a medicine gives back, a tool's bonuses, what a merchant
 * pays), and Use or Equip. Then who of ours carries it, with the quick send, and the recipes it goes into.
 *
 * Laid out so on 2026-12-26: the key facts together at the top, in fewer words, as tiles. Where more comes from is
 * no longer a section of its own but the hover of the Crafted / Gathered button.
 */
function ItemDetail({
  item,
  elsewhere,
  busy,
  locked,
  note,
  across,
  onUse,
  onEquip,
  onCraft,
  onOpenRecipe,
  onTrade,
  onBook,
}: {
  item: ItemInfo;
  /** How much our other agents carry; absent until their bags are read. */
  elsewhere?: Elsewhere;
  busy: string | null;
  /** A live event holds the agent: no use, equip or craft. */
  locked: boolean;
  note: { bad: boolean; text: string } | null;
  /** Who else of ours carries it, with the quick send. */
  across: ReactNode;
  onUse: () => void;
  onEquip: () => void;
  onCraft: (r: RecipeUse, batches: number) => void;
  onOpenRecipe?: (recipeId: string) => void;
  /** Open the Trade tab's hall on it; absent for an item that cannot trade. */
  onTrade?: () => void;
  /** Its page in the recipe book; absent for an item with none. */
  onBook?: BookLink;
}) {
  const label = "mb-1 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft";
  const facts = factsOf(item);
  const equip = item.equip;
  // A level the agent lacks is said by its tile, in red; any other reason the game will not equip it, beside the button.
  const equipWhy = equip?.blockedReason && equip.level >= equip.requiredLevel ? equip.blockedReason : null;
  const press = "min-h-8 rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep disabled:opacity-40";
  return (
    <Panel title="Item">
      <div className="@container border-b border-rule/50 pb-3">
        <ItemHead
          icon={item.icon}
          name={item.name}
          here={item.quantity}
          elsewhere={elsewhere}
          kinds={[kindOf(item.category, equip?.slot)]}
          book={onBook}
          comesFrom={item.comesFrom}
          onTrade={onTrade}
        />

        {facts.length ? <FactTiles facts={facts} /> : null}

        {item.use || equip ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {item.use ? (
              <button
                type="button"
                onClick={onUse}
                disabled={busy !== null || locked || item.use.blockedReason !== null}
                title={item.use.blockedReason ?? undefined}
                className={press}
              >
                {busy === `use:${item.id}` ? "…" : item.use.blockedReason ?? item.use.label}
              </button>
            ) : null}
            {/* Gear: put it on. Wearing asks its own skill — often Defence or Ranged — apart from the skill that
                crafted it: its tile says which, and in red when the agent is short of it. */}
            {equip ? (
              <button
                type="button"
                onClick={onEquip}
                disabled={busy !== null || locked || equip.blockedReason !== null}
                title={equip.blockedReason ?? `Wear it in the ${cap(equip.slot).toLowerCase()} slot`}
                className={press}
              >
                {busy === `equip:${item.id}` ? "…" : "Equip"}
              </button>
            ) : null}
            {equipWhy ? <span className="text-[12.5px] text-danger">{equipWhy}</span> : null}
          </div>
        ) : null}

        {note ? <p className={`mt-2 text-[13px] ${note.bad ? "text-danger" : "text-ink-soft"}`}>{note.text}</p> : null}
      </div>

      {across}

      {item.usedIn.length ? (
        <div className="mt-3">
          <p className={label}>Used in · {item.usedIn.length}</p>
          <ul className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
            {item.usedIn.map((r) => (
              <RecipeRow
                key={r.recipeId}
                recipe={r}
                busy={busy === `craft:${r.recipeId}`}
                disabled={busy !== null || locked}
                onCraft={(n) => onCraft(r, n)}
                onOpen={onOpenRecipe ? () => onOpenRecipe(r.recipeId) : undefined}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}

/** What kind of thing it is, with the slot gear goes in when the kind does not already say it: "Armor · Head", "Ammunition". */
const kindOf = (category: string, slot?: string | null): string =>
  slot && !category.includes(slot) ? `${cap(category)} · ${cap(slot)}` : cap(category);

/**
 * The top of an item's card: its picture and name, how many this bag holds — big, to be found at a glance — and how
 * many our other agents carry, then chips for what kind it is, its page in the recipe book and its offers in the hall.
 */
function ItemHead({
  icon,
  name,
  here,
  elsewhere,
  kinds,
  book,
  comesFrom,
  onTrade,
}: {
  icon: ItemIcon | null;
  name: string;
  here: number;
  elsewhere?: Elsewhere;
  kinds: string[];
  book?: BookLink;
  /** Where more comes from, said on the recipe book chip's hover. */
  comesFrom?: string[];
  onTrade?: () => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid h-[60px] w-[60px] shrink-0 place-items-center rounded-md border border-rule/50 bg-panel-2/50">
        <ItemSprite icon={icon} name={name} size={48} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px] leading-tight">{name}</p>
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="flex items-baseline gap-1.5">
            <span className={`text-[24px] font-medium leading-none tabular-nums ${here ? "text-ink" : "text-ink-soft/70"}`}>
              {here.toLocaleString()}
            </span>
            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft">in the bag</span>
          </span>
          {elsewhere?.others ? (
            <span
              className="font-mono text-[12px] tabular-nums text-ink-soft"
              title={`${num(elsewhere.others)} more with ${elsewhere.holders} other agent${elsewhere.holders === 1 ? "" : "s"} of ours: who has how many is under Our agents`}
            >
              +{num(elsewhere.others)} in {elsewhere.holders} bag{elsewhere.holders === 1 ? "" : "s"}
            </span>
          ) : null}
        </p>
        <p className="mt-1.5 flex flex-wrap items-center gap-1">
          {kinds.map((k) => (
            <span key={k} className={`${chip} border-rule/60 bg-panel-2/50 text-ink-soft`}>
              {k}
            </span>
          ))}
          <ToBook link={book} from={comesFrom} />
          <ToHall onOpen={onTrade} />
        </p>
      </div>
    </div>
  );
}

/** A small label on the card's head; the pressable ones are drawn in the accent. */
const chip = "inline-flex items-center whitespace-nowrap rounded-[3px] border px-1.5 py-px font-mono text-[11px] uppercase tracking-[0.1em]";
const chipLink = `${chip} border-forest/50 text-forest-deep transition-colors hover:border-forest hover:bg-forest/10`;

/** One number worth seeing at a glance on an item's card. */
interface Fact {
  key: string;
  label: string;
  value: ReactNode;
  /** A line under the value: the agent's own level, the merchant who pays. */
  sub?: string;
  /** The agent falls short of it: drawn in red. */
  short?: boolean;
  /** Two columns wide: a skill and a level. */
  wide?: boolean;
  title?: string;
}

const GEAR_STATS = ["attack", "defence", "ranged", "vitality"] as const;

/**
 * An item's numbers as tiles, from the game's own: gear's stats and the level that wears it, what a meal or a medicine
 * gives back, a tool's bonuses and the level it works from, and the most a merchant pays after the fee.
 */
function factsOf(item: ItemInfo): Fact[] {
  const out: Fact[] = [];
  const gate = (key: string, label: string, skill: string, need: number, level: number, verb: string): Fact => ({
    key,
    label,
    value: `${cap(skill)} ${need}`,
    sub: level >= need ? `you're ${level} ✓` : `you're ${level}`,
    short: level < need,
    wide: true,
    title: `${verb} from ${cap(skill)} ${need}; this agent is ${level}`,
  });
  if (item.equip) {
    const e = item.equip;
    for (const k of GEAR_STATS) if (e.stats[k] > 0) out.push({ key: k, label: cap(k), value: `+${num(e.stats[k])}` });
    out.push(gate("wears-at", "Wears at", e.skill, e.requiredLevel, e.level, "Worn"));
  }
  if (item.consume) {
    const c = item.consume;
    if (c.health > 0) out.push({ key: "health", label: "Health", value: `+${num(c.health)}`, title: `Restores ${num(c.health)} health` });
    if (c.hunger > 0)
      out.push({ key: "hunger", label: "Hunger", value: `−${num(c.hunger)}`, title: `Takes ${num(c.hunger)} off hunger: eaten from the Pad` });
  }
  if (item.tool) {
    const t = item.tool;
    if (t.workPercent) out.push({ key: "work", label: "Work", value: `+${num(t.workPercent)}%`, title: `${cap(t.skill)} tool: +${num(t.workPercent)}% work` });
    if (t.yieldPercent) out.push({ key: "yield", label: "Yield", value: `+${num(t.yieldPercent)}%`, title: `${cap(t.skill)} tool: +${num(t.yieldPercent)}% yield` });
    out.push({ key: "breaks", label: "Wear", value: `${num(t.wearPercent)}%`, title: `${num(t.wearPercent)}% wear a use` });
    out.push(gate("works-at", "Works at", t.skill, t.requiredLevel, t.level, "Works"));
  }
  if (item.sellsFor) {
    const each = +item.sellsFor.perUnit.toFixed(2);
    out.push({
      key: "sells",
      label: "Sells",
      value: (
        <>
          <SpriteIcon icon={CRYSTAL} size={14} />
          {num(each)}
        </>
      ),
      sub: item.sellsFor.merchant,
      title: `${item.sellsFor.merchant} pays ${num(each)} crystal each, after the ${SALE_FEE_PERCENT}% fee`,
    });
  }
  // The two-wide tiles first, so the rest pack in around them and no row is left with a gap.
  return [...out.filter((f) => f.wide), ...out.filter((f) => !f.wide)];
}

/** The item's numbers, a tile each: a word over a figure, and a line under it when there is more to say. */
function FactTiles({ facts }: { facts: Fact[] }) {
  return (
    // Three across in the card beside the bag; six when the card has the page's width, on a narrow screen.
    <dl className="mt-3 grid grid-cols-3 gap-1.5 @md:grid-cols-6">
      {facts.map((f) => (
        <div
          key={f.key}
          title={f.title}
          className={`min-w-0 rounded border px-2 py-1.5 ${f.wide ? "col-span-2" : ""} ${
            f.short ? "border-danger/60 bg-danger/5" : "border-rule/50 bg-panel-2/40"
          }`}
        >
          <dt className="truncate font-mono text-[10.5px] uppercase tracking-[0.12em] text-ink-soft">{f.label}</dt>
          <dd className={`flex items-center gap-1 truncate text-[17px] leading-tight tabular-nums ${f.short ? "text-danger" : "text-ink"}`}>
            {f.value}
          </dd>
          {f.sub ? <dd className={`truncate text-[11.5px] ${f.short ? "text-danger" : "text-ink-soft"}`}>{f.sub}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

/** An item's page in the recipe book, and the press that opens it. */
interface BookLink {
  page: BookPage;
  open: () => void;
}

/** What the chip says for each page, and its hover. */
const BOOK_LINK: Record<BookPage, { text: string; title: string }> = {
  crafted: { text: "Crafted ↗", title: "Open the recipe that makes it in the recipe book" },
  gathered: { text: "Gathered ↗", title: "Open where it is gathered in the recipe book" },
  quest: { text: "Quest reward ↗", title: "Open the quest that gives it in the recipe book" },
};

/**
 * "Crafted ↗", "Gathered ↗" or "Quest reward ↗": the Crafting tab's recipe book, open on the recipe that makes the
 * item, on where it is gathered, or on the quest that gives it (a quest paper or currency). Its hover says where more
 * comes from — each source and recipe, with the level it asks — which the card used to list under "Comes from".
 * Nothing for an item with none of them: crystal, a cosmetic.
 */
function ToBook({ link, from = [] }: { link?: BookLink; from?: string[] }) {
  if (!link) return null;
  const { text, title } = BOOK_LINK[link.page];
  const shown = from.slice(0, 6);
  const more = from.length - shown.length;
  const where = shown.length ? `${shown.join("\n")}${more > 0 ? `\n…and ${more} more` : ""}\n\n` : "";
  return (
    <button type="button" onClick={link.open} title={`${where}${title}`} className={chipLink}>
      {text}
    </button>
  );
}

/** "Trade ↗": the Trade tab's hall, showing only this item's offers. Nothing for an item that cannot trade. */
function ToHall({ onOpen }: { onOpen?: () => void }) {
  if (!onOpen) return null;
  return (
    <button type="button" onClick={onOpen} title="Open the Trade tab with the hall showing only this item's offers" className={chipLink}>
      Trade ↗
    </button>
  );
}

/**
 * An item not in this bag — one our other agents carry, or one worn here: what
 * it is, and who of ours has how many, with Get to bring some over.
 */
function AwayDetail({
  id,
  fleet,
  gear,
  elsewhere,
  note,
  across,
  onTrade,
  onBook,
}: {
  id: string;
  fleet: FleetBags | null;
  gear: WornSlot[];
  elsewhere?: Elsewhere;
  note: { bad: boolean; text: string } | null;
  across: (name: string) => ReactNode;
  onTrade?: () => void;
  onBook?: BookLink;
}) {
  const meta = fleet?.items[id];
  const worn = gear.find((w) => w.item?.id === id);
  const name = meta?.name ?? worn?.item?.name ?? cap(id);
  const icon = meta?.icon ?? worn?.item?.icon ?? null;
  const kinds = [meta ? cap(meta.category) : null, worn ? `Worn · ${cap(worn.slot)}` : null].filter((k): k is string => k !== null);
  return (
    <Panel title="Item">
      <div className="border-b border-rule/50 pb-3">
        <ItemHead icon={icon} name={name} here={0} elsewhere={elsewhere} kinds={kinds} book={onBook} onTrade={onTrade} />
        {note ? <p className={`mt-2 text-[13px] ${note.bad ? "text-danger" : "text-ink-soft"}`}>{note.text}</p> : null}
      </div>
      {across(name)}
    </Panel>
  );
}

/**
 * One recipe the item goes into. The whole box opens that recipe in the
 * Crafting tab's recipe book, where the rest of its chain can be followed;
 * the Craft button inside it still crafts, and keeps its click to itself.
 */
function RecipeRow({
  recipe,
  busy,
  disabled,
  onCraft,
  onOpen,
}: {
  recipe: RecipeUse;
  busy: boolean;
  disabled: boolean;
  onCraft: (batches: number) => void;
  onOpen?: () => void;
}) {
  const locked = recipe.level < recipe.requiredLevel;
  // One order at most: the game takes a hundred at a time. The Crafting tab
  // queues anything bigger.
  const batches = Math.min(100, recipe.batches);
  return (
    <li
      role={onOpen ? "link" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (onOpen && (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen();
        }
      }}
      title={onOpen ? `Open ${recipe.name} in the recipe book` : undefined}
      className={`rounded border px-2.5 py-2 transition-colors ${
        locked ? "border-rule/40 opacity-70" : "border-rule/60 bg-panel-2/30"
      } ${onOpen ? "cursor-pointer hover:border-forest focus-visible:border-forest focus-visible:outline-none" : ""}`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-[15px]">{recipe.name}</span>
        <Pill tone={locked ? "danger" : "muted"}>
          {cap(recipe.skill)} {recipe.requiredLevel}
        </Pill>
      </div>
      <ul className="mt-1 space-y-0.5">
        {recipe.inputs.map((i) => {
          const short = i.have < i.need;
          return (
            <li key={i.id} className="text-[13px]">
              <span className="flex items-center gap-1.5">
                <ItemSprite icon={i.icon} name={i.name} size={16} />
                <span className="truncate">
                  {i.need} × {i.name}
                </span>
                <span className={`ml-auto shrink-0 font-mono tabular-nums ${short ? "text-amber" : "text-forest-deep"}`}>
                  have {i.have.toLocaleString()}
                </span>
              </span>
              {short && i.from.length ? (
                <span className="ml-[22px] block text-[12px] text-ink-soft">from {i.from.join(" · ")}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[12px] text-ink-soft">
          makes {recipe.outputs.map((o) => `${o.quantity} ${o.name}`).join(", ")}
          {recipe.workstation ? ` · ${recipe.workstation.replace(/_/g, " ")}` : ""}
        </span>
        {locked ? (
          <span className="shrink-0 text-[12px] text-danger">at {recipe.level}</span>
        ) : batches > 0 ? (
          <button
            type="button"
            onClick={(e) => {
              // A craft, not a trip to the recipe book.
              e.stopPropagation();
              onCraft(batches);
            }}
            onKeyDown={(e) => e.stopPropagation()}
            disabled={disabled}
            title={recipe.batches > 100 ? `${recipe.batches.toLocaleString()} in all — queue the rest on the Crafting tab` : undefined}
            className="shrink-0 rounded border border-forest bg-forest/10 px-2 py-0.5 sign text-[13px] text-forest-deep disabled:opacity-40"
          >
            {busy ? "…" : `Craft ${batches}`}
          </button>
        ) : null}
      </div>
    </li>
  );
}

/** "14:02" today, "Tue 14:02" before. */
function clock(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return new Date().toDateString() === d.toDateString()
    ? time
    : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

const LOG_TONE: Record<ItemLogLine["direction"], "good" | "warn" | "muted"> = {
  in: "good",
  out: "warn",
  both: "muted",
};

/**
 * What came into the bag and what went out. Built by comparing each read of
 * the bag with the last, so a run of the same thing — a gatherer's pulls, a
 * queue's crafts — is one line that keeps counting. Anything named in a line
 * opens that item above.
 */
function ItemLog({
  log,
  picked,
  onPick,
}: {
  log: ItemLogLine[];
  picked: ItemInfo | null;
  onPick: (id: string) => void;
}) {
  const [dir, setDir] = useState<"all" | "in" | "out">("all");
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [shown, setShown] = useState(40);
  const only = onlyPicked && picked ? picked.id : null;
  const rows = log.filter(
    (l) =>
      (dir === "all" || l.direction === dir || l.direction === "both") &&
      (!only || l.changes.some((c) => c.id === only)),
  );
  const seg = (on: boolean) =>
    `h-7 px-2 font-mono text-[12px] uppercase tracking-wider first:rounded-l last:rounded-r ${
      on ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
    }`;

  return (
    <Panel
      title="Item log"
      subtitle="What came in and went out"
      right={
        <span className="flex flex-wrap items-center gap-1.5">
          {picked ? (
            <button
              type="button"
              onClick={() => setOnlyPicked((v) => !v)}
              aria-pressed={onlyPicked}
              title={`Only lines with ${picked.name}`}
              className={`h-7 max-w-[10rem] truncate rounded border px-2 sign text-[13px] ${
                onlyPicked ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/60 text-ink-soft hover:text-ink"
              }`}
            >
              Only {picked.name}
            </button>
          ) : null}
          <span role="group" aria-label="Direction" className="flex rounded border border-rule/60">
            {(["all", "in", "out"] as const).map((d) => (
              <button type="button" key={d} onClick={() => setDir(d)} aria-pressed={dir === d} className={seg(dir === d)}>
                {d}
              </button>
            ))}
          </span>
        </span>
      }
    >
      {rows.length ? (
        <>
          <ul className="divide-y divide-rule/40">
            {rows.slice(0, shown).map((l) => {
              const span = l.atMs - l.firstAtMs;
              return (
                <li key={l.key} className="flex items-start gap-2.5 py-1.5">
                  <time
                    dateTime={new Date(l.atMs).toISOString()}
                    className="w-[4.5rem] shrink-0 pt-1 font-mono text-[12px] tabular-nums text-ink-soft"
                  >
                    {clock(l.atMs)}
                  </time>
                  <span className="w-[5.5rem] shrink-0 pt-0.5">
                    <Pill tone={l.away ? "muted" : l.label === "Loot" ? "good" : l.label === "Tool broke" ? "danger" : LOG_TONE[l.direction]}>{l.away ? "Unwatched" : l.label}</Pill>
                  </span>
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                    {l.changes.map((c) => (
                      <button
                        type="button"
                        key={c.id}
                        onClick={() => onPick(c.id)}
                        title={`${c.name} — ${c.total.toLocaleString()} now`}
                        className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[13px] hover:border-forest ${
                          picked?.id === c.id ? "border-forest bg-forest/10" : "border-rule/50"
                        }`}
                      >
                        <ItemSprite icon={c.icon} name={c.name} size={16} />
                        <span className={`font-mono tabular-nums ${c.delta > 0 ? "text-forest-deep" : "text-danger"}`}>
                          {c.delta > 0 ? "+" : "−"}
                          {Math.abs(c.delta).toLocaleString()}
                        </span>
                        <span className="truncate">{c.name}</span>
                      </button>
                    ))}
                    {l.with ? <span className="text-[13px] text-ink-soft">with {l.with}</span> : null}
                  </span>
                  {span >= 60_000 ? (
                    <span className="shrink-0 pt-1 text-[12px] text-ink-soft">
                      over {span >= 3_600_000 ? `${(span / 3_600_000).toFixed(1)} h` : `${Math.round(span / 60_000)} min`}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {rows.length > shown ? (
            <button
              type="button"
              onClick={() => setShown((n) => n + 60)}
              className="mt-2 font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
            >
              Show more · {rows.length - shown} older
            </button>
          ) : null}
        </>
      ) : (
        <Empty>
          {log.length
            ? "Nothing matches."
            : "Nothing has come or gone since the controller began watching this bag. Lines appear as it changes."}
        </Empty>
      )}
    </Panel>
  );
}
