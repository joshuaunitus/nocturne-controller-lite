"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { DistrictStop, Place, Whereabouts } from "@/lib/mcity/actions";
import { lineOrder } from "@/lib/lines";
import { LineBadge } from "../primitives";

/**
 * Where to go, as a slim bar over the Field (2026-12-03). Travel opens to
 * every district; Move, under it, to every place and building, to be found by
 * name or picked. The rest of the bar is the favourites starred there: two
 * lines, and "…" for any more. A building is one press from anywhere: out of
 * where it is, over by train, in at the door.
 *
 * Districts can be starred too (2026-12-20). They come first, each with its
 * line's badge and in sign lettering like Travel's; the places follow after a
 * rule, with their stars.
 *
 * It was a panel at the foot of the left column, half a screen tall, with
 * every building in it twice.
 */

interface Stop {
  /** `district:…` or `place:…`, as the favourites are kept. */
  key: string;
  name: string;
  district: string;
  note: string;
  action: Record<string, unknown> | null;
  here: boolean;
  /** What a search is matched against. */
  words: string;
}

/** How a place is reached: in by its door, on foot, or travel to its district first. */
function placeAction(p: Place): Record<string, unknown> {
  if (p.inside) return { kind: "go", districtId: p.district, insideId: p.inside };
  return p.via ? { kind: "go", districtId: p.via, areaId: p.id } : { kind: "move_to", destination: { areaId: p.id } };
}

const isDistrict = (key: string) => key.startsWith("district:");

/**
 * A district starred under Travel is kept as `travel:<id>`. The pinned buttons
 * of the first versions (0.1.0 to 0.1.2) kept districts as `district:<id>`,
 * often many an agent. Those are left where they are, unshown, so the bar's
 * districts start from none rather than all at once.
 */
const TRAVEL_PIN = "travel:";
const travelPin = (key: string) => TRAVEL_PIN + key.slice("district:".length);

const districtStop = (d: DistrictStop): Stop => ({
  key: `district:${d.id}`,
  name: d.name,
  district: d.name,
  note: d.here ? "here" : "by train",
  action: d.action,
  here: d.here,
  words: d.name.toLowerCase(),
});

const placeStop = (p: Place): Stop => ({
  key: `place:${p.id}`,
  name: p.name,
  district: p.districtName,
  note: p.here ? "here" : "",
  action: p.here ? null : placeAction(p),
  here: p.here,
  // Its areas' ids too: the Always Good Times is "good-times-bar" to the game, and a bar to everyone.
  words: `${p.name} ${p.areaIds.join(" ")}`.toLowerCase().replace(/-/g, " "),
});

/** What opens under the bar, over the Field, so nothing moves under the pointer. */
const SHEET =
  "absolute inset-x-0 top-full z-30 mt-1 rounded-md border border-rule bg-panel p-2 shadow-[0_12px_40px_rgba(0,0,0,0.4)] transition duration-150 starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none";
/** The "…" at the end of the second line, and the gap between two favourites. */
const MORE_W = 34;
const GAP = 6;
/** The rule between the districts and the places, where the bar has both. */
const RULE = null;

/** How many fit on two lines of a width, leaving room for the "…" when they don't all. */
function fitTwoLines(widths: number[], width: number): number {
  const fit = (last: number) => {
    let n = 0;
    for (let row = 0; row < 2; row++) {
      let x = 0;
      const end = row ? width - last : width;
      while (n < widths.length && x + Math.min(widths[n], width) <= end + 0.5) x += widths[n++] + GAP;
    }
    return n;
  };
  const all = fit(0);
  return all === widths.length ? all : fit(MORE_W + GAP);
}

