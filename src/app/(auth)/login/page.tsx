import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PRIVATE_NOINDEX_ROBOTS } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign In",
  robots: PRIVATE_NOINDEX_ROBOTS,
};

export default function LoginRedirectPage() {
  redirect("/dashboard");
}
