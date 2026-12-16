"use client";

import { useState } from "react";
import { CraftQueuePanel } from "./CraftQueuePanel";
import { AutoSwitch, ControlNotice, Empty, NoteBanner, Panel } from "./primitives";
import { useControl } from "./useControl";
import { RecipeBook } from "./RecipeBook";
import { WakeButton } from "./WakeButton";
import type { BookAsk, TradeAsk } from "./trade/bits";

/**
 * Crafting: the recipe book — every recipe in the game, where each material
 * comes from, and how much to make. The book replaced both the "ready to
 * craft" cards and the "short of materials" list: it shows what the bag covers
 * and what is missing, and one amount box crafts or queues any quantity.
 *
 * Above it, the craft queue: the craft at work and what is lined up behind
 * it, each starting when the one before finishes. With a craft at work, the
 * book's button adds to the queue rather than cutting the craft short.
 */
export function Crafting({
  agentId,
  openAsk = null,
  onRecipeOpened,
  onTrade,
  onInventory,
}: {
  agentId: string;
  /** A recipe or a material to open in the book on arrival — the Inventory and Trade tabs send these. */
  openAsk?: BookAsk | null;
  onRecipeOpened?: () => void;
  /** To the Trade tab, with an item to show, sell or buy and the way back here. */
  onTrade?: (ask: Omit<TradeAsk, "nonce">) => void;
  /** To the Inventory tab, with an item to open there. */
  onInventory?: (itemId: string) => void;
}) {
  const { surface, control, offline, note, busy, load, post, automation, craftJob, craftQueue } =
    useControl(agentId);
  // Bumped after a press, so the recipe book reads the bag again.
  const [pressed, setPressed] = useState(0);
  // A recipe the queue asked to open in the book.
  const [toOpen, setToOpen] = useState<BookAsk | null>(null);

  if (offline) {
    return (
      <Panel title="Crafting" subtitle="Agent is dormant">
        <p className="text-[15px] text-ink-soft">
          Idle agents drop out of the city&apos;s live reads, so there are no recipes to show.
        </p>
        {control?.canControl ? (
          <div className="mt-4">
            <WakeButton agentId={agentId} onWoken={load} />
          </div>
        ) : null}
      </Panel>
    );
  }

  if (!surface || !control) {
    return <Panel title="Crafting"><Empty>Loading…</Empty></Panel>;
  }

  const locked = !control.armed || surface.eventLocked;
  const running = craftJob?.status === "running" ? craftJob : null;
  const QUEUE_SAID: Record<string, string> = {
    "craft-queue-stop": "Stopped — the queue is paused.",
    "craft-queue-skip": "Skipped — on to the next.",
    "craft-queue-resume": "The queue carries on.",
    "craft-queue-clear": "The queue is cleared.",
    "craft-queue-remove": "Taken out of the queue.",
    "craft-queue-move": "Moved.",
  };

  return (
    <div className="space-y-4">
      <ControlNotice armed={control.armed} canControl={control.canControl} waiting={!!control.waiting} />
      <NoteBanner note={note} />

      <CraftQueuePanel
        job={running}
        queue={craftQueue}
        busy={busy}
        disabled={locked}
        onOp={(op, extra) =>
          void post(op, { op, ...extra }, QUEUE_SAID[op] ?? "Done.", op === "craft-queue-move").then(() => setPressed((n) => n + 1))
        }
        onOpen={(recipeId) => setToOpen({ nonce: Date.now(), recipeId })}
      />

      {/* Every recipe in the game, with where each material comes from and
          where each result goes. It replaced a list of what was short, which
          said what was missing but not where to find it. */}
      <RecipeBook
        agentId={agentId}
        ask={toOpen ?? openAsk}
        onOpened={() => {
          setToOpen(null);
          onRecipeOpened?.();
        }}
        onTrade={onTrade}
        onInventory={onInventory}
        headerRight={
          // Crafting is also a way out of a heavy bag, so its switch lives
          // with the recipes rather than beside the load gauge, where selling
          // sits.
          <span className="flex items-center gap-1.5">
            <span className="hidden font-mono text-[12px] uppercase tracking-wider text-ink-soft sm:inline">
              Craft load off
            </span>
            <AutoSwitch
              on={automation?.craft.enabled ?? false}
              title={`Craft the load off below ${automation?.craft.threshold ?? 100}% work speed`}
              onToggle={() => {
                const next = !(automation?.craft.enabled ?? false);
                void post(
                  "automation",
                  { op: "automation", automation: { craft: { enabled: next } } },
                  next ? "Crafting the load off is on." : "Crafting the load off is off.",
                  true,
                );
              }}
            />
          </span>
        }
        disabled={locked}
        craftJob={running}
        waiting={craftQueue?.items.length ?? 0}
        onStopQueue={() =>
          void post("craft-queue-stop", { op: "craft-queue-stop" }, "Craft queue stopped.").then(() =>
            setPressed((n) => n + 1),
          )
        }
        busy={busy}
        refreshKey={pressed}
        onQueue={(r, name, batches) =>
          void post(
            `craft-queue:${r.id}`,
            { op: "craft-queue", recipeId: r.id, batches },
            running ? `Added to the queue: ${batches.toLocaleString()} × ${name}` : `Started ${batches.toLocaleString()} × ${name}`,
          ).then(() => setPressed((n) => n + 1))
        }
      />
    </div>
  );
}
