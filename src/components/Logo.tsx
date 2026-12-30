import MARK from "./mark.json";

/**
 * The Nocturne logo: a crescent moon, and an N drawn as a transit route that leaves from a station on it, beside the
 * name. The mark is plain filled paths on a 100-unit circle, in mark.json, which desktop/scripts/make-icons.cjs draws
 * the app's icons from too. It follows the theme: the N and the words are the page's ink, and the moon has a colour of its own (--color-moon),
 * deeper on light so it still reads.
 */
function Mark({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" className="shrink-0">
      <path fill="var(--color-moon)" d={MARK.full.moon} />
      <path fill="var(--color-ink)" d={MARK.full.route} />
    </svg>
  );
}

/**
 * The mark with NOCTURNE over the app's name, spread to the same width. The words are live text in the page's own
 * fonts, and each spacing is measured from them; the last letter's own is taken back, or the logo would be that much
 * wider. `large` is the sign-in page's. In the top bar the words wait for a wide window, so the tabs keep their room.
 */
export function Logo({ large = false }: { large?: boolean }) {
  return (
    <span className={`flex items-center ${large ? "gap-4" : "gap-2.5"}`}>
      <Mark size={large ? 60 : 36} />
      <span className={`${large ? "flex" : "hidden lg:flex"} flex-col whitespace-nowrap uppercase leading-none text-ink`}>
        <span className={`font-cond font-bold ${large ? "text-[40px]" : "text-[25px]"}`}>Nocturne</span>
        <span className={`font-sans font-semibold ${large ? "mt-[5px] text-[15.2px] tracking-[0.122em] mr-[-0.122em]" : "mt-[3px] text-[9.5px] tracking-[0.122em] mr-[-0.122em]"}`}>Controller Lite</span>
      </span>
    </span>
  );
}
