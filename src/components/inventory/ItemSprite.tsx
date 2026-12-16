import type { ItemIcon } from "@/lib/mcity/item-icons";
import { SpriteIcon } from "../primitives";

/**
 * An item's picture, from the game's sheets. A lettered tile stands in only if
 * the game ever lists an item this cannot place.
 */
export function ItemSprite({ icon, name, size = 40 }: { icon: ItemIcon | null; name: string; size?: number }) {
  if (!icon) {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size, fontSize: Math.max(10, size * 0.38) }}
        className="flex shrink-0 items-center justify-center rounded border border-rule/60 bg-panel sign text-bark"
      >
        {name.slice(0, 1)}
      </span>
    );
  }
  return <SpriteIcon icon={icon} size={size} />;
}