export function GoTo({
  agentId,
  places,
  districts,
  where,
  moving,
  pins,
  disabled,
  busy,
  onGo,
  onPins,
}: {
  agentId: string;
  places: Place[];
  districts: DistrictStop[];
  where: Whereabouts;
  /** It is walking somewhere, by the city's own word. */
  moving: boolean;
  /** Its favourites, beside whatever else is kept under the same roof. */
  pins: string[];
  disabled: boolean;
  busy: string | null;
  /** Says whether the city took it. */
  onGo: (key: string, action: Record<string, unknown>, label: string) => Promise<boolean>;
  onPins: (next: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<"districts" | "places" | "more" | null>(null);
  const [pick, setPick] = useState(0);
  const [fits, setFits] = useState(99);
  /** Where it was last sent from here, until it gets there or stops. */
  const [trip, setTrip] = useState<{ key: string; name: string } | null>(null);
  const box = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);

  const line = useMemo(() => [...districts].sort((a, b) => lineOrder(a.name) - lineOrder(b.name) || a.name.localeCompare(b.name)), [districts]);
  const stops = useMemo(() => new Map([...line.map(districtStop), ...places.map(placeStop)].map((s) => [s.key, s])), [line, places]);

  // Favourites were kept under the game's areas, where a building had two: either finds it.
  const placeOf = useMemo(() => new Map(places.flatMap((p) => [p.id, ...p.areaIds].map((id) => [`place:${id}`, `place:${p.id}`]))), [places]);
  const kept = useMemo(() => [...new Set(pins.map((k) => placeOf.get(k)).filter((k): k is string => !!k))], [pins, placeOf]);
  const keptDistricts = useMemo(() => [...new Set(pins.filter((k) => k.startsWith(TRAVEL_PIN)).map((k) => `district:${k.slice(TRAVEL_PIN.length)}`))], [pins]);
  const starred = useMemo(() => new Set([...keptDistricts, ...kept]), [keptDistricts, kept]);
  const here = line.find((d) => d.here) ?? null;
  // Indoors, the way out comes before them.
  const out = useMemo(() => (where.indoors && here?.action ? { ...districtStop(here), name: "Step outside" } : null), [where.indoors, here]);
  // The districts first, the way out among them (it stands in for its own district's star); a rule; then the places.
  const items = useMemo(() => {
    const stopsOf = (keys: string[]) => keys.map((k) => stops.get(k)).filter((s): s is Stop => !!s);
    const travel = [...(out ? [out] : []), ...stopsOf(keptDistricts.filter((k) => k !== out?.key))];
    const move = stopsOf(kept);
    return [...travel, ...(travel.length && move.length ? [RULE] : []), ...move];
  }, [out, keptDistricts, kept, stops]);
  const chips = items.filter((c): c is Stop => c !== RULE);
  // Cut to two lines: never a rule at either end of what is shown, or of the rest.
  const shown = items.slice(0, fits);
  if (shown.at(-1) === RULE) shown.pop();
  const rest = items.slice(fits);
  if (rest[0] === RULE) rest.shift();
  const more = rest.filter((c) => c !== RULE).length;

  const names = items.map((c) => (c === RULE ? "rule" : `${c.key}=${c.name}`)).join("|");
  useLayoutEffect(() => {
    const el = room.current;
    if (!el) return;
    const measure = () => setFits(fitTwoLines([...(ruler.current?.firstElementChild?.children ?? [])].map((c) => c.getBoundingClientRect().width), el.clientWidth));
    measure();
    // Once the page's own type is in, the names are another width.
    void document.fonts.ready.then(measure);
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [names]);

  useEffect(() => {
    setTrip(null);
    setQuery("");
    setOpen(null);
  }, [agentId]);

  // The trip is over when it is there, or has stood still a while: a trip of several legs pauses between them.
  // The wait starts afresh each time this runs: on setting out, and when it stops moving. (It once noted
  // the time in the trip while moving, which ran this again: a loop React cut off, the page with it.)
  const arrived = trip ? (stops.get(trip.key)?.here ?? false) && !(trip.key.startsWith("district:") && where.indoors) : false;
  useEffect(() => {
    if (!trip) return;
    if (arrived) return setTrip(null);
    if (moving) return;
    const t = setTimeout(() => setTrip(null), 15_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.key, arrived, moving]);

  // Ready to type in, but not where that would bring up a keyboard over the list.
  useEffect(() => {
    if (open === "places" && window.matchMedia("(pointer: fine)").matches) input.current?.focus({ preventScroll: true });
  }, [open]);

  // A press anywhere else closes the list.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(null);
    };
    const shut = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && document.activeElement !== input.current) setOpen(null);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", shut);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", shut);
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const found = useMemo(() => {
    if (!q) return [];
    const rank = (s: Stop) => (s.name.toLowerCase().startsWith(q) ? 0 : s.words.split(" ").some((w) => w.startsWith(q)) ? 1 : 2);
    return [...stops.values()]
      .filter((s) => q.split(/\s+/).every((w) => s.words.includes(w)) || s.district.toLowerCase().startsWith(q))
      .sort((a, b) => rank(a) - rank(b) || Number(b.key.startsWith("district:")) - Number(a.key.startsWith("district:")) || a.name.localeCompare(b.name))
      .slice(0, 12);
  }, [q, stops]);

  const go = async (s: Stop) => {
    if (!s.action || disabled || busy !== null) return;
    setOpen(null);
    setQuery("");
    input.current?.blur();
    const t = { key: s.key, name: s.name };
    setTrip(t);
    if (!(await onGo(s.key, s.action, `Go to ${s.name}`))) setTrip((now) => (now?.key === t.key ? null : now));
  };

  const keep = (s: Stop) => {
    const on = starred.has(s.key);
    if (isDistrict(s.key)) {
      const pin = travelPin(s.key);
      onPins(on ? pins.filter((k) => k !== pin) : [...pins, pin]);
    }
    // Off takes out every name it was kept under; whatever else is pinned stays.
    else onPins(on ? pins.filter((k) => placeOf.get(k) !== s.key) : [...pins, s.key]);
  };

  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (query) setQuery("");
      else {
        setOpen(null);
        input.current?.blur();
      }
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setPick((n) => (found.length ? (n + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length : 0));
    } else if (e.key === "Enter" && found[pick]) {
      e.preventDefault();
      void go(found[pick]);
    }
  };

  const off = disabled || busy !== null;

  const star = (s: Stop) => {
    const on = starred.has(s.key);
    return (
      <button
        type="button"
        onClick={() => keep(s)}
        disabled={busy !== null}
        aria-pressed={on}
        aria-label={on ? `Take ${s.name} off the bar` : `Keep ${s.name} on the bar`}
        title={on ? "Take it off the bar" : "Keep it on the bar"}
        className={`flex h-7 w-7 shrink-0 items-center justify-center ${on ? "text-forest" : "text-ink-soft/40 hover:text-forest"}`}
      >
        <Star full={on} />
      </button>
    );
  };

  const row =(s: Stop, lit = false) => (
    <li key={s.key} className={`group flex items-center rounded ${lit ? "bg-forest/15" : "hover:bg-panel-2"}`}>
      <button
        type="button"
        onClick={() => void go(s)}
        disabled={off || !s.action}
        title={s.here ? "It is here" : `Go to ${s.name}`}
        className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-2 text-left text-[14.5px] disabled:cursor-default"
      >
        {q ? <LineBadge district={s.district} size={16} /> : null}
        <span className={`truncate ${s.here ? "text-forest-deep" : off ? "text-ink-soft" : ""}`}>{s.name}</span>
        <span className="ml-auto shrink-0 pl-1 font-mono text-[11.5px] tabular-nums text-ink-soft">{s.note}</span>
      </button>
      {star(s)}
    </li>
  );

  const opener = (what: "districts" | "places", label: string, title: string, icon: ReactNode) => {
    // Its trip under way, on the button it was sent from.
    const bound = trip && trip.key.startsWith(what === "districts" ? "district:" : "place:") ? trip : null;
    return (
      <button
        type="button"
        onClick={() => {
          setQuery("");
          setPick(0);
          setOpen((o) => (o === what ? null : what));
        }}
        aria-expanded={open === what}
        title={bound ? `On its way to ${bound.name}` : title}
        className={`sign flex h-8 items-center gap-1.5 rounded border px-2 text-[13px] ${
          bound
            ? "animate-pulse border-amber text-amber"
            : open === what
              ? "border-forest bg-forest/10 text-forest-deep"
              : "border-rule text-ink hover:border-forest"
        }`}
      >
        {icon}
        {label}
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={`ml-auto transition-transform ${open === what ? "rotate-180" : ""}`}>
          <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    );
  };

  const chip = (c: Stop) => {
    const isOut = c.key === out?.key;
    // A district reads like Travel: its line's badge, in sign lettering. A place keeps its star.
    const district = !isOut && isDistrict(c.key);
    return (
      <button
        key={c.key}
        type="button"
        onClick={() => void go(c)}
        disabled={off || !c.action}
        title={
          isOut
            ? `Out of ${where.name}, into ${c.district}`
            : district
              ? c.here
                ? `It is in ${c.name}`
                : `Travel to ${c.name}`
              : c.here
                ? `It is at ${c.name}`
                : `Go to ${c.name}, in ${c.district}`
        }
        className={`flex h-8 max-w-full items-center whitespace-nowrap rounded border disabled:cursor-default ${
          district ? "sign gap-1.5 pl-1.5 pr-2 text-[13px]" : "gap-1 px-2 text-[13.5px]"
        } ${
          trip?.key === c.key
            ? "animate-pulse border-amber text-amber"
            : isOut
              ? "border-forest text-forest-deep disabled:opacity-50"
              : c.here
                ? "border-forest bg-forest/10 text-forest-deep"
                : "border-rule enabled:hover:border-forest disabled:opacity-50"
        }`}
      >
        {isOut ? null : district ? (
          <LineBadge district={c.district} size={16} title="" />
        ) : (
          <span className="text-forest">
            <Star full size={10} />
          </span>
        )}
        <span className="truncate">{c.name}</span>
      </button>
    );
  };

  /** Between the districts and the places. */
  const rule = () => (
    <span key="rule" aria-hidden="true" className="flex h-8 w-1.5 shrink-0 items-center justify-center">
      <span className="h-5 w-px bg-rule" />
    </span>
  );
  const item = (c: Stop | typeof RULE) => (c === RULE ? rule() : chip(c));

  return (
    <section ref={box} aria-label="Go to" className="relative rounded-md border border-rule/70 bg-panel">
      <div className="flex gap-1.5 p-2">
        <div className="flex w-[6.5rem] shrink-0 flex-col gap-1.5">
          {opener("districts", "Travel", `Travel to another district. It is in ${here?.name ?? where.name}.`, <LineBadge district={here?.name} size={16} />)}
          {opener(
            "places",
            "Move",
            "Go to a place or a building, anywhere in the city",
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="shrink-0 text-forest">
              <path d="M8 1.5a4.8 4.8 0 0 0-4.8 4.8C3.2 9.8 8 14.5 8 14.5s4.8-4.7 4.8-8.2A4.8 4.8 0 0 0 8 1.5Zm0 6.6a1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 1 0 3.6Z" fill="currentColor" />
            </svg>,
          )}
        </div>

        {/* The favourites: two lines of them, and a press for the rest. */}
        <div ref={room} className="relative flex min-w-0 flex-1 flex-wrap content-start gap-1.5">
          {chips.length ? (
            shown.map(item)
          ) : (
            <p className="text-[13.5px] leading-8 text-ink-soft">Star a district under Travel, or a place under Move, to keep it here.</p>
          )}
          {more ? (
            <button
              type="button"
              onClick={() => setOpen((o) => (o === "more" ? null : "more"))}
              aria-expanded={open === "more"}
              aria-label={`${more} more favourites`}
              title={`${more} more`}
              className={`flex h-8 items-center justify-center rounded border text-[16px] leading-none ${
                open === "more" ? "border-forest bg-forest/10 text-forest-deep" : "border-rule text-ink-soft hover:border-forest hover:text-ink"
              }`}
              style={{ width: MORE_W }}
            >
              …
            </button>
          ) : null}
          {/* Every one of them laid out unseen, to know how wide each is. */}
          <div ref={ruler} aria-hidden="true" inert className="invisible absolute left-0 top-0 h-0 w-full overflow-hidden">
            <div className="flex w-max gap-1.5">{items.map(item)}</div>
          </div>
        </div>
      </div>

      {open === "more" && more ? <div className={`${SHEET} flex flex-wrap gap-1.5 sm:left-auto sm:max-w-md`}>{rest.map(item)}</div> : null}

      {open === "districts" ? (
        <div className={`${SHEET} grid grid-cols-2 gap-1 sm:grid-cols-3`}>
          {line.map((d) => {
            const s = stops.get(`district:${d.id}`)!;
            return (
              <div
                key={d.id}
                className={`flex h-9 min-w-0 items-center rounded border ${d.here ? "border-forest bg-forest/10" : "border-transparent hover:border-rule hover:bg-panel-2"}`}
              >
                <button
                  type="button"
                  onClick={() => void go(s)}
                  disabled={off || !d.action}
                  aria-current={d.here ? "location" : undefined}
                  title={d.here ? (where.indoors ? `Step outside, into ${d.name}` : `It is in ${d.name}`) : `Travel to ${d.name}`}
                  className={`flex h-full min-w-0 flex-1 items-center gap-2 pl-2 text-left text-[14px] disabled:cursor-default ${d.here ? "text-forest-deep" : "disabled:opacity-50"}`}
                >
                  <LineBadge district={d.name} size={18} />
                  <span className="truncate">{d.name}</span>
                </button>
                {star(s)}
              </div>
            );
          })}
        </div>
      ) : open === "places" ? (
        <div className={`${SHEET} max-h-[28rem] overflow-y-auto !pt-0`}>
          <label className="sticky top-0 z-10 -mx-2 mb-1 block bg-panel p-2">
            <span className="sr-only">Find a place</span>
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-ink-soft">
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              ref={input}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPick(0);
              }}
              onKeyDown={keys}
              autoComplete="off"
              placeholder="Where to?"
              className="h-9 w-full rounded border border-rule bg-panel-2/40 pl-8 pr-2 text-[14.5px] placeholder:text-ink-soft focus:border-forest focus:outline-none"
            />
          </label>
          {q ? (
            found.length ? (
              <ul className="sm:w-1/2">{found.map((s, i) => row(s, i === pick))}</ul>
            ) : (
              <p className="px-2 py-1.5 text-[14px] text-ink-soft">Nowhere matches &ldquo;{query}&rdquo;.</p>
            )
          ) : (
            <div className="gap-4 sm:columns-2 md:columns-3">
              {[...line]
                .sort((a, b) => Number(b.here) - Number(a.here))
                .map((d) => {
                  // A district's own ground and its plaza are what Travel goes to: only searched for, elsewhere than here.
                  const list = places
                    .filter((p) => p.district === d.id && (p.inside || (p.name !== d.name && p.name !== `${d.name} Plaza`) || d.here))
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map(placeStop);
                  if (!list.length) return null;
                  return (
                    <section key={d.id} className="mb-2">
                      <h3 className="flex break-after-avoid items-center gap-1.5 px-2 pb-0.5 font-mono text-[11.5px] uppercase tracking-[0.12em] text-ink-soft">
                        <LineBadge district={d.name} size={14} />
                        {d.name}
                        {d.here ? " · here" : ""}
                      </h3>
                      <ul>{list.map((s) => row(s))}</ul>
                    </section>
                  );
                })}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

function Star({ full, size = 13 }: { full: boolean; size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
      <path
        d="M8 1.6l1.9 4 4.4.6-3.2 3 .8 4.3L8 11.4l-3.9 2.1.8-4.3-3.2-3 4.4-.6z"
        fill={full ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}
