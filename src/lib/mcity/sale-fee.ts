/**
 * The depot's cut of a sale to a merchant.
 *
 * Since the game update of 2026-12-10 (skill 2026-12-10T03:09:04Z), a merchant
 * that buys an item for crystal keeps back a share of the crystal: the skill
 * bundle's `SALE_FEE_PERMILLE`, "the per mille share of a sale for crystal that
 * the depot keeps", rounded down over the whole sale. Seen live the same day:
 * 110 meme coins at 6 crystal a lot of 5 brought 128 crystal, not 132. Sales on
 * 2026-12-07 and 12-08 still paid in full. Buying from a merchant costs its
 * price, with no fee.
 *
 * Pure numbers, so the page and the server share it.
 */

/** Per mille of a sale's crystal that the depot keeps: 3%. Must equal the game's SALE_FEE_PERMILLE. */
export const SALE_FEE_PERMILLE = 30;

/** The fee as a percentage, for words on the page. */
export const SALE_FEE_PERCENT = SALE_FEE_PERMILLE / 10;

/** What a whole sale brings: the merchant's price for it, less the fee, rounded down as the game rounds it. */
export function saleCrystal(gross: number): number {
  return Math.floor((Math.max(0, gross) * (1000 - SALE_FEE_PERMILLE)) / 1000);
}

/** A price each after the fee: a rate for comparing and planning, not a sum the game pays (that is `saleCrystal`). */
export function netEach(perUnit: number): number {
  return (perUnit * (1000 - SALE_FEE_PERMILLE)) / 1000;
}
