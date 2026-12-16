import { redirect } from "next/navigation";

/**
 * Home is the Agents page: our agents, a card each. The address `/` stays
 * the way in — the sign-in page sends you here, and so does the 404 page — and
 * lands there. A temporary redirect, so no browser holds on to it should home
 * become a page of its own again.
 */
export default function Home() {
  redirect("/agents");
}
